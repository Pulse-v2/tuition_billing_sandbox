import { describe, expect, it } from "vitest";
import { createStorageClient, storageAuthHeaders } from "./storage";

describe("storageAuthHeaders", () => {
  it("sends a legacy JWT key in both headers", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2ln";
    expect(storageAuthHeaders(jwt)).toEqual({ authorization: `Bearer ${jwt}`, apikey: jwt });
  });

  it("sends an sb_secret key as apikey only", () => {
    expect(storageAuthHeaders("sb_secret_abc123")).toEqual({ apikey: "sb_secret_abc123" });
  });
});

describe("remove", () => {
  it("deletes in batches with the prefixes body and counts what was deleted", async () => {
    const calls: { url: string; method: string; body: { prefixes: string[] } }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { prefixes: string[] };
      calls.push({ url, method: String(init.method), body });
      return Response.json(body.prefixes.map((name) => ({ name })));
    }) as unknown as typeof fetch;
    const storage = createStorageClient({
      url: "http://storage.test/",
      serviceRoleKey: "sb_secret_x",
      bucket: "documents",
      fetch: fakeFetch,
    });
    const paths = Array.from({ length: 1001 }, (_, i) => `school/family/invoices/${i}.pdf`);

    await expect(storage.remove(paths)).resolves.toBe(1001);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      url: "http://storage.test/storage/v1/object/documents",
      method: "DELETE",
    });
    expect(calls[0]!.body.prefixes).toHaveLength(1000);
    expect(calls[1]!.body.prefixes).toEqual(["school/family/invoices/1000.pdf"]);
  });

  it("does nothing for an empty list", async () => {
    const storage = createStorageClient({
      url: "http://storage.test",
      serviceRoleKey: "k",
      bucket: "documents",
      fetch: (() => {
        throw new Error("no request expected");
      }) as unknown as typeof fetch,
    });
    await expect(storage.remove([])).resolves.toBe(0);
  });

  it("rejects unsafe paths before any request", async () => {
    const storage = createStorageClient({
      url: "http://storage.test",
      serviceRoleKey: "k",
      bucket: "documents",
      fetch: (() => {
        throw new Error("no request expected");
      }) as unknown as typeof fetch,
    });
    await expect(storage.remove(["../etc/passwd"])).rejects.toThrow(/invalid object path/);
  });
});
