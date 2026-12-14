import { FAMILY_SORTS, FAMILY_STATUSES, listFamilies } from "@tbs/db";
import { z } from "zod";
import { parseQuery, staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

const querySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(FAMILY_STATUSES).optional(),
  balance: z.literal("positive").optional(),
  pastDue: z.enum(["true", "false"]).optional(),
  sort: z.enum(FAMILY_SORTS).default("name"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(500).optional(),
});

/**
 * GET /api/families — one page of the caller's school's families.
 * Auth: admin or accountant. Keyset pagination: pass `nextCursor` / `prevCursor` back as `cursor` with the same
 * sort and dir.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const { staff } = await staffCaller();
    const query = parseQuery(request, querySchema);
    const page = await listFamilies(db(), {
      schoolId: staff.schoolId,
      q: query.q || undefined,
      status: query.status,
      balance: query.balance,
      pastDue: query.pastDue === undefined ? undefined : query.pastDue === "true",
      sort: query.sort,
      dir: query.dir,
      limit: query.limit,
      cursor: query.cursor,
    });
    return Response.json(page);
  } catch (error) {
    return errorResponse(error);
  }
}
