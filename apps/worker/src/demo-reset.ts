import { resetDemoData, type Db } from "@tbs/db";
import type { StorageClient } from "@tbs/documents";
import { seedFamilyCards, type Stripe } from "@tbs/payments";

/** Where the demo's saved cards come from after a reset. */
export type DemoCards =
  | { mode: "stripe"; stripe: Stripe }
  | { mode: "fake" }
  /** No Stripe on this worker: families stay without cards (charges stay queued). */
  | { mode: "none" };

export interface DemoResetDeps {
  cards: DemoCards;
  /** Deletes the wiped documents' files; null = leave them (no Storage credentials). */
  storage: StorageClient | null;
  /** Injectable for tests; defaults to the real `private.demo_reset`. */
  reset?: (db: Db, keepJobId: string | null) => Promise<string[]>;
  /** Injectable for tests; defaults to `seedFamilyCards`. */
  seedCards?: (db: Db, stripe: Stripe | null) => Promise<{ created: number }>;
  warn?: (error: unknown, message: string) => void;
}

export interface DemoResetResult {
  /** Documents rows that existed before the reset. */
  documents: number;
  /** Files deleted from Storage (null: not attempted or failed). */
  filesRemoved: number | null;
  /** Families that got a saved card. */
  cards: number;
}

/**
 * Wipe the public demo and seed it again (one DB transaction), then give the families their test cards back and
 * delete the old PDFs. Safe to repeat: every step converges on the same seeded state. Storage cleanup is best-effort:
 * a failure only leaves orphaned files behind, so it is logged, not thrown.
 */
export async function runDemoReset(
  db: Db,
  keepJobId: string | null,
  deps: DemoResetDeps,
): Promise<DemoResetResult> {
  const reset = deps.reset ?? resetDemoData;
  const seedCards = deps.seedCards ?? seedFamilyCards;

  const paths = await reset(db, keepJobId);

  let cards = 0;
  if (deps.cards.mode !== "none") {
    const result = await seedCards(db, deps.cards.mode === "stripe" ? deps.cards.stripe : null);
    cards = result.created;
  }

  let filesRemoved: number | null = null;
  if (deps.storage && paths.length > 0) {
    try {
      filesRemoved = await deps.storage.remove(paths);
    } catch (error) {
      deps.warn?.(error, "demo reset: could not delete old document files (left orphaned)");
    }
  } else if (paths.length === 0) {
    filesRemoved = 0;
  }
  return { documents: paths.length, filesRemoved, cards };
}
