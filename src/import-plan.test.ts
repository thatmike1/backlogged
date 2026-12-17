import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { addToLibrary, getDb, upsertGame } from "./db/index.js";
import { emptyMetadata } from "./types/index.js";

test("an import dry run on a legacy library leaves the file exactly as it was", async () => {
  const dir = mkdtempSync(join(tmpdir(), "backlogged-import-"));
  try {
    const path = join(dir, "legacy.db");
    const legacy = getDb(path);
    const id = upsertGame(legacy, {
      ...emptyMetadata, igdbId: 9002, name: "Synthetic Harbor", slug: "synthetic-harbor", summary: null, storyline: null,
      coverUrl: null, releaseDate: null, rating: null, ratingCount: null, genres: [], themes: [], platforms: [], gameModes: [], similarGames: [],
    });
    addToLibrary(legacy, id, "played", { userRating: 10 });
    // as the old single-library build left it: no data migrations yet
    legacy.exec("DELETE FROM migrations; DELETE FROM rating_shift;");
    legacy.close();
    const plan = join(dir, "plan.json");
    writeFileSync(plan, JSON.stringify({ source: "test", notePrefix: "", games: [] }));

    const before = readFileSync(path);
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "src/import-plan.ts", plan], {
      env: { ...process.env, BACKLOGGED_DB: path },
    });
    assert.match(stdout, /dry run, nothing written/);
    assert.deepEqual(readFileSync(path), before);
    assert.deepEqual(readdirSync(dir).sort(), ["legacy.db", "plan.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
