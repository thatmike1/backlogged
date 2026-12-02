import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { fitTaste, qualityPrior, rankGames } from './index.mjs';
import { LOVED_RATING, LOW_RATING } from '../src/scale.mjs';

const PROTOCOL = 'backlogged-v1';
const FOLDS = 5;
const K = 10;
const SEED = fileURLToPath(new URL('../backlogged.db', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const BACKFILL_NAMES = ['genres', 'themes', 'gameModes', 'keywords', 'playerPerspectives', 'companies', 'developers', 'franchises'];
const BACKFILL_NUMBERS = ['releaseDate', 'year', 'rating', 'ratingCount', 'criticRating', 'criticRatingCount', 'communityRating', 'communityRatingCount'];

function loadBackfill(path) {
  if (!path) return { byId: {}, sha256: null };
  const raw = readFileSync(path);
  const byId = JSON.parse(raw);
  if (!isRecord(byId)) throw new Error('backfill must be an object keyed by IGDB ID');
  return { byId, sha256: sha256(raw) };
}

function addPublicMetadata(game, raw) {
  if (!isRecord(raw)) return false;
  let added = false;
  for (const key of BACKFILL_NAMES) {
    if (!Array.isArray(raw[key])) continue;
    const names = raw[key].map(entry => typeof entry === 'string' ? entry : entry?.name);
    const valid = names.filter(name => typeof name === 'string' && name.trim());
    const previous = game[key] ?? [];
    const combined = [...new Set([...previous, ...valid])];
    if (combined.length <= previous.length) continue;
    game[key] = combined;
    added = true;
  }
  for (const key of BACKFILL_NUMBERS) {
    if (game[key] != null || !Number.isFinite(raw[key])) continue;
    game[key] = raw[key];
    added = true;
  }
  for (const key of ['summary', 'storyline']) {
    if (game[key] || typeof raw[key] !== 'string' || !raw[key].trim()) continue;
    game[key] = raw[key];
    added = true;
  }
  return added;
}

function readSeed(path, backfill) {
  const db = new DatabaseSync(path, { readOnly: true });
  let enrichedRows = 0;
  try {
    const rows = db.prepare(`
      SELECT g.igdb_id AS igdbId, g.name, g.release_date AS releaseDate, g.rating,
             g.rating_count AS ratingCount, g.genres, g.themes, g.game_modes AS gameModes,
             g.summary, g.storyline, l.status, l.user_rating AS userRating
        FROM library AS l
        JOIN games AS g ON l.game_id = g.id
       ORDER BY g.igdb_id`).all();
    const library = rows.map(({ status, userRating, ...game }) => {
      for (const key of ['genres', 'themes', 'gameModes']) {
        const names = JSON.parse(game[key] ?? '[]');
        game[key] = Array.isArray(names) ? names : [];
      }
      if (addPublicMetadata(game, backfill[game.igdbId])) enrichedRows += 1;
      return { status, userRating, game };
    });
    return { library, enrichedRows };
  } finally {
    db.close();
  }
}

function stratum({ status, userRating }) {
  if (status === 'skipped') return 'skipped';
  if (status === 'played' && userRating >= LOVED_RATING) return 'favorite';
  if (status === 'played' && Number.isFinite(userRating) && userRating <= LOW_RATING) return 'low-played';
  if (status === 'dropped' && Number.isFinite(userRating) && userRating <= LOW_RATING) return 'low-dropped';
  return status;
}

export function assignFolds(library) {
  const strata = new Map();
  for (const row of library) {
    const group = stratum(row);
    if (!strata.has(group)) strata.set(group, []);
    strata.get(group).push({ row, key: sha256(`${PROTOCOL}:${row.game.igdbId}`) });
  }

  const folds = Array.from({ length: FOLDS }, () => []);
  for (const rows of strata.values()) {
    rows.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : a.row.game.igdbId - b.row.game.igdbId);
    rows.forEach(({ row }, index) => folds[index % FOLDS].push(row));
  }
  return folds.map(fold => fold.sort((a, b) => a.game.igdbId - b.game.igdbId));
}

const MAIN_TASK = `${LOVED_RATING}+ vs skipped or <=${LOW_RATING}`;
const TASKS = {
  [MAIN_TASK]: new Set(['skipped', 'low-played', 'low-dropped']),
  [`${LOVED_RATING}+ vs skipped`]: new Set(['skipped']),
  [`${LOVED_RATING}+ vs played <=${LOW_RATING}`]: new Set(['low-played']),
};

function genresOf(game) {
  return new Set((game.genres ?? []).map(genre => typeof genre === 'string' ? genre : genre?.name)
    .filter(name => typeof name === 'string' && name.trim())
    .map(name => name.trim().normalize('NFKC').toLowerCase()));
}

function fitGenreBaseline(train) {
  const totals = new Map();
  for (const row of train) {
    const group = stratum(row);
    const value = group === 'favorite' ? 1 : TASKS[MAIN_TASK].has(group) ? -1 : 0;
    if (!value) continue;
    for (const genre of genresOf(row.game)) {
      const entry = totals.get(genre) ?? { sum: 0, count: 0 };
      entry.sum += value;
      entry.count += 1;
      totals.set(genre, entry);
    }
  }

  return game => {
    const genres = genresOf(game);
    let sum = 0;
    for (const genre of genres) {
      const entry = totals.get(genre);
      if (entry) sum += entry.sum / (entry.count + 5);
    }
    return sum / (genres.size || 1);
  };
}

export function metrics(items, k = K) {
  const positives = items.filter(item => item.label === 1);
  const negatives = items.filter(item => item.label === 0);
  let wins = 0;
  for (const positive of positives) {
    for (const negative of negatives) {
      wins += positive.score > negative.score ? 1 : positive.score === negative.score ? 0.5 : 0;
    }
  }

  const discount = index => 1 / Math.log2(index + 2);
  const ranked = [...items].sort((a, b) => b.score - a.score);
  let dcg = 0;
  for (let start = 0; start < Math.min(ranked.length, k);) {
    let end = start + 1;
    let hits = ranked[start].label;
    while (end < ranked.length && ranked[end].score === ranked[start].score) {
      hits += ranked[end].label;
      end += 1;
    }
    // average over tie permutations, including ties that cross the cutoff
    const gain = hits / (end - start);
    for (let index = start; index < Math.min(end, k); index++) dcg += gain * discount(index);
    start = end;
  }

  let ideal = 0;
  for (let index = 0; index < Math.min(positives.length, k); index++) ideal += discount(index);
  return {
    auc: positives.length && negatives.length ? wins / (positives.length * negatives.length) : null,
    ndcg: ideal ? dcg / ideal : null,
  };
}

export function evaluate(library) {
  const folds = assignFolds(library);
  const results = folds.map((heldOut, i) => {
    const train = folds.filter((_, j) => i !== j).flat();
    const games = heldOut.map(row => row.game);
    const { ranked } = rankGames(fitTaste(train), games, { limit: games.length });
    const taste = new Map(ranked.map(pick => [pick.id, pick]));
    const genreBaseline = fitGenreBaseline(train);
    const scored = heldOut.map(row => ({
      group: stratum(row),
      scores: {
        tied: 0,
        quality: qualityPrior(row.game),
        genre: genreBaseline(row.game),
        tasteOnly: taste.get(row.game.igdbId).tasteScore,
        model: taste.get(row.game.igdbId).score,
      },
    }));
    return Object.fromEntries(Object.entries(TASKS).map(([task, negatives]) => {
      const items = scored.filter(row => row.group === 'favorite' || negatives.has(row.group));
      const positives = items.filter(row => row.group === 'favorite').length;
      const models = Object.fromEntries(['tied', 'quality', 'genre', 'tasteOnly', 'model'].map(name => [
        name, metrics(items.map(item => ({ label: Number(item.group === 'favorite'), score: item.scores[name] }))),
      ]));
      return [task, { positives, negatives: items.length - positives, models }];
    }));
  });

  return Object.fromEntries(Object.keys(TASKS).map(task => {
    const perFold = results.map(result => result[task]);
    const models = Object.fromEntries(Object.keys(perFold[0].models).map(model => [
      model,
      Object.fromEntries(['auc', 'ndcg'].map(metric => {
        const values = perFold.map(fold => fold.models[model][metric]).filter(value => value !== null);
        const mean = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
        return [metric, mean];
      })),
    ]));
    return [task, { models, perFold }];
  }));
}

function main() {
  const { values } = parseArgs({ options: { backfill: { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) {
    process.stdout.write('Usage: node taste/eval.mjs [--backfill metadata.json]\n');
    return;
  }
  const backfill = loadBackfill(values.backfill);
  const { library, enrichedRows } = readSeed(SEED, backfill.byId);
  process.stdout.write(`${JSON.stringify({
    protocol: PROTOCOL,
    seedSha256: sha256(readFileSync(SEED)),
    backfillSha256: backfill.sha256,
    enrichedRows,
    libraryRows: library.length,
    ndcgAt: K,
    folds: FOLDS,
    tasks: evaluate(library),
  }, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main();
  } catch {
    // do not echo raw parser exceptions or database rows
    process.stderr.write('Taste evaluation failed. Check CLI options, the seed database, and optional backfill JSON format.\n');
    process.exitCode = 1;
  }
}
