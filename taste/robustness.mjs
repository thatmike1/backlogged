import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { assignFolds, metrics } from './eval.mjs';
import { fitTaste, qualityPrior, rankGames } from './index.mjs';
import { LOVED_RATING, LOW_RATING } from '../src/scale.mjs';

const PROTOCOL = 'backlogged-franchise-v1';
const FOLDS = 5;
const K = 10;
const HALF_PRIOR_WEIGHT = 0.15;
const SEED = fileURLToPath(new URL('../backlogged.db', import.meta.url));
const CACHE = fileURLToPath(new URL('../data/backlogged.db', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const gameId = row => row.game.igdbId;
const byId = (a, b) => gameId(a) - gameId(b);

const baseColumns = `g.igdb_id AS igdbId, g.name, g.release_date AS releaseDate, g.rating,
  g.rating_count AS ratingCount, g.genres, g.themes, g.game_modes AS gameModes, g.summary, g.storyline`;
const metadataLists = ['franchises', 'developers', 'keywords', 'playerPerspectives'];
const metadataScalars = [
  'parentGameId', 'versionParentId', 'criticRating', 'criticRatingCount', 'communityRating', 'communityRatingCount',
];

function readRows(path, sql) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

function parseGameLists(game) {
  for (const key of ['genres', 'themes', 'gameModes', ...metadataLists]) {
    const list = JSON.parse(game[key] ?? '[]');
    game[key] = Array.isArray(list) ? list : [];
  }
  return game;
}

function readLibrary() {
  const seedRows = readRows(SEED, `
    SELECT ${baseColumns}, l.status, l.user_rating AS userRating
      FROM library AS l JOIN games AS g ON l.game_id = g.id
     ORDER BY g.igdb_id`);
  const metadataColumns = [...metadataLists, ...metadataScalars]
    .map(key => `json_extract(m.payload, '$.${key}') AS ${key}`).join(', ');
  const cacheById = new Map(readRows(CACHE, `
    SELECT ${baseColumns}, ${metadataColumns}, m.game_id IS NOT NULL AS hasMetadata
      FROM games AS g LEFT JOIN game_metadata AS m ON m.game_id = g.id
     ORDER BY g.igdb_id`).map(({ hasMetadata, ...game }) => [game.igdbId, { game, hasMetadata }]));
  let cacheRows = 0;
  let metadataRows = 0;
  const library = seedRows.map(({ status, userRating, ...seedGame }) => {
    const cached = cacheById.get(seedGame.igdbId);
    cacheRows += Number(Boolean(cached));
    metadataRows += cached?.hasMetadata ?? 0;
    return { status, userRating, game: parseGameLists(cached?.game ?? seedGame) };
  });
  return { library, cacheRows, metadataRows };
}

function names(values = []) {
  return new Set(values.map(value => typeof value === 'string' ? value : value?.name)
    .filter(name => typeof name === 'string' && name.trim())
    .map(name => name.trim().normalize('NFKC').toLowerCase()));
}

function parentIds(game) {
  return [game.parentGameId, game.versionParentId].filter(id => Number.isSafeInteger(id) && id > 0);
}

export function franchiseGroups(library) {
  const rows = [...library].sort(byId);
  const links = new Map();

  function root(key) {
    if (!links.has(key)) links.set(key, key);
    while (links.get(key) !== key) {
      links.set(key, links.get(links.get(key)));
      key = links.get(key);
    }
    return key;
  }

  for (const { game } of rows) {
    const key = `game:${game.igdbId}`;
    const related = [
      ...[...names(game.franchises)].map(name => `franchise:${name}`),
      ...parentIds(game).map(id => `game:${id}`),
    ];
    for (const link of related) links.set(root(link), root(key));
  }

  const groups = new Map();
  for (const row of rows) {
    const key = root(`game:${gameId(row)}`);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()];
}

// match the primary judge's label strata and endpoints
function stratum({ status, userRating }) {
  if (status === 'skipped') return 'skipped';
  if (status === 'played' && userRating >= LOVED_RATING) return 'favorite';
  if (status === 'played' && Number.isFinite(userRating) && userRating <= LOW_RATING) return 'low-played';
  if (status === 'dropped' && Number.isFinite(userRating) && userRating <= LOW_RATING) return 'low-dropped';
  return status;
}

function stratumCounts(rows) {
  const counts = new Map();
  for (const row of rows) {
    const key = stratum(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function assignFranchiseFolds(library) {
  const totals = stratumCounts(library);
  const groups = franchiseGroups(library).map(rows => ({
    rows,
    counts: stratumCounts(rows),
    key: sha256(`${PROTOCOL}:${rows.map(gameId).join(',')}`),
  }));
  groups.sort((a, b) => b.rows.length - a.rows.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const folds = Array.from({ length: FOLDS }, () => ({ rows: [], counts: new Map() }));

  for (const group of groups) {
    const cost = fold => {
      // compare the change in normalized squared imbalance after adding the group
      const delta = (current, added, target) => added * (2 * (current - target) + added) / target ** 2;
      let loss = delta(fold.rows.length, group.rows.length, library.length / FOLDS);
      for (const [key, count] of group.counts) {
        loss += delta(fold.counts.get(key) ?? 0, count, totals.get(key) / FOLDS);
      }
      return loss;
    };
    const fold = folds.reduce((best, candidate) => cost(candidate) < cost(best) ? candidate : best);
    fold.rows.push(...group.rows);
    for (const [key, count] of group.counts) fold.counts.set(key, (fold.counts.get(key) ?? 0) + count);
  }
  return folds.map(fold => fold.rows.sort(byId));
}

const MAIN_TASK = `${LOVED_RATING}+ vs skipped or <=${LOW_RATING}`;
const TASKS = {
  [MAIN_TASK]: new Set(['skipped', 'low-played', 'low-dropped']),
  [`${LOVED_RATING}+ vs skipped`]: new Set(['skipped']),
  [`${LOVED_RATING}+ vs played <=${LOW_RATING}`]: new Set(['low-played']),
};

function fitGenreBaseline(train) {
  const totals = new Map();
  for (const row of train) {
    const group = stratum(row);
    const value = group === 'favorite' ? 1 : TASKS[MAIN_TASK].has(group) ? -1 : 0;
    if (!value) continue;
    for (const genre of names(row.game.genres)) {
      const bucket = totals.get(genre) ?? { sum: 0, count: 0 };
      bucket.sum += value;
      bucket.count += 1;
      totals.set(genre, bucket);
    }
  }

  return game => {
    const genres = names(game.genres);
    let sum = 0;
    for (const genre of genres) {
      const bucket = totals.get(genre);
      if (bucket) sum += bucket.sum / (bucket.count + 5);
    }
    return sum / (genres.size || 1);
  };
}

function countLinkedRows(folds, groups) {
  const foldById = new Map(folds.flatMap((rows, index) => rows.map(row => [gameId(row), index])));
  const splitGroups = groups.filter(rows => new Set(rows.map(row => foldById.get(gameId(row)))).size > 1);
  return { groups: splitGroups.length, rows: splitGroups.reduce((sum, group) => sum + group.length, 0) };
}

function summarize(values) {
  const usable = values.filter(value => value !== null);
  if (!usable.length) return { mean: null, min: null, max: null, folds: 0 };
  return {
    mean: usable.reduce((sum, value) => sum + value, 0) / usable.length,
    min: Math.min(...usable),
    max: Math.max(...usable),
    folds: usable.length,
  };
}

function evaluate(folds, groups) {
  const perFold = folds.map((heldOut, index) => {
    const train = folds.filter((_, i) => i !== index).flat();
    const genreBaseline = fitGenreBaseline(train);
    const picks = rankGames(fitTaste(train), heldOut.map(row => row.game), { limit: heldOut.length }).ranked;
    const pickedById = new Map(picks.map(pick => [pick.id, pick]));
    const scored = heldOut.map(row => {
      const pick = pickedById.get(gameId(row));
      const quality = qualityPrior(row.game);
      return {
        group: stratum(row),
        scores: {
          genre: genreBaseline(row.game),
          quality,
          tasteOnly: pick.tasteScore,
          liveBlend: pick.score,
          halfPrior: pick.tasteScore + HALF_PRIOR_WEIGHT * quality,
        },
      };
    });

    const tasks = Object.fromEntries(Object.entries(TASKS).map(([task, negatives]) => {
      const items = scored.filter(row => row.group === 'favorite' || negatives.has(row.group));
      const positives = items.filter(row => row.group === 'favorite').length;
      const models = Object.fromEntries(['genre', 'quality', 'tasteOnly', 'liveBlend', 'halfPrior'].map(model => [
        model,
        metrics(items.map(item => ({ label: Number(item.group === 'favorite'), score: item.scores[model] })), K),
      ]));
      return [task, { positives, negatives: items.length - positives, models }];
    }));
    return { trainRows: train.length, testRows: heldOut.length, tasks };
  });

  const tasks = Object.fromEntries(Object.keys(TASKS).map(task => {
    const models = Object.keys(perFold[0].tasks[task].models);
    return [task, Object.fromEntries(models.map(model => [
      model,
      Object.fromEntries(['auc', 'ndcg'].map(metric => [
        metric, summarize(perFold.map(fold => fold.tasks[task].models[model][metric])),
      ])),
    ]))];
  }));
  return { splitGroups: countLinkedRows(folds, groups), tasks, perFold };
}

function main() {
  const seedSha256 = sha256(readFileSync(SEED));
  const { library, cacheRows, metadataRows } = readLibrary();
  if (sha256(readFileSync(SEED)) !== seedSha256) throw new Error('seed changed while reading');
  const groups = franchiseGroups(library);
  const heldOut = evaluate(assignFranchiseFolds(library), groups);
  if (heldOut.splitGroups.groups > 0) throw new Error('franchise components crossed folds');
  const fixed = evaluate(assignFolds(library), groups);
  process.stdout.write(`${JSON.stringify({
    protocol: PROTOCOL,
    fixedProtocol: 'backlogged-v1',
    seedSha256,
    publicFieldsSha256: sha256(JSON.stringify(library.map(row => row.game))),
    scorerSha256: sha256(readFileSync(new URL('./index.mjs', import.meta.url))),
    libraryRows: library.length,
    cacheRows,
    metadataRows,
    ndcgAt: K,
    halfPriorWeight: HALF_PRIOR_WEIGHT,
    groups: {
      total: groups.length,
      multiGame: groups.filter(group => group.length > 1).length,
      rowsInMultiGame: groups.reduce((sum, group) => sum + (group.length > 1 ? group.length : 0), 0),
      largest: Math.max(0, ...groups.map(group => group.length)),
      rowsWithFranchise: library.filter(row => names(row.game.franchises).size > 0).length,
      rowsWithParent: library.filter(row => parentIds(row.game).length > 0).length,
    },
    heldOut,
    fixed,
  }, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main();
  } catch {
    // keep database rows and parser errors out of shared command output
    process.stderr.write('Taste robustness evaluation failed. Check both databases and the fold invariants.\n');
    process.exitCode = 1;
  }
}
