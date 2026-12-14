import "server-only";
import { listHeartbeats, listRecentJobs } from "@tbs/db";
import { db } from "@/lib/db";
import { toMonitorHeartbeat, toMonitorJob, type MonitorState } from "./types";

/** Latest 100 jobs of a school plus worker heartbeats. Callers must have checked staff access to `schoolId`. */
export async function loadMonitorState(schoolId: string): Promise<MonitorState> {
  const [jobs, heartbeats] = await Promise.all([
    listRecentJobs(db(), schoolId, 100),
    listHeartbeats(db()),
  ]);
  return { jobs: jobs.map(toMonitorJob), heartbeats: heartbeats.map(toMonitorHeartbeat) };
}
