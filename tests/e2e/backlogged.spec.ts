/// <reference lib="dom" />

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { z } from "zod";
import type { APIRequestContext, Page } from "@playwright/test";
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

async function addGame(request: APIRequestContext, igdbId: number, fields: Record<string, unknown>) {
  await expect(await request.post("/api/actions/library.add", { data: { igdbId, ...fields } })).toBeOK();
}

async function openRating(page: Page, gameName: string) {
  const name = `Rate ${gameName}`;
  await page.getByRole("button", { name, exact: true }).click();
  return page.getByRole("dialog", { name });
}

test("rates a shelf cover in half points, saves once, and the cover moves lanes", async ({ page, backlogged }) => {
  await page.goto("/shelf");
  const dialog = await openRating(page, favorite.name);
  const slider = dialog.getByRole("slider");
  await page.keyboard.press("8");
  await page.keyboard.press(".");
  await expect(slider).toHaveAttribute("aria-valuenow", "8.5");
  // nothing is written until Save
  expect(backlogged.entry(favorite.igdbId)?.userRating).toBe(9);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Rated Clock Orchard 8.5.")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => backlogged.entry(favorite.igdbId)?.userRating).toBe(8.5);
  const loved = page.getByRole("region", { name: /Loved it/ });
  await expect(loved.getByRole("button", { name: "Rate Clock Orchard" }).getByText("8.5", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: /The canon/ })).toHaveCount(0);

  const again = await openRating(page, favorite.name);
  await again.getByRole("button", { name: "Playing", exact: true }).click();
  await page.keyboard.press("Enter");
  await expect(toast(page, "Moved Clock Orchard to Playing.")).toBeVisible();
  await expect.poll(() => backlogged.entry(favorite.igdbId)?.status).toBe("playing");

  await page.reload();
  const playing = page.getByRole("region", { name: "Playing", exact: true });
  await expect(playing.getByRole("button", { name: "Rate Clock Orchard" }).getByText("8.5", { exact: true })).toBeVisible();
  const reopened = await openRating(page, favorite.name);
  await expect(reopened.getByRole("slider")).toHaveAttribute("aria-valuenow", "8.5");
  await expect(reopened.getByRole("button", { name: "Playing", exact: true })).toHaveAttribute("aria-pressed", "true");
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

test("recalls a year batch and rates, passes, skips, wishes and undoes cards from the inline panel", async ({ page, backlogged }) => {
  const [rated, passed, skipped, wanted] = recallGames;
  await page.goto("/recall");
  await expect(page.getByRole("heading", { name: clockPick.name, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "By year" }).click();
  await page.getByRole("spinbutton", { name: "Release year" }).fill("2004");
  await page.getByRole("button", { name: "New batch" }).click();
  await expect(page.getByRole("heading", { name: rated.name, exact: true })).toBeVisible();

  // digits and `.` reach the inline panel from anywhere on the page; Enter saves and deals the next card
  await page.keyboard.press("8");
  await page.keyboard.press(".");
  await expect(page.getByRole("slider")).toHaveAttribute("aria-valuenow", "8.5");
  await page.getByRole("textbox", { name: "Notes" }).fill("short and sharp");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, `Rated ${rated.name} 8.5, added it to Played and saved the note on it.`)).toBeVisible();
  await expect(page.getByRole("heading", { name: passed.name, exact: true })).toBeVisible();
  await expect(page.getByRole("slider")).toHaveAttribute("aria-valuetext", "Not rated");

  const answers = page.getByRole("group", { name: "Quick answers" });
  await page.keyboard.press("n");
  await expect(page.getByRole("heading", { name: skipped.name, exact: true })).toBeVisible();
  await answers.getByRole("button", { name: "Not for me" }).click();
  await expect(toast(page, `Marked ${skipped.name} not for me.`)).toBeVisible();
  await expect(page.getByRole("heading", { name: wanted.name, exact: true })).toBeVisible();
  await page.keyboard.press("w");
  await expect(toast(page, `Added ${wanted.name} to Wishlist.`)).toBeVisible();
  await expect(page.getByText("Batch complete.")).toBeVisible();
  expect(backlogged.entry(rated.igdbId)).toMatchObject({ status: "played", userRating: 8.5, notes: "short and sharp" });
  expect(backlogged.entry(passed.igdbId)).toBeUndefined();
  expect(backlogged.entry(skipped.igdbId)?.status).toBe("skipped");
  expect(backlogged.entry(wanted.igdbId)?.status).toBe("wishlist");
  const landing = page.getByRole("region", { name: "Where they land" });
  await expect(landing.getByRole("region", { name: /Loved it/ }).getByRole("button", { name: `Rate ${rated.name}` })).toBeVisible();

  await undo(page, `Added ${wanted.name} to Wishlist.`);
  await expect(toast(page, `Undone: ${wanted.name} is off your shelf again.`)).toBeVisible();
  await expect(toast(page, `Undone: ${wanted.name} is off your shelf again.`).getByRole("button", { name: "Undo" })).toHaveCount(0);
  expect(backlogged.entry(wanted.igdbId)).toBeUndefined();
  await expect(page.getByRole("heading", { name: wanted.name, exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Batch progress" })).toHaveAttribute("aria-valuenow", "3");
});

test("the unrated deck rates a backlog game as played and puts a game off for later", async ({ page, request, backlogged }) => {
  const [backlogGame] = recallGames;
  await addGame(request, backlogGame.igdbId, { status: "backlog" });
  await addGame(request, prism.igdbId, { status: "played" });
  await page.goto("/recall?queue=unrated");
  await expect(page.getByRole("heading", { name: prism.name, exact: true })).toBeVisible();
  await page.keyboard.press("l");
  await expect(page.getByRole("heading", { name: backlogGame.name, exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("backlogged.unrated.later"))).toBeNull();

  await page.keyboard.press("7");
  // a rating on a backlog game means he played it, so it is not a vibe rating
  await expect(page.getByRole("button", { name: "Played", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await expect(toast(page, `Rated ${backlogGame.name} 7 and moved it to Played.`)).toBeVisible();
  await expect(page.getByText("Queue done.", { exact: false })).toBeVisible();
  expect(backlogged.entry(backlogGame.igdbId)).toMatchObject({ status: "played", userRating: 7 });
  expect(backlogged.entry(prism.igdbId)?.userRating).toBeNull();
});

test("undoing a rating preserves a concurrent note edit from another client", async ({ page, request, backlogged }) => {
  await page.goto("/shelf");
  const dialog = await openRating(page, favorite.name);
  await page.keyboard.press("7");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, `Rated ${favorite.name} 7.`)).toBeVisible();

  const notes = "Note from the second client";
  const update = await request.post("/api/actions/library.update", { data: { igdbId: favorite.igdbId, notes } });
  await expect(update).toBeOK();
  await undo(page, `Rated ${favorite.name} 7.`);
  await expect(toast(page, `Undone: ${favorite.name} is back as it was.`)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toMatchObject({ userRating: 9, notes });
  const reopened = await openRating(page, favorite.name);
  await expect(reopened.getByRole("slider")).toHaveAttribute("aria-valuenow", "9");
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
  await dialog.getByRole("link", { name: /Game page/ }).click();
  await page.getByRole("button", { name: "Remove from shelf" }).click();
  await expect(toast(page, `Removed ${favorite.name} from your shelf.`)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toBeUndefined();

  await undo(page, `Removed ${favorite.name} from your shelf.`);
  await expect(toast(page, `Undone: ${favorite.name} is back on your shelf.`)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toEqual(before);
  await expect(page.getByRole("button", { name: "Remove from shelf" })).toBeVisible();
  await page.getByRole("link", { name: "Shelf", exact: true }).click();
  const tier = page.getByRole("region", { name: /The canon/ });
  await expect(tier.getByRole("button", { name: `Rate ${favorite.name}` }).getByText("9", { exact: true })).toBeVisible();
});

test("the generated oneset CLI adds and rates a game on an already-open shelf via SSE", async ({ page, request, backlogged }, testInfo) => {
  const stream = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/actions/stream" &&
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
  await dialog.getByRole("textbox", { name: "Notes" }).fill("  second run: loved the speedruns");
  await dialog.getByLabel("Hours").fill("12.75");
  await dialog.getByRole("button", { name: "Save" }).click();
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
  const reopened = await openRating(page, favorite.name);
  await expect(reopened.getByRole("textbox", { name: "Notes" })).toHaveValue("Original test note");
  await expect(reopened.getByLabel("Hours")).toHaveValue("");
});

test("the vibe filter shows only games rated without playing, and says so in the address", async ({ page, request }) => {
  await addGame(request, prism.igdbId, { status: "wishlist", userRating: 7.5 });
  await page.goto("/shelf");
  const vibe = page.getByRole("button", { name: /Vibe ratings/ });
  await vibe.click();
  await expect(vibe).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/vibe=1/);
  await expect(page.getByRole("button", { name: /^Rate / })).toHaveCount(1);
  const wishlist = page.getByRole("region", { name: "Wishlist", exact: true });
  await expect(wishlist.getByRole("button", { name: `Rate ${prism.name}` })).toHaveAttribute("aria-description", /vibe rating/);
  await page.reload();
  await expect(page.getByRole("button", { name: /^Rate / })).toHaveCount(1);
  await vibe.click();
  await expect(page).not.toHaveURL(/vibe=1/);
  await expect(page.getByRole("button", { name: `Rate ${favorite.name}` })).toBeVisible();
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

// ---------- Compare ----------

const compareGames = new Map<string, number>([[favorite.name, favorite.igdbId],
  ...Array.from({ length: 8 }, (_, index) => [`Saved studio game ${index + 1}`, 600 + index] as [string, number])]);

/** the pair Compare is asking about once the swap has settled and it takes an answer, as IGDB ids */
async function comparePair(page: Page) {
  await expect(page.locator(".compare-ring")).toHaveCount(1);
  await expect(page.locator(".compare-ring-slot[data-answerable]")).toHaveCount(1);
  const names = await page.locator(".compare-ring .compare-name").allTextContents();
  return names.map(name => compareGames.get(name)!) as [number, number];
}

/** waits for a pair other than `previous` to be on screen and answerable */
async function nextComparePair(page: Page, previous: [number, number]) {
  await expect.poll(async () => (await comparePair(page)).join()).not.toBe(previous.join());
  return comparePair(page);
}

test("Compare shows the next pair at once and posts the vote behind it", async ({ page, backlogged }) => {
  backlogged.addRelatedFixtures(6);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let posted = 0;
  await page.route("**/api/actions/comparison.vote", async route => { posted += 1; await held; await route.continue(); });
  await page.goto("/compare");
  const first = await comparePair(page);
  await page.keyboard.press("ArrowLeft");
  // the next pair is up while the vote is still on its way
  const second = await nextComparePair(page, first);
  expect(posted).toBe(1);
  expect(backlogged.comparisons()).toEqual([]);
  release();
  await expect.poll(() => backlogged.comparisons()).toEqual([{ left: first[0], right: first[1], outcome: "left" }]);
  await expect(page.getByText(/^1 vote across 7 games you’ve played and rated/)).toBeVisible();
  expect(await comparePair(page)).toEqual(second);
});

test("a vote that tips a 9 over offers a promotion to 10 as a toast, and taking it rates the game 10", async ({ page, backlogged }) => {
  backlogged.addRelatedFixtures(6);
  expect(backlogged.entry(favorite.igdbId)?.userRating).toBe(9);
  // the rule itself is unit-tested (promotable in src/compare/model.ts); here the server's offer rides on the first vote
  await page.route("**/api/actions/comparison.vote", async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.result.promote = { igdbId: favorite.igdbId, name: favorite.name, userRating: 9, calibrated: 9.5, wins: 5, losses: 0 };
    await route.fulfill({ response, json: body });
  });
  await page.goto("/compare");
  await comparePair(page);
  await page.keyboard.press("ArrowLeft");
  const offer = toast(page, `${favorite.name} keeps winning: 5 of 5 votes`);
  await expect(offer).toBeVisible();
  // Compare itself changed nothing
  expect(backlogged.entry(favorite.igdbId)?.userRating).toBe(9);
  await offer.getByRole("button", { name: "Promote to 10" }).click();
  await expect.poll(() => backlogged.entry(favorite.igdbId)?.userRating).toBe(10);
  await expect(toast(page, favorite.name).getByRole("button", { name: "Undo", exact: true }).first()).toBeVisible();
});

test("Compare posts rapid votes in order and once each", async ({ page, backlogged }) => {
  backlogged.addRelatedFixtures(7);
  // a slow server: each answer outruns the reply that carries the next look-ahead
  await page.route("**/api/actions/comparison.vote", async route => {
    await new Promise(resolve => setTimeout(resolve, 350));
    await route.continue();
  });
  await page.goto("/compare");
  const answers: { left: number; right: number; outcome: string }[] = [];
  let pair = await comparePair(page);
  for (const [key, outcome] of [["ArrowLeft", "left"], ["ArrowRight", "right"], ["ArrowDown", "equal"], ["s", "skip"], ["ArrowLeft", "left"], ["ArrowRight", "right"]] as const) {
    // a double press counts once: the second lands on a pair he has not seen yet, or while the first is held
    await page.keyboard.press(key);
    await page.keyboard.press(key);
    answers.push({ left: pair[0], right: pair[1], outcome });
    pair = await nextComparePair(page, pair);
  }
  await expect.poll(() => backlogged.comparisons()).toEqual(answers);
  await expect(page.getByText(/^5 votes across 8 games you’ve played and rated, 1 skipped/)).toBeVisible();
});

test("Compare undo brings the answered pair back and takes the vote off the server", async ({ page, backlogged }) => {
  backlogged.addRelatedFixtures(6);
  await page.goto("/compare");
  const first = await comparePair(page);
  await page.getByRole("button", { name: /was better$/ }).first().click();
  await nextComparePair(page, first);
  await expect(page.getByRole("button", { name: /^Add a note on / })).toBeVisible();
  await page.keyboard.press("u");
  await expect(toast(page, "Took back:")).toBeVisible();
  expect(await nextComparePair(page, [0, 0])).toEqual(first);
  await expect.poll(() => backlogged.comparisons()).toEqual([]);
  // the pair can be answered again straight away, and that answer counts
  await page.keyboard.press("ArrowRight");
  await nextComparePair(page, first);
  await expect.poll(() => backlogged.comparisons()).toEqual([{ left: first[0], right: first[1], outcome: "right" }]);
});

test("Compare recovers from a failed vote to the server's pair and says so", async ({ page, backlogged }) => {
  backlogged.addRelatedFixtures(6);
  await page.route("**/api/actions/comparison.vote",
    route => route.fulfill({ status: 500, json: { error: { message: "Synthetic outage" } } }), { times: 1 });
  await page.goto("/compare");
  const first = await comparePair(page);
  await page.keyboard.press("ArrowLeft");
  await expect(toast(page, "Couldn’t record")).toContainText("Synthetic outage");
  expect(backlogged.comparisons()).toEqual([]);
  await expect(page.getByText(/^0 votes across 7 games/)).toBeVisible();
  // the deck is back on the server's word and votes again
  const now = await comparePair(page);
  await page.keyboard.press("ArrowRight");
  await nextComparePair(page, now);
  await expect.poll(() => backlogged.comparisons()).toEqual([{ left: now[0], right: now[1], outcome: "right" }]);
  expect(first).toHaveLength(2);
});

// ---------- review fixes, 2 Dec 2026 ----------

/** another client changes a game, and the page has fetched the shelf again after it */
async function changeElsewhere(page: Page, request: APIRequestContext, igdbId: number, fields: Record<string, unknown>) {
  const refreshed = page.waitForResponse(response => response.url().endsWith("/api/actions/library.list"));
  await expect(await request.post("/api/actions/library.update", { data: { igdbId, ...fields } })).toBeOK();
  await refreshed;
}

test("saving only hours leaves a rating changed elsewhere meanwhile alone", async ({ page, request, backlogged }) => {
  await page.goto("/shelf");
  const dialog = await openRating(page, favorite.name);
  await dialog.getByLabel("Hours").fill("3");
  await changeElsewhere(page, request, favorite.igdbId, { userRating: 7 });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, `Logged 3 hours on ${favorite.name}.`)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toMatchObject({ userRating: 7, hoursPlayed: 3, notes: "Original test note" });
});

test("a rating he changed that was also changed elsewhere is refused, his draft comes back, and a second Save is his", async ({ page, request, backlogged }) => {
  await page.goto("/shelf");
  const dialog = await openRating(page, favorite.name);
  await page.keyboard.press("8");
  await changeElsewhere(page, request, favorite.igdbId, { userRating: 7, notes: "From the phone" });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, `${favorite.name} changed somewhere else while you had it open, so nothing was saved.`)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toMatchObject({ userRating: 7, notes: "From the phone" });
  // the popover comes back with his rating, and the note he never touched shows what the other client saved
  const reopened = page.getByRole("dialog", { name: `Rate ${favorite.name}` });
  // the closed one leaves first
  await expect(reopened).toHaveCount(1);
  await expect(reopened.getByRole("slider")).toHaveAttribute("aria-valuenow", "8");
  await expect(reopened.getByRole("textbox", { name: "Notes" })).toHaveValue("From the phone");
  await reopened.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, `Rated ${favorite.name} 8.`)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toMatchObject({ userRating: 8, notes: "From the phone" });
});

test("the Recall panel sends only what he edited and keeps a refused draft for a second Save", async ({ page, request, backlogged }) => {
  await addGame(request, prism.igdbId, { status: "played", hoursPlayed: 2 });
  await page.goto("/recall?queue=unrated");
  await expect(page.getByRole("heading", { name: prism.name, exact: true })).toBeVisible();
  const notes = page.getByRole("textbox", { name: "Notes" });
  await notes.fill("tight shooting");
  // hours he never touched, changed by another client: kept
  await changeElsewhere(page, request, prism.igdbId, { hoursPlayed: 5 });
  // the note he did edit, changed by another client too: refused
  await changeElsewhere(page, request, prism.igdbId, { notes: "phone note" });
  await page.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, `${prism.name} changed somewhere else while you had it open`)).toBeVisible();
  expect(backlogged.entry(prism.igdbId)).toMatchObject({ notes: "phone note", hoursPlayed: 5 });
  await expect(page.getByRole("heading", { name: prism.name, exact: true })).toBeVisible();
  await expect(notes).toHaveValue("tight shooting");
  await expect(page.getByLabel("Hours")).toHaveValue("5");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, `Saved the note on ${prism.name}.`)).toBeVisible();
  expect(backlogged.entry(prism.igdbId)).toMatchObject({ notes: "tight shooting", hoursPlayed: 5, userRating: null });
});

test("a Recall quick answer saves its own field and leaves a note changed elsewhere alone", async ({ page, request, backlogged }) => {
  const [backlogGame] = recallGames;
  await addGame(request, backlogGame.igdbId, { status: "backlog" });
  await page.goto("/recall?queue=unrated");
  await expect(page.getByRole("heading", { name: backlogGame.name, exact: true })).toBeVisible();
  await changeElsewhere(page, request, backlogGame.igdbId, { notes: "maybe someday" });
  await page.keyboard.press("x");
  await expect(toast(page, `Marked ${backlogGame.name} not for me.`)).toBeVisible();
  expect(backlogged.entry(backlogGame.igdbId)).toMatchObject({ status: "skipped", notes: "maybe someday" });
});

test("Escape in Recall clears the draft, so a later Save does not commit it", async ({ page, request, backlogged }) => {
  await addGame(request, prism.igdbId, { status: "played" });
  await page.goto("/recall?queue=unrated");
  await expect(page.getByRole("heading", { name: prism.name, exact: true })).toBeVisible();
  const notes = page.getByRole("textbox", { name: "Notes" });
  await notes.fill("cancel me");
  await page.keyboard.press("Escape");
  await expect(notes).toHaveValue("");
  await page.keyboard.press("7");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, `Rated ${prism.name} 7.`)).toBeVisible();
  expect(backlogged.entry(prism.igdbId)).toMatchObject({ userRating: 7, notes: null });
});

test("Compare undo takes back its own vote or nothing, never another client's", async ({ page, request, backlogged }) => {
  backlogged.addRelatedFixtures(6);
  await page.goto("/compare");
  const first = await comparePair(page);
  await page.keyboard.press("ArrowLeft");
  await nextComparePair(page, first);
  await expect.poll(() => backlogged.comparisons()).toEqual([{ left: first[0], right: first[1], outcome: "left" }]);
  // another tab answers a pair of its own
  const next = await (await request.post("/api/actions/comparison.next", { data: { avoid: first } })).json();
  const theirs = [next.result.pair.left.igdbId, next.result.pair.right.igdbId] as [number, number];
  await expect(await request.post("/api/actions/comparison.vote", { data: { left: theirs[0], right: theirs[1], outcome: "equal" } })).toBeOK();

  await page.keyboard.press("u");
  await expect(toast(page, "Couldn’t take back")).toContainText("another tab or client answered after it, so nothing was taken back");
  expect(backlogged.comparisons()).toEqual([
    { left: first[0], right: first[1], outcome: "left" },
    { left: theirs[0], right: theirs[1], outcome: "equal" },
  ]);
  // the deck is on the server's word again
  await expect(page.getByText(/^2 votes across 7 games/)).toBeVisible();
});

test("an answer given while the previous vote is still on its way is posted after he leaves Compare", async ({ page, backlogged }) => {
  backlogged.addRelatedFixtures(6);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route("**/api/actions/comparison.vote", async route => {
    calls += 1;
    if (calls === 1) await held;
    await route.continue();
  });
  await page.goto("/compare");
  const first = await comparePair(page);
  await page.keyboard.press("ArrowLeft");
  const second = await nextComparePair(page, first);
  // the look-ahead for this pair rides on the held reply, so this answer waits on it
  await page.keyboard.press("ArrowRight");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Shelf" }).click();
  await expect(page).toHaveURL(/\/shelf$/);
  release();
  await expect.poll(() => backlogged.comparisons()).toEqual([
    { left: first[0], right: first[1], outcome: "left" },
    { left: second[0], right: second[1], outcome: "right" },
  ]);
  // coming back shows the server's word, with both answers in it
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Compare" }).click();
  await expect(page.getByText(/^2 votes across 7 games/)).toBeVisible();
  const now = await comparePair(page);
  expect([first.join(), second.join()]).not.toContain(now.join());
});

test("a vote that fails after he left Compare still reaches him as a toast", async ({ page, backlogged }) => {
  backlogged.addRelatedFixtures(6);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/actions/comparison.vote", async route => {
    await held;
    await route.fulfill({ status: 500, json: { error: { message: "Synthetic outage" } } });
  }, { times: 1 });
  await page.goto("/compare");
  const first = await comparePair(page);
  await page.keyboard.press("ArrowLeft");
  await nextComparePair(page, first);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Shelf" }).click();
  await expect(page).toHaveURL(/\/shelf$/);
  release();
  await expect(toast(page, "Couldn’t record")).toContainText("Open Compare to see where things stand.");
  expect(backlogged.comparisons()).toEqual([]);
});

test("undoing Not for me on a suggestion reopens the suggestion as well as taking the game off the shelf", async ({ page, request, backlogged }) => {
  const logged = await request.post("/api/actions/recommendation.log", { data: { igdbId: searchOnly.igdbId, context: "Test suggestion" } });
  await expect(logged).toBeOK();
  await page.goto("/recall");
  await expect(page.getByRole("heading", { name: searchOnly.name, exact: true })).toBeVisible();
  await page.getByRole("group", { name: "Quick answers" }).getByRole("button", { name: "Not for me" }).click();
  await expect(toast(page, `Marked ${searchOnly.name} not for me.`)).toBeVisible();
  const history = async () => (await (await request.post("/api/actions/recommendation.history", { data: {} })).json()).result[0].response;
  await expect.poll(history).toBe("rejected");
  await undo(page, `Marked ${searchOnly.name} not for me.`);
  await expect(toast(page, `Undone: ${searchOnly.name} is off your shelf again.`)).toBeVisible();
  expect(backlogged.entry(searchOnly.igdbId)).toBeUndefined();
  await expect.poll(history).toBeNull();
});

test("Compare picks up a second rated game an agent added while it was open", async ({ page, request }) => {
  // the fixture shelf has one rated game, so Compare starts empty
  await page.goto("/compare");
  await expect(page.getByText("Rate at least two games you have played to compare them.")).toBeVisible();
  const read = page.waitForResponse(response => response.url().endsWith("/api/actions/library.list"));
  await addGame(request, prism.igdbId, { status: "played", userRating: 8 });
  await read;
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Shelf" }).click();
  await expect(page.getByRole("button", { name: `Rate ${prism.name}`, exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Compare" }).click();
  await expect(page.getByText("Rate at least two games you have played to compare them.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: new RegExp(prism.name) }).first()).toBeVisible();
});

test("the unrated queue says a game put off comes back next visit, and it does after a reload", async ({ page, request }) => {
  await addGame(request, prism.igdbId, { status: "played" });
  await page.goto("/recall?queue=unrated");
  await expect(page.getByRole("heading", { name: prism.name, exact: true })).toBeVisible();
  await page.keyboard.press("l");
  await expect(page.getByText("Queue done.", { exact: false })).toHaveText("Queue done. Games you put off come back on your next visit.");
  await page.reload();
  await expect(page.getByRole("heading", { name: prism.name, exact: true })).toBeVisible();
});

test("saving only hours leaves an untouched note exactly as it was stored", async ({ page, request, backlogged }) => {
  const notes = "line one\nline two  ";
  await expect(await request.post("/api/actions/library.update", { data: { igdbId: favorite.igdbId, notes } })).toBeOK();
  await page.goto("/shelf");
  const dialog = await openRating(page, favorite.name);
  await expect(dialog.getByRole("textbox", { name: "Notes" })).toHaveValue(notes);
  await dialog.getByLabel("Hours").fill("4");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, `Logged 4 hours on ${favorite.name}.`)).toBeVisible();
  expect(backlogged.entry(favorite.igdbId)).toMatchObject({ notes, hoursPlayed: 4 });
});

test("Discover's release year is saved for the library, deals a round from that year, and survives a reload", async ({ page, request }) => {
  const year = page.getByRole("spinbutton", { name: "PC games released from" });
  const update = page.getByRole("button", { name: "Update picks" });
  const pick = (name: string) => page.getByRole("article", { name, exact: true });
  await page.goto("/");
  await expect(year).toHaveValue("2000");
  await expect(update).toBeDisabled();
  await expect(pick(clockPick.name)).toBeVisible();

  await year.fill("2003");
  await update.click();
  const saved = "Discover now suggests PC games released from 2003 on.";
  await expect(toast(page, saved)).toBeVisible();
  await expect(pick(clockPick.name)).toHaveCount(0);
  await expect(pick(recallGames[0].name)).toBeVisible();
  await undo(page, saved);
  await expect(toast(page, "Undone: Discover is back to games from 2000 on.")).toBeVisible();
  await expect(year).toHaveValue("2000");
  await expect(pick(clockPick.name)).toBeVisible();

  await year.fill("2003");
  await year.press("Enter");
  await expect(toast(page, saved).first()).toBeVisible();
  await expect(pick(clockPick.name)).toHaveCount(0);
  await page.reload();
  await expect(year).toHaveValue("2003");
  await expect(pick(recallGames[0].name)).toBeVisible();
  await expect(pick(clockPick.name)).toHaveCount(0);
  const stored = await request.post("/api/actions/discovery.settings", { data: {} });
  expect((await stored.json()).result).toEqual({ fromYear: 2003 });
});
