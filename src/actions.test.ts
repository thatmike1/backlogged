import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ActionError, defineAction } from "oneset";
import { z } from "zod";
import { createBackloggedRegistry } from "./actions.js";
import { getDb, upsertGame } from "./db/index.js";
import { emptyMetadata, type GameData } from "./types/index.js";

const game: GameData = {
  igdbId: 123,
  name: "Test Platformer",
  slug: "test-platformer",
  summary: null,
  storyline: null,
  coverUrl: null,
  releaseDate: null,
  rating: null,
  ratingCount: null,
  genres: ["Platform"],
  themes: [],
  platforms: [],
  gameModes: [],
  similarGames: [],
};
const expanded = { ...game, metadata: { ...emptyMetadata, keywords: ["wall jump"] } };

function fixture() {
  const store = getDb(":memory:");
  const remote = {
    searchGames: async () => [expanded],
    getGameById: async (id: number) => id === game.igdbId ? expanded : null,
    getGamesByIds: async (ids: readonly number[]) => ids.includes(game.igdbId) ? [expanded] : [],
  };
  const registry = createBackloggedRegistry(store, { source: remote });
  const action = (name: string, input: object = {}) => Promise.resolve().then(() => registry.run(name, input, undefined));
  return { store, action };
}

const hasError = (code: string) => (error: unknown) =>
  error instanceof ActionError && error.code === code;

test("library actions validate edits, preserve omitted fields, and allow explicit clears", async (t) => {
  const { store, action } = fixture();
  t.after(() => store.close());

  const id = { igdbId: game.igdbId };
  await assert.rejects(action("library.update", { ...id, status: "playing" }), hasError("not_in_library"));
  await assert.rejects(action("library.add", { ...id, userRating: 0 }), hasError("invalid_input"));
  await assert.rejects(action("library.add", { ...id, hoursPlayed: -1 }), hasError("invalid_input"));
  const added = await action("library.add", { ...id, userRating: 8.5, notes: "first note", hoursPlayed: 0 });
  assert.partialDeepStrictEqual(added, { status: "backlog", game: { igdbId: game.igdbId } });

  const updated = await action("library.update", { ...id, status: "played", hoursPlayed: 2.25 });
  assert.partialDeepStrictEqual(updated, { status: "played", userRating: 8.5, notes: "first note", hoursPlayed: 2.25 });
  assert.deepEqual(await action("library.add", { ...id, status: "skipped" }), updated);
  await assert.rejects(action("library.update", { ...id, rating: 10 }), hasError("invalid_input"));

  const cleared = await action("library.update", { ...id, userRating: null, notes: null, hoursPlayed: null });
  assert.partialDeepStrictEqual(cleared, { status: "played", userRating: null, notes: null, hoursPlayed: null });
  assert.deepEqual(await action("library.list", { status: "played", search: "platformer", genres: ["Platform"] }), [cleared]);
  assert.deepEqual(await action("library.list", { status: "skipped" }), []);
  assert.deepEqual(await action("library.remove", id), { removed: true });
  assert.deepEqual(await action("library.remove", id), { removed: false });
  assert.partialDeepStrictEqual(await action("game.detail", id), { library: null, game: { igdbId: game.igdbId } });
});

test("undoing one edit preserves later edits to other fields and rejects a conflicting undo", async (t) => {
  const { store, action } = fixture();
  t.after(() => store.close());
  const id = { igdbId: game.igdbId };
  const added = z.object({ id: z.number() }).parse(await action("library.add", { ...id, userRating: 7 }));
  await action("library.update", { ...id, userRating: 8, expected: { id: added.id, userRating: 7 } });
  await action("library.update", { ...id, notes: "from another client" });
  const undone = await action("library.update", { ...id, userRating: 7, expected: { id: added.id, userRating: 8 } });
  assert.partialDeepStrictEqual(undone, { userRating: 7, notes: "from another client" });
  await assert.rejects(action("library.update", { ...id, userRating: 6, expected: { id: added.id, userRating: 8 } }), hasError("library_changed"));
  await assert.rejects(action("library.remove", { ...id, expected: { id: added.id, notes: null } }), hasError("library_changed"));
  await assert.rejects(action("library.add", { ...id, ifAbsent: true }), hasError("library_changed"));
});

test("undoing removal restores the exact entry including dates and refuses to replace a newer entry", async (t) => {
  const { store, action } = fixture();
  t.after(() => store.close());
  const id = { igdbId: game.igdbId };
  await action("library.add", { ...id, status: "played", userRating: 9.5, notes: "preserve me" });
  store.prepare("UPDATE library SET started_at = ?, completed_at = ?, created_at = ?, updated_at = ?")
    .run("2002-03-04", "2002-03-05", "2002-01-02", "2002-03-06");
  const before = await action("library.list");
  const { snapshot } = z.object({ snapshot: z.looseObject({ id: z.number() }) }).parse(
    await action("library.remove", { ...id, returnSnapshot: true }),
  );
  assert.deepEqual(await action("library.list"), []);
  await action("library.restore", { ...id, snapshot });
  assert.deepEqual(await action("library.list"), before);
  await action("library.remove", id);
  await action("library.add", { ...id, notes: "new entry" });
  await assert.rejects(action("library.restore", { ...id, snapshot }), hasError("library_changed"));
});

test("backfill enriches cached games and leaves personal library fields intact", async (t) => {
  const { store, action } = fixture();
  t.after(() => store.close());
  upsertGame(store, game);
  const id = { igdbId: game.igdbId };
  await action("library.add", { ...id, status: "played", userRating: 8, notes: "keep me", hoursPlayed: 5 });
  assert.partialDeepStrictEqual(await action("game.detail", id), { game: { keywords: [] } });
  assert.deepEqual(await action("game.backfill"), { requested: 1, updated: 1, missing: [] });
  assert.deepEqual(await action("game.backfill"), { requested: 0, updated: 0, missing: [] });
  assert.partialDeepStrictEqual(await action("game.detail", id), {
    game: { keywords: ["wall jump"] },
    library: { status: "played", userRating: 8, notes: "keep me", hoursPlayed: 5 },
  });
});

test("recommendation outcomes persist after a game leaves the library", async (t) => {
  const { store, action } = fixture();
  t.after(() => store.close());
  const id = { igdbId: game.igdbId };
  await action("library.add", id);
  const logged = z.object({ id: z.number() }).parse(await action("recommendation.log", { ...id, context: "wall jumps" }));
  await action("recommendation.respond", { ...logged, response: "maybe_later" });
  await action("library.remove", id);
  const history = z.array(z.object({ response: z.string(), context: z.string() })).parse(await action("recommendation.history"));
  assert.deepEqual(history, [{ response: "maybe_later", context: "wall jumps" }]);
  await assert.rejects(action("recommendation.respond", { id: 1000, response: "accepted" }), hasError("recommendation_not_found"));
});

test("an extension can register an action against the same database", async (t) => {
  const store = getDb(":memory:");
  t.after(() => store.close());
  const registry = createBackloggedRegistry(store, {
    extend: (db) => [defineAction({
      name: "test.count",
      area: "test",
      summary: "Count games for this test.",
      mutates: false,
      input: z.strictObject({}),
      run: () => db.prepare("SELECT COUNT(*) AS count FROM games").get()?.count,
    })],
  });
  assert.equal(await registry.run("test.count", {}, undefined), 0);
  upsertGame(store, game);
  assert.equal(await registry.run("test.count", {}, undefined), 1);
});

test("opening a pre-metadata database makes a readable backup and rejects the seed path", (t) => {
  const seed = fileURLToPath(new URL("../backlogged.db", import.meta.url));
  assert.throws(() => getDb(seed), /runtime copy/);
  const data = fileURLToPath(new URL("../data/", import.meta.url));
  mkdirSync(data, { recursive: true });
  const scratch = mkdtempSync(join(data, "migration-"));
  t.after(() => rmSync(scratch, { recursive: true }));
  const dbPath = join(scratch, "fixture.db");
  copyFileSync(seed, dbPath);
  const migrated = getDb(dbPath);
  t.after(() => migrated.close());
  const [backupName] = readdirSync(scratch).filter((file) => file.startsWith("fixture.pre-metadata-"));
  assert.ok(backupName);
  const backup = new DatabaseSync(join(scratch, backupName), { readOnly: true });
  t.after(() => backup.close());
  assert.equal(backup.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'game_metadata'").get(), undefined);
  assert.equal(migrated.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'game_metadata'").get()?.["1"], 1);
  assert.deepEqual(
    migrated.prepare("SELECT game_id, status, user_rating, notes, hours_played FROM library ORDER BY id").all(),
    backup.prepare("SELECT game_id, status, user_rating, notes, hours_played FROM library ORDER BY id").all(),
  );
});
