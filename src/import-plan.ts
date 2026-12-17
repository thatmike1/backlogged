/**
 * applies a hand-checked import plan through the library's own actions. the plan is personal and stays in the
 * ignored data/ folder; this script only knows its shape. dry run by default:
 *   BACKLOGGED_DB=path npx tsx src/import-plan.ts data/import/plan.json [--apply]
 * rules: an entry already on the shelf keeps its status, score and notes, except for an explicit
 * existingStatusChange whose "from" still matches; a new shelf game never gets a rating; a "recommend" entry
 * not on the shelf is logged as an open recommendation, so Recall's Discover queue asks about it.
 */
import "dotenv/config";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createBackloggedRegistry } from "./actions.js";
import * as db from "./db/index.js";
import { gameStatus } from "./types/index.js";

const planSchema = z.strictObject({
  source: z.string(),
  notePrefix: z.string(),
  games: z.array(z.union([
    z.strictObject({
      title: z.string(), igdbId: z.number().int().positive(), status: gameStatus, note: z.string(),
      hours: z.number().nonnegative().optional(),
      existingStatusChange: z.strictObject({ from: gameStatus, to: gameStatus }).optional(),
    }),
    z.strictObject({ title: z.string(), igdbId: z.number().int().positive(), recommend: z.string() }),
  ])),
});

const [path, flag] = process.argv.slice(2);
if (!path) throw new Error("Usage: npx tsx src/import-plan.ts <plan.json> [--apply]");
const apply = flag === "--apply";
const plan = planSchema.parse(JSON.parse(readFileSync(path, "utf8")));
// a dry run must not run the open-time migrations on the real file, so it reads a private copy
const scratch = apply ? null : mkdtempSync(join(tmpdir(), "backlogged-plan-"));
function preview(dir: string) {
  const source = db.openExisting(process.env.BACKLOGGED_DB ?? db.defaultDbPath, { readOnly: true });
  try {
    source.prepare("VACUUM INTO ?").run(join(dir, "preview.db"));
  } finally {
    source.close();
  }
  return db.getDb(join(dir, "preview.db"));
}
const store = scratch ? preview(scratch) : db.getDb();
const registry = createBackloggedRegistry(store);
const run = (name: string, input: object) => registry.run(name, input, undefined);

const report: Record<string, string[]> = { added: [], statusChanged: [], kept: [], recommended: [], alreadyRecommended: [] };
for (const item of plan.games) {
  const game = db.getGameByIgdbId(store, item.igdbId);
  const entry = game ? db.getLibraryEntry(store, game.id) : null;
  const label = `${item.title} (${item.igdbId})`;
  if (entry) {
    const change = "status" in item ? item.existingStatusChange : undefined;
    if (change && entry.status === change.from) {
      if (apply) await run("library.update", { igdbId: item.igdbId, status: change.to, expected: { status: change.from } });
      report.statusChanged!.push(`${label}: ${change.from} -> ${change.to}`);
    } else {
      report.kept!.push(`${label}: on the shelf as ${entry.status}${entry.userRating === null ? "" : ` ${entry.userRating}`}, left as is`);
    }
    continue;
  }
  if ("status" in item) {
    if (apply) {
      await run("library.add", {
        igdbId: item.igdbId, status: item.status, notes: plan.notePrefix + item.note, ifAbsent: true,
        ...(item.hours === undefined ? {} : { hoursPlayed: item.hours }),
      });
    }
    report.added!.push(`${label}: ${item.status}`);
    continue;
  }
  const context = `${plan.source}: ${item.recommend}`;
  const logged = game && store.prepare("SELECT 1 FROM recommendation_log WHERE game_id = ? AND context = ?").get(game.id, context);
  if (logged) {
    report.alreadyRecommended!.push(label);
    continue;
  }
  if (apply) await run("recommendation.log", { igdbId: item.igdbId, context });
  report.recommended!.push(label);
}

console.log(apply ? "applied" : "dry run, nothing written (pass --apply)");
for (const [kind, lines] of Object.entries(report)) {
  console.log(`\n${kind}: ${lines.length}`);
  for (const line of lines) console.log(`  ${line}`);
}
store.close();
if (scratch) rmSync(scratch, { recursive: true, force: true });
