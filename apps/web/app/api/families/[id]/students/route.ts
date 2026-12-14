import { addStudent } from "@tbs/db";
import { z } from "zod";
import { pathId, staffCaller } from "@/lib/api";
import { db } from "@/lib/db";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

const bodySchema = z
  .object({
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    grade: z
      .string()
      .trim()
      .regex(/^(K|[0-9]|1[0-2])$/, "grade must be K or 0-12"),
    feePlanId: z.guid().optional(),
    startsOn: z.iso.date().optional(),
  })
  .refine((v) => (v.feePlanId === undefined) === (v.startsOn === undefined), {
    message: "feePlanId and startsOn go together",
    path: ["startsOn"],
  });

/** POST /api/families/{id}/students — add a student, optionally enrolled in a fee plan. Auth: admin. 201. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { userId, staff } = await staffCaller(["admin"]);
    const familyId = pathId((await params).id, "Family");
    const body = await parseJsonBody(request, bodySchema);
    const result = await addStudent(db(), {
      ...body,
      schoolId: staff.schoolId,
      familyId,
      actorId: userId,
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
