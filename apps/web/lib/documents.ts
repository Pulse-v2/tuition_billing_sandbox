import "server-only";
import { createStorageClient, DOCUMENTS_BUCKET, type StorageClient } from "@tbs/documents/storage";
import { serverEnv } from "./env";

const globalForStorage = globalThis as typeof globalThis & { __tbsStorage?: StorageClient };

/** Service-role Storage client (server only), or null when SUPABASE_SERVICE_ROLE_KEY is not configured. */
export function documentStorage(): StorageClient | null {
  const env = serverEnv();
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return null;
  globalForStorage.__tbsStorage ??= createStorageClient({
    url: env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    bucket: DOCUMENTS_BUCKET,
  });
  return globalForStorage.__tbsStorage;
}
