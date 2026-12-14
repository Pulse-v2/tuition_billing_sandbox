import { getHealthSnapshot } from "@tbs/db";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET /api/health — public liveness for uptime checks and the post-deploy smoke test. 200 when the database answers,
 * with the age of the newest worker heartbeat (null: no worker running); 503 when the database does not. Reveals no
 * worker ids, hosts or errors.
 */
export async function GET(): Promise<Response> {
  const commit = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null;
  try {
    const { worker } = await getHealthSnapshot(db(), new Date());
    return Response.json(
      {
        status: "ok",
        db: "ok",
        worker: worker
          ? { lastSeenAt: worker.lastSeenAt.toISOString(), ageMs: worker.ageMs }
          : null,
        commit,
      },
      { headers: NO_STORE },
    );
  } catch {
    return Response.json(
      { status: "error", db: "unreachable", worker: null, commit },
      { status: 503, headers: NO_STORE },
    );
  }
}
