import { describe, expect, it } from "vitest";
import { backoffCeilingMs, backoffMs, parseTimeScale } from "./backoff";

const max = () => 1;

describe("backoff", () => {
  it("doubles the ceiling with every attempt", () => {
    expect([1, 2, 3, 4, 5].map((a) => backoffMs(a, { random: max }))).toEqual([
      1000, 2000, 4000, 8000, 16000,
    ]);
    expect(backoffMs(3, { baseMs: 500, random: max })).toBe(2000);
  });

  it("caps the delay", () => {
    expect(backoffMs(13, { random: max })).toBe(3_600_000);
    expect(backoffMs(60, { random: max })).toBe(3_600_000);
    expect(backoffMs(5_000, { random: max })).toBe(3_600_000); // 2^4999 = Infinity, still capped
    expect(backoffMs(10, { capMs: 5_000, random: max })).toBe(5_000);
  });

  it("applies DEMO_TIME_SCALE", () => {
    // An hour-long cap becomes 3.6 s at 0.001.
    expect(backoffMs(20, { random: max, timeScale: 0.001 })).toBe(3_600);
    expect(backoffMs(4, { random: max, timeScale: 0.5 })).toBe(4_000);
    expect(backoffMs(4, { random: max, timeScale: 0 })).toBe(0);
  });

  it("keeps full jitter within [0, ceiling]", () => {
    for (let attempt = 1; attempt <= 15; attempt += 1) {
      const ceiling = backoffCeilingMs(attempt);
      for (let i = 0; i < 1000; i += 1) {
        const delay = backoffMs(attempt);
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThan(ceiling);
        expect(Number.isInteger(delay)).toBe(true);
      }
    }
    expect(backoffMs(3, { random: () => 0 })).toBe(0);
    expect(backoffMs(3, { random: () => 0.5 })).toBe(2000);
  });

  it("rejects bad input", () => {
    expect(() => backoffMs(0)).toThrow(RangeError);
    expect(() => backoffMs(1.5)).toThrow(RangeError);
    expect(() => backoffMs(1, { timeScale: -1 })).toThrow(RangeError);
    expect(() => backoffMs(1, { timeScale: Number.NaN })).toThrow(RangeError);
    expect(() => backoffMs(1, { random: () => 2 })).toThrow(RangeError);
    expect(() => backoffMs(1, { baseMs: 0 })).toThrow(RangeError);
  });

  it("parses DEMO_TIME_SCALE", () => {
    expect(parseTimeScale(undefined)).toBe(1);
    expect(parseTimeScale("")).toBe(1);
    expect(parseTimeScale("0.001")).toBe(0.001);
    expect(() => parseTimeScale("fast")).toThrow(RangeError);
    expect(() => parseTimeScale("-1")).toThrow(RangeError);
  });
});
