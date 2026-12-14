import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";

const base = { DATABASE_URL: "postgresql://localhost/x" };

describe("loadConfig DEMO_MODE", () => {
  it("is off by default and when empty", () => {
    expect(loadConfig({ ...base }).demoMode).toBe(false);
    expect(loadConfig({ ...base, DEMO_MODE: "" }).demoMode).toBe(false);
  });

  it("turns on with true or 1", () => {
    expect(loadConfig({ ...base, DEMO_MODE: "true" }).demoMode).toBe(true);
    expect(loadConfig({ ...base, DEMO_MODE: "1" }).demoMode).toBe(true);
  });

  it("rejects anything else", () => {
    expect(() => loadConfig({ ...base, DEMO_MODE: "yes" })).toThrow(/DEMO_MODE/);
  });
});
