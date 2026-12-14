import "server-only";

/** Seeded users behind the "Try the demo" buttons (private.seed_demo, migration 0012). Public demo only. */
export const DEMO_ACCOUNTS = {
  admin: {
    email: "admin@maple.test",
    title: "School admin",
    description:
      "Everything an accountant can do, plus the Chaos panel: decline cards, replay webhooks, kill the worker.",
    home: "/monitor",
  },
  accountant: {
    email: "accountant@maple.test",
    title: "Accountant",
    description:
      "Families, fee plans, billing runs, adjustments, refunds and the live System Monitor.",
    home: "/families",
  },
  parent: {
    email: "parent1@maple.test",
    title: "Parent",
    description: "The Anderson family's portal: balance, invoices, statements and the saved card.",
    home: "/portal",
  },
} as const;

export type DemoRole = keyof typeof DEMO_ACCOUNTS;

/** The seed's shared password. Not a secret: every demo user is public, and the data resets nightly. */
export const DEMO_PASSWORD = "Password123!";
