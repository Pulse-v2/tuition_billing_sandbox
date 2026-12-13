import { describe, expect, it } from "vitest";
import { applyDiscounts, rankChildren, type Discount } from "./discounts";
import {
  buildInvoice,
  type BuildInvoiceInput,
  type InvoiceEnrollment,
  type InvoiceStudent,
} from "./invoice";

// ---- fixtures ------------------------------------------------------------------------------------------------
const PLAN_A = { id: "plan-a", name: "Lower School", amountCents: 125_000 };
const PLAN_B = { id: "plan-b", name: "Upper School", amountCents: 145_000 };

const sibling: Discount = {
  id: "d-sib",
  name: "Sibling discount",
  kind: "percent",
  value: 1000,
  scope: "sibling",
  active: true,
  appliesFromChild: 2,
};
const scholarship: Discount = {
  id: "d-sch",
  name: "Merit scholarship",
  kind: "percent",
  value: 2500,
  scope: "scholarship",
  active: true,
};

const student = (
  id: string,
  firstName: string,
  status: InvoiceStudent["status"] = "active",
): InvoiceStudent => ({
  id,
  firstName,
  lastName: "Carter",
  status,
});
const enroll = (
  studentId: string,
  feePlanId: string,
  startsOn = "2026-09-01",
  endsOn: string | null = null,
) => ({ studentId, feePlanId, startsOn, endsOn }) satisfies InvoiceEnrollment;

function input(overrides: Partial<BuildInvoiceInput>): BuildInvoiceInput {
  return {
    period: "2026-10",
    students: [],
    enrollments: [],
    plans: [PLAN_A, PLAN_B],
    familyDiscounts: [],
    studentDiscounts: [],
    ...overrides,
  };
}

// ---- table-driven totals -------------------------------------------------------------------------------------
describe("buildInvoice totals", () => {
  const s1 = student("s1", "Ann");
  const s2 = student("s2", "Ben");
  const s3 = student("s3", "Cal");

  it.each([
    {
      name: "1 child, no discounts",
      students: [s1],
      enrollments: [enroll("s1", "plan-a")],
      family: [],
      perStudent: [],
      expected: { subtotal: 125_000, discount: 0, total: 125_000 },
    },
    {
      name: "1 child with 25% scholarship",
      students: [s1],
      enrollments: [enroll("s1", "plan-a")],
      family: [],
      perStudent: [{ studentId: "s1", discount: scholarship }],
      expected: { subtotal: 125_000, discount: 31_250, total: 93_750 },
    },
    {
      name: "1 child with a sibling discount linked: nothing (no 2nd child)",
      students: [s1],
      enrollments: [enroll("s1", "plan-a")],
      family: [sibling],
      perStudent: [],
      expected: { subtotal: 125_000, discount: 0, total: 125_000 },
    },
    {
      // Ranked: s2 (145,000) pays full; s1 (125,000) gets 10% = 12,500.
      name: "2 children, sibling 10%",
      students: [s1, s2],
      enrollments: [enroll("s1", "plan-a"), enroll("s2", "plan-b")],
      family: [sibling],
      perStudent: [],
      expected: { subtotal: 270_000, discount: 12_500, total: 257_500 },
    },
    {
      // s1: scholarship 25% of 125,000 = 31,250 -> 93,750; sibling 10% of 93,750 = 9,375.
      name: "2 children, sibling 10% + scholarship on the younger child",
      students: [s1, s2],
      enrollments: [enroll("s1", "plan-a"), enroll("s2", "plan-b")],
      family: [sibling],
      perStudent: [{ studentId: "s1", discount: scholarship }],
      expected: { subtotal: 270_000, discount: 40_625, total: 229_375 },
    },
    {
      // s3 (145,000) full; s1 and s2 get 12,500 each.
      name: "3 children, sibling 10%",
      students: [s1, s2, s3],
      enrollments: [enroll("s1", "plan-a"), enroll("s2", "plan-a"), enroll("s3", "plan-b")],
      family: [sibling],
      perStudent: [],
      expected: { subtotal: 395_000, discount: 25_000, total: 370_000 },
    },
    {
      // s3: scholarship 25% of 145,000 = 36,250 (no sibling: ranked first); s1, s2: 12,500 each.
      name: "3 children, sibling 10% + scholarship on the eldest",
      students: [s1, s2, s3],
      enrollments: [enroll("s1", "plan-a"), enroll("s2", "plan-a"), enroll("s3", "plan-b")],
      family: [sibling],
      perStudent: [{ studentId: "s3", discount: scholarship }],
      expected: { subtotal: 395_000, discount: 61_250, total: 333_750 },
    },
  ])("$name", ({ students, enrollments, family, perStudent, expected }) => {
    const invoice = buildInvoice(
      input({ students, enrollments, familyDiscounts: family, studentDiscounts: perStudent }),
    );
    expect(invoice).not.toBeNull();
    expect({
      subtotal: invoice!.subtotalCents,
      discount: invoice!.discountCents,
      total: invoice!.totalCents,
    }).toEqual(expected);
    // Lines always add up to the total.
    expect(invoice!.lines.reduce((sum, l) => sum + l.amountCents, 0)).toBe(invoice!.totalCents);
    expect(invoice!.totalCents).toBe(invoice!.subtotalCents - invoice!.discountCents);
  });
});

// ---- discount rules ------------------------------------------------------------------------------------------
describe("applyDiscounts", () => {
  const charges = [
    { studentId: "s1", label: "Ann", tuitionCents: 125_000 },
    { studentId: "s2", label: "Ben", tuitionCents: 145_000 },
  ];

  it("ranks the most expensive child first, ties by id", () => {
    expect(
      rankChildren([
        { studentId: "b", label: "", tuitionCents: 100 },
        { studentId: "a", label: "", tuitionCents: 100 },
        { studentId: "c", label: "", tuitionCents: 200 },
      ]).map((c) => c.studentId),
    ).toEqual(["c", "a", "b"]);
  });

  it("applies the sibling discount only from the 2nd child", () => {
    const result = applyDiscounts({ charges, familyDiscounts: [sibling], studentDiscounts: [] });
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ studentId: "s1", amountCents: 12_500 });
    expect(result.lines[0]?.description).toBe("Sibling discount (10%) – Ann");
  });

  it("honours appliesFromChild from the discount rule", () => {
    const fromThird = { ...sibling, appliesFromChild: 3 };
    expect(
      applyDiscounts({ charges, familyDiscounts: [fromThird], studentDiscounts: [] }).lines,
    ).toHaveLength(0);
  });

  it("applies scholarship before sibling before manual (order matters for fixed amounts)", () => {
    const fixedScholarship: Discount = { ...scholarship, kind: "fixed", value: 50_000 };
    const manual: Discount = {
      id: "d-man",
      name: "Goodwill",
      kind: "percent",
      value: 1000,
      scope: "manual",
      active: true,
    };
    const result = applyDiscounts({
      charges,
      familyDiscounts: [manual, sibling],
      studentDiscounts: [{ studentId: "s1", discount: fixedScholarship }],
    });
    const s1Lines = result.lines.filter((l) => l.studentId === "s1");
    // s1: 125,000 − 50,000 (scholarship) = 75,000; − 7,500 (sibling 10%) = 67,500; − 6,750 (manual 10%).
    expect(s1Lines.map((l) => [l.scope, l.amountCents])).toEqual([
      ["scholarship", 50_000],
      ["sibling", 7_500],
      ["manual", 6_750],
    ]);
    // s2 (ranked first): only the manual 10% of 145,000.
    expect(result.lines.filter((l) => l.studentId === "s2").map((l) => l.amountCents)).toEqual([
      14_500,
    ]);
  });

  it("never takes a line below zero", () => {
    const huge: Discount = { ...scholarship, kind: "fixed", value: 999_999 };
    const result = applyDiscounts({
      charges,
      familyDiscounts: [sibling],
      studentDiscounts: [{ studentId: "s1", discount: huge }],
    });
    // Scholarship capped at s1's 125,000; the sibling discount then has nothing left to take.
    expect(result.lines.filter((l) => l.studentId === "s1").map((l) => l.amountCents)).toEqual([
      125_000,
    ]);
    expect(result.remainingByStudent.get("s1")).toBe(0);
  });

  it("applies a family-level fixed discount once, capped at what is left", () => {
    const credit: Discount = {
      id: "d-fix",
      name: "Hardship credit",
      kind: "fixed",
      value: 300_000,
      scope: "manual",
      active: true,
    };
    const result = applyDiscounts({
      charges,
      familyDiscounts: [credit, sibling],
      studentDiscounts: [],
    });
    const familyLine = result.lines.find((l) => l.studentId === null);
    // 270,000 − 12,500 sibling = 257,500 left; the 300,000 credit is capped there.
    expect(familyLine).toMatchObject({ amountCents: 257_500, description: "Hardship credit" });
    expect(result.discountCents).toBe(270_000);
  });

  it("ignores inactive discounts", () => {
    const result = applyDiscounts({
      charges,
      familyDiscounts: [{ ...sibling, active: false }],
      studentDiscounts: [{ studentId: "s1", discount: { ...scholarship, active: false } }],
    });
    expect(result.lines).toEqual([]);
    expect(result.discountCents).toBe(0);
  });

  it("rounds percentage discounts half up to the cent", () => {
    const result = applyDiscounts({
      charges: [
        { studentId: "s1", label: "Ann", tuitionCents: 99_999 },
        { studentId: "s2", label: "Ben", tuitionCents: 12_345 },
      ],
      familyDiscounts: [sibling],
      studentDiscounts: [],
    });
    expect(result.lines.map((l) => l.amountCents)).toEqual([1235]); // 1234.5 -> 1235
  });
});

// ---- what gets billed ----------------------------------------------------------------------------------------
describe("buildInvoice billing scope", () => {
  it("returns null when nothing is billable", () => {
    expect(buildInvoice(input({ students: [student("s1", "Ann")], enrollments: [] }))).toBeNull();
  });

  it("bills only active students", () => {
    const invoice = buildInvoice(
      input({
        students: [
          student("s1", "Ann"),
          student("s2", "Ben", "withdrawn"),
          student("s3", "Cal", "graduated"),
        ],
        enrollments: [enroll("s1", "plan-a"), enroll("s2", "plan-a"), enroll("s3", "plan-b")],
      }),
    );
    expect(invoice?.lines.map((l) => l.studentId)).toEqual(["s1"]);
  });

  it.each([
    ["starts after the period", "2026-11-01", null, false],
    ["ended before the period", "2026-01-01", "2026-09-30", false],
    ["starts on the last day", "2026-10-31", null, true],
    ["ends on the first day", "2026-01-01", "2026-10-01", true],
    ["open-ended, started earlier", "2025-09-01", null, true],
  ])("enrollment that %s is billed: %s", (_name, startsOn, endsOn, billed) => {
    const invoice = buildInvoice(
      input({
        students: [student("s1", "Ann")],
        enrollments: [enroll("s1", "plan-a", startsOn, endsOn)],
      }),
    );
    expect(invoice !== null).toBe(billed);
  });

  it("numbers lines, puts tuition before discounts and sets the due date", () => {
    const invoice = buildInvoice(
      input({
        students: [student("s1", "Ann"), student("s2", "Ben")],
        enrollments: [enroll("s1", "plan-a"), enroll("s2", "plan-b")],
        familyDiscounts: [sibling],
      }),
    );
    expect(invoice?.dueDate).toBe("2026-10-15");
    expect(invoice?.lines).toEqual([
      {
        kind: "tuition",
        studentId: "s1",
        description: "Lower School – Ann Carter",
        amountCents: 125_000,
        position: 1,
      },
      {
        kind: "tuition",
        studentId: "s2",
        description: "Upper School – Ben Carter",
        amountCents: 145_000,
        position: 2,
      },
      {
        kind: "discount",
        studentId: "s1",
        description: "Sibling discount (10%) – Ann",
        amountCents: -12_500,
        position: 3,
      },
    ]);
  });

  it("is deterministic", () => {
    const args = input({
      students: [student("s2", "Ben"), student("s1", "Ann")],
      enrollments: [enroll("s2", "plan-b"), enroll("s1", "plan-a")],
      familyDiscounts: [sibling],
    });
    expect(buildInvoice(args)).toEqual(
      buildInvoice({ ...args, students: [...args.students].reverse() }),
    );
  });
});
