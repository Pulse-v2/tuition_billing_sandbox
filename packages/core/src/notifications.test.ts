import { describe, expect, it } from "vitest";
import { RetryLaterError } from "./errors";
import {
  NOTIFICATION_TEMPLATES,
  renderNotification,
  SMS_MAX_LENGTH,
  type NotificationData,
} from "./notifications";

const data: NotificationData = {
  schoolName: "Riverside Montessori Academy",
  familyName: "Featherstonehaugh-Worthington",
  amountCents: 123_456_78,
  period: "2026-09",
  dueDate: "2026-09-05",
  retryAt: new Date("2026-09-06T23:30:00Z"),
  timeZone: "America/New_York",
};

describe("renderNotification", () => {
  it.each(NOTIFICATION_TEMPLATES)(
    "%s email has a subject and names the family and amount",
    (template) => {
      const r = renderNotification(template, "email", data);
      expect(r.subject).toContain(data.schoolName);
      expect(r.body).toContain(data.familyName);
      expect(r.body).toContain("$123,456.78");
    },
  );

  it.each(NOTIFICATION_TEMPLATES)("%s SMS has no subject and fits one segment", (template) => {
    const r = renderNotification(template, "sms", data);
    expect(r.subject).toBeNull();
    expect(r.body.length).toBeLessThanOrEqual(SMS_MAX_LENGTH);
    expect(r.body).toContain("$123,456.78");
  });

  it("shows the retry date in the school's time zone", () => {
    const ny = renderNotification("payment_failed", "email", data);
    expect(ny.body).toContain("Sep 6, 2026");
    expect(ny.body).toContain("7:30");
    const tokyo = renderNotification("payment_failed", "email", {
      ...data,
      timeZone: "Asia/Tokyo",
    });
    expect(tokyo.body).toContain("Sep 7, 2026");
  });

  it("is deterministic", () => {
    expect(renderNotification("invoice_issued", "email", data)).toEqual(
      renderNotification("invoice_issued", "email", data),
    );
  });

  it("rejects missing template data", () => {
    expect(() =>
      renderNotification("payment_failed", "email", { ...data, retryAt: undefined }),
    ).toThrow(/retryAt/);
    expect(() =>
      renderNotification("invoice_issued", "sms", { ...data, period: undefined }),
    ).toThrow(/period/);
  });

  it("refuses an SMS longer than one segment", () => {
    expect(() =>
      renderNotification("payment_failed", "sms", { ...data, schoolName: "X".repeat(120) }),
    ).toThrow(/max 160/);
  });
});

describe("RetryLaterError", () => {
  it("carries a non-negative integer delay", () => {
    expect(new RetryLaterError(15_000, "503").retryAfterMs).toBe(15_000);
    expect(() => new RetryLaterError(-1, "bad")).toThrow(RangeError);
  });
});
