import "server-only";
import { z } from "zod";

const flag = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");

const serverEnvSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1, "NEXT_PUBLIC_SUPABASE_ANON_KEY is required"),
  // Optional: without it the Stripe webhook route answers 503.
  STRIPE_WEBHOOK_SECRET: z.string().trim().optional(),
  // Monitor → Chaos panel (admins only). Never on a deployment with real data.
  CHAOS_ENABLED: flag,
  // Public demo: the /demo page signs visitors in as a seeded user with one click. Never with real data.
  DEMO_MODE: flag,
  // Parent portal card update. Real Stripe test mode needs both keys (SetupIntent + Payment Element); otherwise
  // STRIPE_FAKE=true shows a test-card form (4242 4242 4242 4242) backed by the built-in fake.
  STRIPE_SECRET_KEY: z.string().trim().optional(),
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z.string().trim().optional(),
  STRIPE_FAKE: flag,
  // Server only: signs short-lived download links for PDFs in the private "documents" bucket. Without it the
  // download route answers 503.
  SUPABASE_URL: z.string().trim().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().trim().optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cached: ServerEnv | undefined;

/** Validated server env. Throws with a readable message listing every missing/invalid variable. */
export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = serverEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment (see .env.example): ${problems}`);
  }
  cached = parsed.data;
  return cached;
}
