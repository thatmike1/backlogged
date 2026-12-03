type NamedValue = string | { name: string };
type GameIdentity = { igdbId: number; id?: number } | { id: number; igdbId?: number };

export type TasteGame = GameIdentity & {
  name: string;
  genres?: readonly NamedValue[] | null;
  themes?: readonly NamedValue[] | null;
  keywords?: readonly NamedValue[] | null;
  playerPerspectives?: readonly NamedValue[] | null;
  gameModes?: readonly NamedValue[] | null;
  companies?: readonly NamedValue[] | null;
  developers?: readonly NamedValue[] | null;
  franchises?: readonly NamedValue[] | null;
  releaseDate?: number | null;
  year?: number | null;
  summary?: string | null;
  storyline?: string | null;
  rating?: number | null;
  ratingCount?: number | null;
  criticRating?: number | null;
  criticRatingCount?: number | null;
  communityRating?: number | null;
  communityRatingCount?: number | null;
};

export type TasteStatus = 'played' | 'playing' | 'dropped' | 'skipped' | 'backlog' | 'wishlist' | 'wanted';

export interface TasteEntry {
  game: TasteGame;
  status: TasteStatus;
  userRating?: number | null;
  /** how far he got; "drifted" makes a dropped game count by its rating alone */
  progress?: string | null;
}

export interface TasteReason {
  text: string;
  kind: 'genres' | 'themes' | 'keywords' | 'playerPerspectives' | 'gameModes' | 'companies' | 'franchises';
  feature: string;
  source: { id: number; name: string; rating: number };
}

export interface TastePick<Game extends TasteGame> {
  id: number;
  game: Game;
  score: number;
  tasteScore: number;
  qualityScore: number;
  confidence: 'low' | 'moderate';
  evidence: { matchingGames: number; support: number; agreement: number };
  reasons: TasteReason[];
  cautions?: TasteReason[];
}

declare const fitted: unique symbol;
export interface TasteModel {
  readonly [fitted]: true;
}

export function fitTaste(library: readonly TasteEntry[]): TasteModel;
export function qualityPrior(game: TasteGame): number;
export function rankGames<Game extends TasteGame>(
  model: TasteModel,
  candidates: readonly Game[],
  options?: { limit?: number; excludeIds?: Iterable<number>; maxPerFranchise?: number; freshFranchisesFirst?: number; includeCautions?: boolean },
): { ranked: TastePick<Game>[]; wildcard: TastePick<Game> | null };
