import { describe, expect, it } from "vitest";
import { demoResetDueDay, demoResetKey, demoResetPayload } from "./jobs";

describe("demoResetDueDay", () => {
  it("is not due before 03:00 UTC", () => {
    expect(demoResetDueDay(new Date("2026-12-14T00:00:00Z"))).toBeNull();
    expect(demoResetDueDay(new Date("2026-12-14T02:59:59.999Z"))).toBeNull();
  });

  it("is due for today from 03:00 UTC until midnight", () => {
    expect(demoResetDueDay(new Date("2026-12-14T03:00:00Z"))).toBe("2026-12-14");
    expect(demoResetDueDay(new Date("2026-12-14T23:59:59Z"))).toBe("2026-12-14");
  });

  it("uses the UTC day, not the local one", () => {
    // 22:30 in New York on the 14th is 03:30 UTC on the 15th.
    expect(demoResetDueDay(new Date("2026-12-14T22:30:00-05:00"))).toBe("2026-12-15");
  });

  it("gives one key per day", () => {
    expect(demoResetKey("2026-12-14")).toBe("demo.reset:2026-12-14");
  });
});

describe("demoResetPayload", () => {
  it("accepts an empty object only", () => {
    expect(demoResetPayload.safeParse({}).success).toBe(true);
    expect(demoResetPayload.safeParse({ schoolId: "x" }).success).toBe(false);
  });
});
