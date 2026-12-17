import { once } from "node:events";
import { test as base, expect } from "@playwright/test";
import { createLegacyServer } from "../legacy-server.js";
import { addToLibrary, getDb, getLibrary, upsertGame } from "../../src/db/index.js";
import { emptyMetadata, type GameData } from "../../src/types/index.js";

function game(igdbId: number, name: string, fields: Partial<GameData> = {}): GameData {
  return {
    igdbId,
    name,
    slug: `test-game-${igdbId}`,
    summary: null,
    storyline: null,
    coverUrl: null,
    releaseDate: Date.UTC(2001, 0, 1) / 1000,
    rating: 90,
    ratingCount: 400,
    genres: ["Platform"],
    themes: ["Time travel"],
    platforms: ["PC (Microsoft Windows)"],
    gameModes: [],
    similarGames: [],
    ...fields,
  };
}

const clockStudio = { ...emptyMetadata, developers: ["Test Clock Studio"] };
const prismStudio = { ...emptyMetadata, developers: ["Test Prism Studio"] };
export const games = {
  favorite: game(101, "Clock Orchard", { metadata: clockStudio, similarGames: [201] }),
  clockPick: game(201, "Clock Orchard Again", { metadata: clockStudio, similarGames: [101] }),
  prism: game(202, "Prism Signal", {
    genres: ["Shooter"], themes: ["Science fiction"], metadata: prismStudio, similarGames: [203],
  }),
  prismSequel: game(203, "Prism Signal Again", {
    genres: ["Shooter"], themes: ["Science fiction"], metadata: prismStudio, similarGames: [202],
  }),
  indirect: game(204, "Clock Studio Echo", { metadata: clockStudio }),
  searchOnly: game(301, "Moss Archive"),
  cliOnly: game(302, "Glass Terminal"),
};
export const recallGames = ["Amber", "Beryl", "Cobalt", "Dahlia"].map((name, index) =>
  game(401 + index, `${name} Grid`, {
    genres: ["Puzzle"],
    themes: [],
    releaseDate: Date.UTC(2004, 0, 1) / 1000,
  }),
);

const catalog = [games.clockPick, games.prism, games.prismSequel, games.indirect, ...recallGames];
const knownGames = [games.favorite, games.searchOnly, games.cliOnly, ...catalog];

function startServer() {
  const webRoot = process.env.BACKLOGGED_E2E_WEB_ROOT;
  if (!webRoot) throw new Error("Playwright needs its isolated application build.");
  const store = getDb(":memory:");
  const favoriteRow = upsertGame(store, games.favorite);
  addToLibrary(store, favoriteRow, "played", { userRating: 9, notes: "Original test note" });
  store.prepare(`
    UPDATE library SET created_at = ?, started_at = ?, completed_at = ?, updated_at = ? WHERE game_id = ?
  `).run("2004-01-02 03:04:05", "2005-02-03 04:05:06", "2006-03-04 05:06:07", "2007-04-05 06:07:08", favoriteRow);

  const getGamesByIds = async (ids: readonly number[]) => knownGames.filter(({ igdbId }) => ids.includes(igdbId));
  let available = true;
  const server = createLegacyServer(store, {
    webRoot,
    source: {
      searchGames: async (query, limit) => knownGames
        .filter(({ name }) => name.toLowerCase().includes(query.toLowerCase())).slice(0, limit),
      getGameById: async (id) => {
        if (!available) throw Error("Synthetic IGDB outage");
        return knownGames.find(({ igdbId }) => igdbId === id) ?? null;
      },
      getGamesByIds,
    },
    fetchDiscovery: async (query) => {
      const ids = query.match(/^where id = \(([0-9,]+)\)/)?.[1];
      return ids ? getGamesByIds(ids.split(",").map(Number)) : catalog;
    },
  });
  function addRelatedFixtures(count: number) {
    for (let index = 0; index < count; index += 1) {
      const saved = game(600 + index, `Saved studio game ${index + 1}`, { metadata: clockStudio, rating: 99 });
      addToLibrary(store, upsertGame(store, saved), "played", { userRating: 8 });
    }
  }
  return { store, server, addRelatedFixtures, stopLookups: () => { available = false; } };
}

type Backlogged = {
  url: string;
  stopLookups: () => void;
  addRelatedFixtures: (count: number) => void;
  entry: (igdbId: number) => ReturnType<typeof getLibrary>[number] | undefined;
  /** Compare's vote history, oldest first, by IGDB id */
  comparisons: () => { left: number; right: number; outcome: string }[];
};

export const test = base.extend<{ backlogged: Backlogged }>({
  backlogged: async ({}, use) => {
    const { store, server, stopLookups, addRelatedFixtures } = startServer();
    try {
      // port 0 lets the kernel reserve a fresh port without a check-then-bind race.
      server.listen({ host: "127.0.0.1", port: 0, exclusive: true });
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test server address.");

      await use({
        url: `http://127.0.0.1:${address.port}`,
        stopLookups,
        addRelatedFixtures,
        entry: (igdbId) => getLibrary(store).find(({ game }) => game.igdbId === igdbId),
        comparisons: () => store.prepare(`
          SELECT l.igdb_id AS left, r.igdb_id AS right, c.outcome FROM comparisons c
          JOIN games l ON l.id = c.left_game_id JOIN games r ON r.id = c.right_game_id ORDER BY c.id
        `).all() as { left: number; right: number; outcome: string }[],
      });
    } finally {
      if (server.listening) {
        const closed = once(server, "close");
        server.close();
        server.closeAllConnections();
        await closed;
      }
      store.close();
    }
  },
  baseURL: async ({ backlogged }, use) => {
    await use(backlogged.url);
  },
  context: async ({ context, backlogged }, use) => {
    // keep the browser independent of external fonts and any other remote assets.
    await context.route((url) => url.origin !== backlogged.url, (route) => route.abort());
    await use(context);
  },
});

export { expect };
