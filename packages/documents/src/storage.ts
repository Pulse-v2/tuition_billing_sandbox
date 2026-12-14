/**
 * Minimal Supabase Storage client over fetch (REST API), used with the service role key on the server only: the
 * worker uploads PDFs, the web app signs short-lived download URLs after its own access check. No supabase-js on the
 * server, and the key never reaches a browser.
 */
/** The private Storage bucket created by migration 0011. */
export const DOCUMENTS_BUCKET = "documents";
/** Download links are signed for one minute: enough to start the download, useless if shared later. */
export const SIGNED_URL_TTL_SECONDS = 60;

export interface StorageConfig {
  /** Project URL, e.g. http://127.0.0.1:54321. */
  url: string;
  serviceRoleKey: string;
  bucket: string;
  fetch?: typeof fetch;
}

export class StorageError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "StorageError";
    this.status = status;
  }
}

export interface StorageClient {
  readonly bucket: string;
  /** Upload (or overwrite: uploads are idempotent per path) an object. */
  upload(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** Absolute URL that serves the object without credentials until it expires. */
  createSignedUrl(path: string, expiresInSeconds: number): Promise<string>;
  /** Object bytes (tests, verification). */
  download(path: string): Promise<Uint8Array>;
}

function encodePath(path: string): string {
  if (path.startsWith("/") || path.includes("..")) throw new Error(`invalid object path "${path}"`);
  return path.split("/").map(encodeURIComponent).join("/");
}

export function createStorageClient(config: StorageConfig): StorageClient {
  const base = `${config.url.replace(/\/+$/, "")}/storage/v1`;
  const doFetch = config.fetch ?? fetch;
  const auth = { authorization: `Bearer ${config.serviceRoleKey}`, apikey: config.serviceRoleKey };
  const bucket = encodeURIComponent(config.bucket);

  async function expectOk(res: Response, what: string): Promise<void> {
    if (res.ok) return;
    const text = await res.text().catch(() => "");
    throw new StorageError(
      res.status,
      `storage ${what} failed: ${res.status} ${text.slice(0, 300)}`,
    );
  }

  return {
    bucket: config.bucket,

    async upload(path, bytes, contentType) {
      const res = await doFetch(`${base}/object/${bucket}/${encodePath(path)}`, {
        method: "POST",
        headers: {
          ...auth,
          "content-type": contentType,
          "x-upsert": "true",
          "cache-control": "no-store",
        },
        // slice(): a copy backed by a plain ArrayBuffer, which every fetch typing accepts as a Blob part.
        body: new Blob([bytes.slice()], { type: contentType }),
      });
      await expectOk(res, `upload ${path}`);
    },

    async createSignedUrl(path, expiresInSeconds) {
      if (!Number.isSafeInteger(expiresInSeconds) || expiresInSeconds <= 0) {
        throw new Error("expiresInSeconds must be a positive integer");
      }
      const res = await doFetch(`${base}/object/sign/${bucket}/${encodePath(path)}`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ expiresIn: expiresInSeconds }),
      });
      await expectOk(res, `sign ${path}`);
      const json = (await res.json()) as { signedURL?: unknown };
      if (typeof json.signedURL !== "string")
        throw new StorageError(502, "storage sign: no signedURL in response");
      return `${base}${json.signedURL.startsWith("/") ? "" : "/"}${json.signedURL}`;
    },

    async download(path) {
      const res = await doFetch(`${base}/object/authenticated/${bucket}/${encodePath(path)}`, {
        headers: auth,
      });
      await expectOk(res, `download ${path}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
