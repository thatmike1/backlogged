import type { PublicGame } from "./catalog.js";

type Edition = Pick<PublicGame, "igdbId" | "name" | "versionParentId" | "parentGameId" | "gameType">;

// some IGDB editions have no version parent, so compare explicit edition suffixes as well.
const editionSuffix = /(?:\s*[:–—-]\s*|\s+)(?:game of the year(?: edition)?|goty(?: edition)?|(?:deluxe|special|definitive|complete|enhanced|ultimate|collector'?s?|gold|premium|anniversary|standard|java|bedrock) edition|remastered|remaster)$/i;
const extraContent = /^(dlc|add.?on|bundle|season|mod|update|pack)\b/i;

function baseTitle(name: string) {
  return name.normalize("NFKC").replace(/[‘’]/g, "'").trim().replace(editionSuffix, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function knownGames(games: readonly Edition[], extraIds: readonly number[]) {
  const ids = new Set(extraIds);
  const titles = new Set<string>();
  for (const game of games) {
    ids.add(game.igdbId);
    if (game.versionParentId !== null) ids.add(game.versionParentId);
    titles.add(baseTitle(game.name));
  }
  return (candidate: Edition) => ids.has(candidate.igdbId)
    || (candidate.versionParentId !== null && ids.has(candidate.versionParentId))
    || (candidate.parentGameId !== null && ids.has(candidate.parentGameId) && extraContent.test(candidate.gameType ?? ""))
    || titles.has(baseTitle(candidate.name));
}

export function uniqueEditions<Game extends Edition>(games: readonly Game[]): Game[] {
  const ids = new Set<number>();
  const titles = new Set<string>();
  const editions = [...games].sort((a, b) => {
    const alternative = (game: Edition) => Number(game.versionParentId !== null || editionSuffix.test(game.name));
    return alternative(a) - alternative(b);
  });
  return editions.filter(game => {
    const id = game.versionParentId ?? game.igdbId;
    const title = baseTitle(game.name);
    if (ids.has(id) || titles.has(title) || extraContent.test(game.gameType ?? "")) return false;
    ids.add(id);
    titles.add(title);
    return true;
  });
}
