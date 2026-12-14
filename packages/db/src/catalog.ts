import { ConflictError, NotFoundError, ValidationError, type Cents } from "@tbs/core";
import { z } from "zod";
import { withTransaction, type Db } from "./client";
import { setActor, toCents } from "./util";

// Fee plans and discounts (admin writes, staff reads). Plans and discounts are never hard-deleted: invoices and
// enrollments refer to them, so retiring one means `active = false`.

function parse<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "),
    );
  }
  return parsed.data;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

const cents = z
  .number()
  .refine(
    (n) => Number.isSafeInteger(n) && n >= 0,
    "must be a non-negative integer number of cents",
  );
const name = z.string().trim().min(1).max(100);

// ---------------------------------------------------------------------------------------------------------
// Fee plans.
// ---------------------------------------------------------------------------------------------------------

export interface FeePlan {
  id: string;
  name: string;
  amountCents: Cents;
  frequency: "monthly";
  active: boolean;
  enrolledStudents: number;
}

export async function listFeePlans(db: Db, schoolId: string): Promise<FeePlan[]> {
  const rows = await db<
    { id: string; name: string; amount_cents: string; active: boolean; enrolled: number }[]
  >`
    select p.id, p.name, p.amount_cents, p.active,
           (select count(distinct e.student_id)::int from public.enrollments e
            where e.fee_plan_id = p.id and (e.ends_on is null or e.ends_on >= current_date)) as enrolled
    from public.fee_plans p
    where p.school_id = ${schoolId}
    order by p.active desc, p.name
  `;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    amountCents: toCents(r.amount_cents),
    frequency: "monthly",
    active: r.active,
    enrolledStudents: r.enrolled,
  }));
}

export const feePlanFields = z.object({ name, amountCents: cents, active: z.boolean() });

export const createFeePlanSchema = feePlanFields.extend({
  schoolId: z.guid(),
  actorId: z.guid().nullable(),
  active: z.boolean().default(true),
});
export type CreateFeePlanInput = z.input<typeof createFeePlanSchema>;

export async function createFeePlan(db: Db, raw: CreateFeePlanInput): Promise<{ id: string }> {
  const input = parse(createFeePlanSchema, raw);
  try {
    return await withTransaction(db, async (tx) => {
      await setActor(tx, input.actorId);
      const [row] = await tx<{ id: string }[]>`
        insert into public.fee_plans (school_id, name, amount_cents, active)
        values (${input.schoolId}, ${input.name}, ${input.amountCents}, ${input.active})
        returning id
      `;
      if (!row) throw new Error("fee plan insert returned no row");
      return { id: row.id };
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError(`A fee plan named "${input.name}" exists`);
    throw error;
  }
}

export const updateFeePlanSchema = feePlanFields.partial().extend({
  schoolId: z.guid(),
  feePlanId: z.guid(),
  actorId: z.guid().nullable(),
});
export type UpdateFeePlanInput = z.input<typeof updateFeePlanSchema>;

/** Change name, amount (applies to future billing runs only; issued invoices keep their lines) or active. */
export async function updateFeePlan(db: Db, raw: UpdateFeePlanInput): Promise<void> {
  const input = parse(updateFeePlanSchema, raw);
  try {
    await withTransaction(db, async (tx) => {
      await setActor(tx, input.actorId);
      const updated = await tx`
        update public.fee_plans set
          name = coalesce(${input.name ?? null}, name),
          amount_cents = coalesce(${input.amountCents ?? null}::bigint, amount_cents),
          active = coalesce(${input.active ?? null}::boolean, active)
        where id = ${input.feePlanId} and school_id = ${input.schoolId}
        returning id
      `;
      if (updated.length === 0) throw new NotFoundError("Fee plan not found");
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError(`A fee plan named "${input.name}" exists`);
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Discounts.
// ---------------------------------------------------------------------------------------------------------

export interface DiscountDef {
  id: string;
  name: string;
  kind: "percent" | "fixed";
  /** percent: basis points (1000 = 10%); fixed: cents. */
  value: number;
  scope: "sibling" | "scholarship" | "manual";
  appliesFromChild: number | null;
  active: boolean;
}

export async function listDiscounts(db: Db, schoolId: string): Promise<DiscountDef[]> {
  const rows = await db<
    {
      id: string;
      name: string;
      kind: "percent" | "fixed";
      value: string;
      scope: DiscountDef["scope"];
      applies_from_child: number | null;
      active: boolean;
    }[]
  >`
    select id, name, kind, value, scope, (rule ->> 'applies_from_child')::int as applies_from_child, active
    from public.discounts where school_id = ${schoolId}
    order by active desc, name
  `;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    value: Number(r.value),
    scope: r.scope,
    appliesFromChild: r.applies_from_child,
    active: r.active,
  }));
}

export const discountFields = z.object({
  name,
  kind: z.enum(["percent", "fixed"]),
  value: z.number().int().min(0),
  scope: z.enum(["sibling", "scholarship", "manual"]),
  /** Sibling discounts: from which child (by tuition, highest first) the discount applies. */
  appliesFromChild: z.number().int().min(2).max(10).nullable(),
  active: z.boolean(),
});

function checkDiscount(v: {
  kind?: "percent" | "fixed";
  value?: number;
  scope?: string;
  appliesFromChild?: number | null;
}): string | null {
  if (v.kind === "percent" && v.value !== undefined && v.value > 10_000) {
    return "a percent discount is at most 10000 basis points (100%)";
  }
  if (v.kind === "fixed" && v.value !== undefined && !Number.isSafeInteger(v.value)) {
    return "a fixed discount is integer cents";
  }
  if (v.scope === "sibling" && v.appliesFromChild === null) {
    return "a sibling discount needs appliesFromChild";
  }
  return null;
}

export const createDiscountSchema = discountFields
  .extend({
    schoolId: z.guid(),
    actorId: z.guid().nullable(),
    appliesFromChild: z.number().int().min(2).max(10).nullable().default(null),
    active: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    const problem = checkDiscount(v);
    if (problem) ctx.addIssue({ code: "custom", message: problem, path: ["value"] });
  });
export type CreateDiscountInput = z.input<typeof createDiscountSchema>;

function ruleOf(appliesFromChild: number | null): Record<string, number> {
  return appliesFromChild === null ? {} : { applies_from_child: appliesFromChild };
}

export async function createDiscount(db: Db, raw: CreateDiscountInput): Promise<{ id: string }> {
  const input = parse(createDiscountSchema, raw);
  try {
    return await withTransaction(db, async (tx) => {
      await setActor(tx, input.actorId);
      const [row] = await tx<{ id: string }[]>`
        insert into public.discounts (school_id, name, kind, value, scope, rule, active)
        values (${input.schoolId}, ${input.name}, ${input.kind}, ${input.value}, ${input.scope},
                ${tx.json(ruleOf(input.appliesFromChild))}, ${input.active})
        returning id
      `;
      if (!row) throw new Error("discount insert returned no row");
      return { id: row.id };
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError(`A discount named "${input.name}" exists`);
    throw error;
  }
}

export const updateDiscountSchema = discountFields.partial().extend({
  schoolId: z.guid(),
  discountId: z.guid(),
  actorId: z.guid().nullable(),
});
export type UpdateDiscountInput = z.input<typeof updateDiscountSchema>;

/** Partial update; the merged result is validated again (percent ≤ 100%, sibling rule present). */
export async function updateDiscount(db: Db, raw: UpdateDiscountInput): Promise<void> {
  const input = parse(updateDiscountSchema, raw);
  try {
    await withTransaction(db, async (tx) => {
      await setActor(tx, input.actorId);
      const [current] = await tx<
        {
          name: string;
          kind: "percent" | "fixed";
          value: string;
          scope: string;
          applies_from_child: number | null;
          active: boolean;
        }[]
      >`
        select name, kind, value, scope, (rule ->> 'applies_from_child')::int as applies_from_child, active
        from public.discounts where id = ${input.discountId} and school_id = ${input.schoolId}
        for update
      `;
      if (!current) throw new NotFoundError("Discount not found");
      const merged = {
        name: input.name ?? current.name,
        kind: input.kind ?? current.kind,
        value: input.value ?? Number(current.value),
        scope: input.scope ?? current.scope,
        appliesFromChild:
          input.appliesFromChild !== undefined
            ? input.appliesFromChild
            : current.applies_from_child,
        active: input.active ?? current.active,
      };
      const problem = checkDiscount(merged);
      if (problem) throw new ValidationError(problem);
      await tx`
        update public.discounts set
          name = ${merged.name}, kind = ${merged.kind}, value = ${merged.value}, scope = ${merged.scope},
          rule = ${tx.json(ruleOf(merged.appliesFromChild))}, active = ${merged.active}
        where id = ${input.discountId}
      `;
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError(`A discount named "${input.name}" exists`);
    throw error;
  }
}
