/// <reference lib="dom" />

import { test, expect, type Page } from "@playwright/test";
import { z } from "zod";
import { serveAccounts } from "../account-server.js";
import { migrateAccounts } from "../../src/db/accounts.js";
import { getDb, searchGames, upsertGame } from "../../src/db/index.js";
import { emptyMetadata } from "../../src/types/index.js";

async function register(page: Page, name: string) {
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Account name").fill(name);
  await page.getByRole("button", { name: "Create passkey" }).click();
  await expect(page.getByRole("link", { name: "Account", exact: true })).toBeVisible();
}

async function signOut(page: Page) {
  await page.getByRole("link", { name: "Account", exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
}

async function addAndRate(page: Page, game: string, rating: string, notes: string) {
  const search = page.getByRole("searchbox", { name: "Add or find a game" });
  await search.fill(game);
  await page.getByRole("button", { name: `Add ${game}`, exact: true }).click();
  await page.getByRole("link", { name: "Shelf", exact: true }).click();
  const cover = page.getByRole("button", { name: `Rate ${game}`, exact: true });
  await cover.click();
  const ratingPanel = page.getByRole("dialog", { name: `Rate ${game}` });
  await ratingPanel.getByRole("button", { name: "Played", exact: true }).click();
  await page.keyboard.press(rating);
  await ratingPanel.getByRole("textbox", { name: "Notes" }).fill(notes);
  await ratingPanel.getByRole("button", { name: "Save" }).click();
  await expect(cover).toHaveAttribute("aria-description", `Rated ${rating} out of 10`);
}

test("passkey accounts can fill a shelf, switch on the same browser, export and delete", async ({ page, context }) => {
  const store = getDb(":memory:");
  migrateAccounts(store, null);
  const games = ["Clock Orchard", "Crystal Acres", "Cobalt Deck", "Cloud Steps", "Bramble House"];
  games.forEach((name, index) => upsertGame(store, {
    ...emptyMetadata,
    igdbId: index + 100, name, slug: name.toLowerCase().replaceAll(" ", "-"),
    coverUrl: null, summary: null, storyline: null, releaseDate: 1_000_000_000, rating: 90, ratingCount: 400,
    genres: ["Puzzle", "Platform"], themes: [], platforms: ["PC (Microsoft Windows)"], gameModes: [], similarGames: [100, 101, 102, 103, 104],
  }));
  const server = await serveAccounts(store, {
    webRoot: process.env.BACKLOGGED_E2E_WEB_ROOT,
    source: { searchGames: async query => searchGames(store, query), getGameById: async () => null, getGamesByIds: async () => [] },
    fetchDiscovery: async () => [],
  });
  const external: string[] = [];
  await context.route(url => url.origin !== server.url, route => {
    external.push(route.request().url());
    return route.abort();
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const authenticator = () => cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    },
  });
  try {
    await page.goto(server.url);
    const first = await authenticator();
    await register(page, "moss-save");
    await addAndRate(page, games[0], "9", "First account private note");
    await addAndRate(page, games[1], "9", "First account second note");
    await page.getByRole("link", { name: "Discover", exact: true }).click();
    await expect(page.getByRole("article").first()).toBeVisible();
    await expect(page.getByRole("link", { name: /your rating 9 out of 10/ }).first()).toBeVisible();
    await page.getByRole("link", { name: "Compare", exact: true }).click();
    await expect(page.getByRole("button", { name: /was better$/ })).toHaveCount(2);
    const vote = page.waitForResponse(response => response.url().endsWith("/comparison.vote"));
    await page.getByRole("button", { name: /was better$/ }).first().click();
    expect((await vote).ok()).toBe(true);

    const tab = await context.newPage();
    await tab.goto(server.url + "/shelf");
    await expect(tab.getByRole("button", { name: `Rate ${games[0]}`, exact: true })).toBeVisible();
    await signOut(page);
    await expect(tab.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
    await expect(tab.getByText("First account private note")).toHaveCount(0);
    await page.bringToFront();

    const credentials = await cdp.send("WebAuthn.getCredentials", first);
    await cdp.send("WebAuthn.removeVirtualAuthenticator", first);
    const second = await authenticator();
    await register(page, "fern-save");
    await signOut(page);
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page.getByRole("link", { name: "Account", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Shelf", exact: true }).click();
    await expect(page.getByRole("heading", { name: /Shelf/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Rate / })).toHaveCount(0);
    await page.getByRole("link", { name: "Compare", exact: true }).click();
    await expect(page.getByRole("button", { name: /was better$/ })).toHaveCount(0);
    await expect(page.getByText(/rate.*games/i).last()).toBeVisible();

    await addAndRate(page, games[0], "7", "Second account only");
    await page.getByRole("link", { name: "Account", exact: true }).click();
    await expect(page.getByText("fern-save", { exact: true })).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export my data" }).click();
    const stream = await (await download).createReadStream();
    assertStream(stream);
    let json = "";
    for await (const chunk of stream) json += String(chunk);
    const snapshot = z.object({
      account: z.object({ name: z.string() }),
      library: z.array(z.object({ notes: z.string(), user_rating: z.number() })),
      comparisons: z.array(z.unknown()),
    }).parse(JSON.parse(json));
    expect(snapshot).toEqual({ account: { name: "fern-save" }, library: [{ notes: "Second account only", user_rating: 7 }], comparisons: [] });
    await page.getByRole("button", { name: "Create agent key" }).click();
    const key = await page.getByLabel("Copy this key now. It’s shown once.").inputValue();
    expect(key).toMatch(/^bl_/);
    await page.getByRole("button", { name: "Delete my account" }).click();
    await page.getByRole("button", { name: "Permanently delete my account" }).click();
    await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
    expect(store.prepare("SELECT 1 FROM accounts WHERE name = 'fern-save'").get()).toBeUndefined();
    const revoked = await page.request.post(server.url + "/api/actions/library.list", {
      data: {}, headers: { authorization: `Bearer ${key}` },
    });
    expect(revoked.status()).toBe(401);

    expect(credentials.credentials).toHaveLength(1);
    await cdp.send("WebAuthn.removeVirtualAuthenticator", second);
    const recovered = await authenticator();
    await cdp.send("WebAuthn.addCredential", { ...recovered, credential: credentials.credentials[0] });
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page.getByRole("link", { name: "Shelf", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Shelf", exact: true }).click();
    await expect(page.getByRole("button", { name: `Rate ${games[0]}`, exact: true })).toHaveAttribute("aria-description", "Rated 9 out of 10");
    await expect(page.getByRole("button", { name: `Rate ${games[1]}`, exact: true })).toBeVisible();
    expect(store.prepare("SELECT count(*) AS n FROM library").get()?.n).toBe(2);
    expect(external).toEqual([]);
  } finally {
    await cdp.detach();
    await server.close();
    store.close();
  }
});

function assertStream<T>(stream: T | null): asserts stream is T {
  if (!stream) throw new Error("Missing export download.");
}
