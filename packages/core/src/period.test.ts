import { describe, expect, it } from "vitest";
import {
  currentPeriod,
  dueDateForPeriod,
  isPeriod,
  localDayOfMonth,
  parsePeriod,
  periodBounds,
} from "./period";

describe("period", () => {
  it("parses YYYY-MM and rejects anything else", () => {
    expect(parsePeriod("2026-09")).toEqual({ year: 2026, month: 9 });
    expect(isPeriod("2026-12")).toBe(true);
    for (const bad of ["2026-13", "2026-00", "2026-9", "26-09", "2026-09-01", ""]) {
      expect(isPeriod(bad), bad).toBe(false);
      expect(() => parsePeriod(bad), bad).toThrow();
    }
  });

  it("computes month bounds including leap years", () => {
    expect(periodBounds("2026-09")).toEqual({ start: "2026-09-01", end: "2026-09-30" });
    expect(periodBounds("2028-02")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(periodBounds("2026-02")).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(periodBounds("2026-12")).toEqual({ start: "2026-12-01", end: "2026-12-31" });
  });

  it("resolves the current period in the school's time zone", () => {
    const now = new Date("2026-10-01T03:00:00Z"); // still Sep 30 in New York and Los Angeles
    expect(currentPeriod(now, "America/New_York")).toBe("2026-09");
    expect(currentPeriod(now, "America/Los_Angeles")).toBe("2026-09");
    expect(currentPeriod(now, "Europe/Kyiv")).toBe("2026-10");
  });

  it("resolves the local day of the month", () => {
    const now = new Date("2026-10-01T03:00:00Z");
    expect(localDayOfMonth(now, "America/New_York")).toBe(30);
    expect(localDayOfMonth(now, "Europe/Kyiv")).toBe(1);
  });

  it("sets the due date to the 15th", () => {
    expect(dueDateForPeriod("2026-09")).toBe("2026-09-15");
  });
});
