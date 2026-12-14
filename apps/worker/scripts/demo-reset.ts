/**
 * pnpm demo:reset --yes [--fake] — wipe ALL data in DATABASE_URL and seed the public demo again (the same code as the
 * worker's nightly demo.reset job). Use it for the first seed of a cloud project and for a manual reset.
 *
 * Cards: --fake gives families the built-in fake Stripe's cards; otherwise STRIPE_SECRET_KEY (test key) creates real
 * test-mode customers; with neither, families stay without cards. With SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY the
 * old PDFs are deleted from Storage too.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb } from "@tbs/db";
import { createStorageClient, DOCUMENTS_BUCKET } from "@tbs/documents";
import { createStripe } from "@tbs/payments";
import { runDemoReset, type DemoCards } from "../src/demo-reset";

const rootEnv = fileURLToPath(new URL("../../../.env.local", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const args = process.argv.slice(2);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set DATABASE_URL (the database to reset)");
const host = new URL(databaseUrl).host;
if (!args.includes("--yes")) {
  console.error(
    `This deletes ALL data in ${host} and seeds the demo again. Re-run with --yes to go ahead.`,
  );
  process.exit(1);
}

const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
const cards: DemoCards = args.includes("--fake")
  ? { mode: "fake" }
  : secretKey
    ? { mode: "stripe", stripe: createStripe(secretKey) }
    : { mode: "none" };
const supabaseUrl = process.env.SUPABASE_URL?.trim();
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
const storage =
  supabaseUrl && serviceRoleKey
    ? createStorageClient({ url: supabaseUrl, serviceRoleKey, bucket: DOCUMENTS_BUCKET })
    : null;

const db = createDb(databaseUrl, { max: 2 });
try {
  const result = await runDemoReset(db, null, {
    cards,
    storage,
    warn: (error, message) => console.warn(message, error),
  });
  console.log(`Reset ${host}:`, { ...result, cardsMode: cards.mode });
  if (cards.mode === "none") {
    console.warn(
      "No --fake and no STRIPE_SECRET_KEY: families have no saved cards (charges stay queued).",
    );
  }
} finally {
  await db.end();
}
