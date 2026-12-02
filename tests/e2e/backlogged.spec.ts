/// <reference lib="dom" />

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { z } from "zod";
import type { Page } from "@playwright/test";
import { expect, games, recallGames, test } from "./fixtures.js";

const run = promisify(execFile);
const { favorite, clockPick, prism, prismSequel, searchOnly, cliOnly } = games;

/** the toast that says `text`, for reading it or using its Undo */
function toast(page: Page, text: string) {
  return page.getByRole("listitem").filter({ hasText: text });
}

async function undo(page: Page, text: string) {
  await toast(page, text).getByRole("button", { name: "Undo", exact: true }).click();
}

async function openRating(page: Page, gameName: string) {
  const name = `Rate ${gameName}`;
  await page.getByRole("button", { name, exact: true }).click();
  return page.getByRole("dialog", { name });
}

test("rates a shelf cover in half points and persists the rating and status", async ({ page, backlogged }) => {
  await page.goto("/shelf");
  const dialog = await openRating(page, favorite.name);
  await dialog.getByRole("button", { name: "Rate 8 out of 10" }).click();
  await toast(page, "Rated Clock Orchard 8.").waitFor();
  await dialog.getByRole("button", { name: "Toggle half point" }).click();
  await expect(toast(page, "Rated Clock Orchard 8.5.")).toBeVisible();
  await expect(dialog.getByText("8.5/10")).toBeVisible();
  await expect.poll(() => backlogged.entry(favorite.igdbId)?.userRating).toBe(8.5);

  await dialog.getByRole("button", { name: "Playing", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Playing", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(toast(page, "Moved Clock Orchard to Playing.")).toBeVisible();
  await expect.poll(() => backlogged.entry(favorite.igdbId)?.status).toBe("playing");

  await page.reload();
  const playing = page.getByRole("region", { name: "Playing", exact: true });
  await expect(playing.getByRole("button", { name: "Rate Clock Orchard" }).getByText("8.5", { exact: true })).toBeVisible();
  await openRating(page, favorite.name);
  await expect(dialog.getByRole("button", { name: "Toggle half point" })).toHaveAttribute("aria-pressed", "true");
});

test("slash search can find games during initial load and only adds after the shelf is ready", async ({ page, backlogged }) => {
  let releaseLibrary = () => {};
  const initialLoad = new Promise<void>((resolve) => { releaseLibrary = resolve; });
  await page.route("**/api/actions/library.list", async (route) => {
    await initialLoad;
    await route.continue();
  }, { times: 1 });

  try {
    await page.goto("/shelf");
    await expect(page.getByText("Opening your shelf…")).toBeVisible();
    await page.keyboard.press("/");
    const search = page.getByRole("searchbox", { name: "Add or find a game" });
    await expect(search).toBeFocused();
    await search.fill(searchOnly.name);
    const add = page.getByRole("button", { name: `Add ${searchOnly.name}` });
    await expect(add).toBeDisabled();
    expect(backlogged.entry(searchOnly.igdbId)).toBeUndefined();

    releaseLibrary();
    await expect(add).toBeEnabled();
    await add.click();
    await expect(toast(page, `Added ${searchOnly.name} to Backlog.`)).toBeVisible();
    expect(backlogged.entry(searchOnly.igdbId)?.status).toBe("backlog");
    const backlog = page.getByRole("region", { name: "Backlog", exact: true });
    await expect(backlog.getByRole("button", { name: `Rate ${searchOnly.name}` })).toBeVisible();
  } finally {
    releaseLibrary();
  }
});

const discoveryResult = z.object({
  result: z.object({ ranked: z.array(z.object({ id: z.number(), tasteScore: z.number() })) }),
});

test("rating a discovery pick deals a new list and refits the taste evidence", async ({ page, backlogged }) => {
  const initialPicks = page.waitForResponse("**/api/actions/discovery.get");
  await page.goto("/");
  const before = discoveryResult.parse(await (await initialPicks).json()).result.ranked;
  const beforeSequel = before.find((pick) => pick.id === prismSequel.igdbId);
  expect(beforeSequel?.tasteScore).toBe(0);
  expect(before[0]?.id).toBe(clockPick.igdbId);

  const pick = page.getByRole("article", { name: prism.name, exact: true });
  await pick.getByRole("button", { name: "Played it" }).click();
  const dialog = page.getByRole("dialog", { name: `Rate ${prism.name}` });
  // the panel opens on the rating: 0 is ten, Enter saves and closes it
  await page.keyboard.press("0");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(toast(page, `Rated ${prism.name} 10 and added it to Played.`)).toBeVisible();

  const sequel = page.getByRole("article", { name: prismSequel.name, exact: true });
  await expect(pick).toHaveCount(0);
  await expect(sequel.getByRole("link", { name: `${prism.name}, your rating 10 out of 10` })).toBeVisible();
  const canon = page.getByRole("region", { name: /From your canon|For your shelf/ });
  await expect(canon.getByRole("article", { name: prismSequel.name, exact: true })).toBeVisible();
  expect(backlogged.entry(prism.igdbId)).toMatchObject({ status: "played", userRating: 10 });
});

test("recalls a year batch and fast rates, passes, skips, wants and undoes cards", async ({ page, backlogged }) => {
  const [rated, passed, skipped, wanted] = recallGames;
  await page.goto("/recall");
  await expect(page.getByRole("heading", { name: clockPick.name, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "By year" }).click();
  await page.getByRole("spinbutton", { name: "Release year" }).fill("2004");
  await page.getByRole("button", { name: "New batch" }).click();
  await expect(page.getByRole("heading", { name: rated.name, exact: true })).toBeVisible();

  await page.keyboard.press(".");
  await expect(page.getByRole("button", { name: "Rate 8.5 out of 10" })).toBeVisible();
  await page.keyboard.press("8");
  await expect(toast(page, `Rated ${rated.name} 8.5 and added it to Played.`)).toBeVisible();
  await expect(page.getByRole("heading", { name: passed.name, exact: true })).toBeVisible();

  await page.keyboard.press("n");
  await expect(page.getByRole("heading", { name: skipped.name, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Not for me" }).click();
  await expect(toast(page, `Marked ${skipped.name} not for me.`)).toBeVisible();
  await expect(page.getByRole("heading", { name: wanted.name, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Want it" }).click();
  await expect(toast(page, `Added ${wanted.name} to Wishlist.`)).toBeVisible();
  await expect(page.getByText("Batch complete.")).toBeVisible();
  expect(backlogged.entry(rated.igdbId)).toMatchObject({ status: "played", userRating: 8.5 });
  expect(backlogged.entry(passed.igdbId)).toBeUndefined();
  expect(backlogged.entry(skipped.igdbId)?.status).toBe("skipped");
  expect(backlogged.entry(wanted.igdbId)?.status).toBe("wishlist");

  await undo(page, `Added ${wanted.name} to Wishlist.`);
  await expect(toast(page, `Undone: ${wanted.name} is off your shelf again.`)).toBeVisible();
  await expect(toast(page, `Undone: ${wanted.name} is off your shelf again.`).getByRole("button", { name: "Undo" })).toHaveCount(0);
  expect(backlogged.entry(wanted.igdbId)).toBeUndefined();
  await expect(page.getByRole("heading", { name: wanted.name, exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Batch progress" })).toHaveAttribute("aria-valuenow", "3");
});

test("undoing a rating preserves a concurrent note edit from another client", async ({ page, request, backlogged }) => {
  await page.goto("/shelf");
  const dialog = await openRating(page, favorite.name);
  await dialog.getByRole("button", { name: "Rate 7 out of 10" }).click();
  await expect(toast(page, `Rated ${favorite.name} 7.`)).toBeVisible();

  const notes = "Note from the second client";
  const update = await request.post("/api/actions/library.update", { data: { igdbId: favorite.igdbId, notes } });
  await expect(update).toBeOK();
  await undo(page, `Rated ${favorite.name} 7.`);
  await expect(toast(page, `Undone: ${favorite.name} is back as it was.`)).toBeVisible();
  await expect(dialog.getByText("9/10")).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toMatchObject({ userRating: 9, notes });
});

test("undoing shelf removal restores the original ID, rating, notes and exact dates", async ({ page, backlogged }) => {
  const before = backlogged.entry(favorite.igdbId);
  expect(before).toMatchObject({
    createdAt: "2004-01-02 03:04:05",
    startedAt: "2005-02-03 04:05:06",
    completedAt: "2006-03-04 05:06:07",
    updatedAt: "2007-04-05 06:07:08",
  });

  await page.goto("/shelf");
  const dialog = await openRating(page, favorite.name);
  await dialog.getByRole("link", { name: "Game details" }).click();
  await page.getByRole("button", { name: "Remove from shelf" }).click();
  await expect(toast(page, `Removed ${favorite.name} from your shelf.`)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toBeUndefined();

  await undo(page, `Removed ${favorite.name} from your shelf.`);
  await expect(toast(page, `Undone: ${favorite.name} is back on your shelf.`)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toEqual(before);
  await expect(page.getByRole("button", { name: "Remove from shelf" })).toBeVisible();
  await page.getByRole("link", { name: "Shelf", exact: true }).click();
  const tier = page.getByRole("region", { name: /Would replay/ });
  await expect(tier.getByRole("button", { name: `Rate ${favorite.name}` }).getByText("9", { exact: true })).toBeVisible();
});

test("the generated oneset CLI adds and rates a game on an already-open shelf via SSE", async ({ page, request, backlogged }, testInfo) => {
  const stream = page.waitForResponse((response) =>
    response.url().endsWith("/api/actions/stream") &&
    response.ok() &&
    response.headers()["content-type"]?.startsWith("text/event-stream") === true,
  );
  await page.goto("/shelf");
  await expect(page.getByRole("heading", { name: /^Shelf/ })).toBeVisible();
  await stream;

  const response = await request.get("/cli/backlogged.mjs");
  await expect(response).toBeOK();
  const cli = testInfo.outputPath("backlogged.mjs");
  await mkdir(testInfo.outputDir, { recursive: true });
  await writeFile(cli, await response.body());
  const call = (action: string, ...flags: string[]) => run(process.execPath, [
    cli, action, "--igdb-id", String(cliOnly.igdbId), ...flags,
  ], {
    // cli config and credentials must never come from the user's environment.
    env: { BACKLOGGED_URL: backlogged.url, XDG_CONFIG_HOME: testInfo.outputDir },
    timeout: 5000,
  });

  const cover = page.getByRole("button", { name: `Rate ${cliOnly.name}`, exact: true });
  await expect(cover).toHaveCount(0);
  await call("library.add", "--status", "played");
  await expect(page.getByRole("region", { name: "Unrated" }).getByRole("button", { name: `Rate ${cliOnly.name}` })).toBeVisible();
  await call("library.update", "--user-rating", "7.5");
  await expect(cover.getByText("7.5", { exact: true })).toBeVisible();
});


test("a cached related pick stays actionable during an outage and moves to the shelf lane", async ({ page, backlogged }) => {
  const candidate = games.indirect;
  backlogged.addRelatedFixtures(20);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/game/${favorite.igdbId}`);
  const savedLane = page.getByRole("region", { name: "On your shelf" });
  const savedList = savedLane.getByRole("list");
  const savedCovers = savedList.getByRole("listitem");
  await expect(savedCovers).toHaveCount(12);
  await expect(savedLane.getByRole("button", { name: "Show 8 more" })).toBeVisible();
  const scrolled = await savedList.evaluate(list => {
    list.scrollLeft = list.scrollWidth;
    return list.scrollLeft;
  });
  expect(scrolled).toBeGreaterThan(0);
  const choices = page.getByRole("group", { name: `Actions for ${candidate.name}` });
  await choices.getByRole("button", { name: "Add to wishlist" }).waitFor();
  backlogged.stopLookups();
  await choices.getByRole("button", { name: "Add to wishlist" }).click();
  await expect(toast(page, `Added ${candidate.name} to Wishlist.`)).toBeVisible();
  await expect(choices).toHaveCount(0);
  await expect(savedLane.getByRole("link", { name: candidate.name })).toBeVisible();
  expect(backlogged.entry(candidate.igdbId)).toMatchObject({ status: "wishlist" });
  await expect(savedCovers.first().getByRole("link", { name: candidate.name })).toBeVisible();
  await expect.poll(() => savedList.evaluate(list => list.scrollLeft)).toBe(0);
  await savedLane.getByRole("button", { name: "Show 9 more" }).click();
  await expect(savedCovers).toHaveCount(21);
  await savedLane.getByRole("button", { name: "Show fewer" }).click();
  await expect(savedCovers).toHaveCount(12);
});


test("a 546-game shelf stays one row per tier at phone width and expands in pages", async ({ page, backlogged }) => {
  const entry = backlogged.entry(favorite.igdbId);
  expect(entry).toBeDefined();
  if (!entry) throw new Error("Missing shelf fixture");
  const games = Array.from({ length: 546 }, (_, index) => ({
    ...entry, id: index + 10, notes: null, userRating: [10, 9.5, 8, 7.5, 6][index % 5],
    game: { ...entry.game, igdbId: index + 10_000, name: `Fixture game ${String(index + 1).padStart(3, '0')}` },
  }));
  await page.route("**/api/actions/library.list", route => route.fulfill({ json: { result: games } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/shelf");
  await expect(page.getByRole("heading", { name: /Shelf 546 games/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compact covers" })).toHaveAttribute("aria-pressed", "true");
  const tier = page.getByRole("region", { name: /The canon/ });
  const covers = tier.getByRole("list");
  const size = await covers.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth, wrap: getComputedStyle(element).flexWrap }));
  expect(size.wrap).toBe("nowrap");
  expect(size.scroll).toBeGreaterThan(size.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await tier.getByRole("button", { name: "Show grid" }).click();
  await expect(covers.getByRole("button", { name: /^Rate/ })).toHaveCount(36);
  await tier.getByRole("button", { name: "Show 36 more" }).click();
  await expect(covers.getByRole("button", { name: /^Rate/ })).toHaveCount(72);
});


test("edits notes and hours from the cover, then undoes just those fields", async ({ page, backlogged }) => {
  await page.goto("/shelf");
  const dialog = await openRating(page, favorite.name);
  await dialog.getByLabel("Notes", { exact: true }).fill("  second run: loved the speedruns");
  await dialog.getByLabel("Hours played").fill("12.75");
  await dialog.getByRole("button", { name: "Save details" }).click();
  const saved = `Saved the note on ${favorite.name} and logged 12.75 hours on it.`;
  await expect(toast(page, saved)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toMatchObject({
    userRating: 9, notes: "  second run: loved the speedruns", hoursPlayed: 12.75,
  });
  await undo(page, saved);
  await expect(toast(page, `Undone: ${favorite.name} is back as it was.`)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toMatchObject({
    userRating: 9, notes: "Original test note", hoursPlayed: null,
  });
  await expect(dialog.getByLabel("Notes", { exact: true })).toHaveValue("Original test note");
  await expect(dialog.getByLabel("Hours played")).toHaveValue("");
});


test("Discover preserves API order and discloses a negative match honestly", async ({ page, request }) => {
  await expect(await request.post("/api/actions/library.update", { data: { igdbId: favorite.igdbId, userRating: 10 } })).toBeOK();
  await expect(await request.post("/api/actions/library.add", { data: { igdbId: prism.igdbId, status: "played", userRating: 1 } })).toBeOK();
  const incoming = page.waitForResponse("**/api/actions/discovery.get");
  await page.goto("/");
  const candidate = z.object({ id: z.number(), tasteScore: z.number(), game: z.object({ name: z.string() }) });
  const { result: { ranked, wildcard } } = z.object({ result: z.object({ ranked: z.array(candidate), wildcard: candidate.nullable() }) })
    .parse(await (await incoming).json());
  const leading = page.getByRole("region", { name: "For your shelf" });
  await expect(leading.getByRole("article")).toHaveCount(4);
  const visibleOrder = await leading.getByRole("article").evaluateAll(cards => cards.map(card => card.getAttribute("aria-label")));
  expect(visibleOrder).toEqual(ranked.slice(0, 4).map(pick => pick.game.name));
  const match = [...ranked, wildcard].find(pick => pick?.id === prismSequel.igdbId);
  expect(match?.tasteScore).toBeLessThan(0);
  const conflicted = page.getByRole("article", { name: prismSequel.name, exact: true });
  await expect(conflicted.getByText("Some of your ratings point against this pick.")).toBeVisible();
  await expect(conflicted.getByRole("link", { name: `${prism.name}, your rating 1 out of 10` })).toBeVisible();
});
