import assert from "node:assert/strict";
import { test } from "node:test";
import { statusForProgress } from "./scale.mjs";

test("drifting off keeps a game in Played, never Dropped: he would happily go back", () => {
  for (const status of [undefined, null, "backlog", "playing", "played", "dropped"] as const) {
    assert.equal(statusForProgress("drifted", status), "played");
  }
  assert.equal(statusForProgress("abandoned", "played"), "dropped");
  assert.equal(statusForProgress("finished", "dropped"), "played");
});
