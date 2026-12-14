import { NotFoundError, UnauthorizedError } from "@tbs/core";
import { SIGNED_URL_TTL_SECONDS } from "@tbs/documents/storage";
import { getDocumentForUser } from "@tbs/db";
import { pathId } from "@/lib/api";
import { getUserId } from "@/lib/auth";
import { db } from "@/lib/db";
import { documentStorage } from "@/lib/documents";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

/**
 * GET /api/documents/{id}/download — 302 to a 60-second signed Storage URL for an invoice PDF or statement.
 * Auth: staff of the document's school or a parent of its family; anyone else gets 404 (existence is not revealed).
 * The bucket is private with no Storage policies, so this route is the only way in.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const userId = await getUserId();
    if (!userId) throw new UnauthorizedError();
    const documentId = pathId((await params).id, "Document");
    const doc = await getDocumentForUser(db(), { documentId, userId });
    if (!doc) throw new NotFoundError("Document not found");

    const storage = documentStorage();
    if (!storage) {
      return Response.json(
        { error: "storage_not_configured", message: "Document downloads are not configured" },
        { status: 503 },
      );
    }
    const url = await storage.createSignedUrl(doc.storagePath, SIGNED_URL_TTL_SECONDS);
    return new Response(null, {
      status: 302,
      headers: { location: url, "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
