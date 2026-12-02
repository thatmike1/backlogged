import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { assignFolds, metrics } from './eval.mjs';
import { LOVED_RATING, LOW_RATING } from '../src/scale.mjs';
import { fitTaste, qualityPrior, rankGames } from './index.mjs';
import { assignFranchiseFolds, franchiseGroups } from './robustness.mjs';

const NAMED_FIELDS = ['genres', 'themes', 'gameModes', 'keywords', 'playerPerspectives', 'developers', 'franchises'];
const TEXT_CAP = 512;
const TEXT_SCALE = Math.sqrt(0.55);
const RIDGE = 0.25;
const STEP_SIZE = 0.25;
const STEPS = 120;
const QUALITY_WEIGHT = 0.30;
const TASKS = {
  primary: new Set(['skipped', 'low-played', 'low-dropped']),
  skipOnly: new Set(['skipped']),
  playedOnly: new Set(['low-played']),
};
const stopWords = new Set((
  'about after also been before being both can could each first from game games have into like more most much ' +
  'must only other over play player players same some such than that their them then there these they this those ' +
  'through under very what when where which while will with world would your'
).split(' '));
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const idOf = row => row.game.igdbId;
const sha256 = value => createHash('sha256').update(value).digest('hex');

function labelGroup({ status, userRating }) {
  if (status === 'skipped') return 'skipped';
  if (status === 'played' && userRating >= LOVED_RATING) return 'favorite';
  if (Number.isFinite(userRating) && userRating <= LOW_RATING) {
    if (status === 'played') return 'low-played';
    if (status === 'dropped') return 'low-dropped';
  }
  return null;
}

function publicTokens(game) {
  const named = new Set();
  for (const field of NAMED_FIELDS) {
    const values = field === 'developers'
      ? [game.developers, game.companies].filter(Array.isArray).flat()
      : game[field];
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      const name = typeof value === 'string' ? value : value?.name;
      if (typeof name === 'string' && name.trim()) {
        named.add(`${field}:${name.trim().normalize('NFKC').toLowerCase()}`);
      }
    }
  }

  const words = new Set();
  for (const value of [game.summary, game.storyline]) {
    if (typeof value !== 'string') continue;
    const text = value.slice(0, 8000).normalize('NFKC').toLowerCase();
    for (const [word] of text.matchAll(/\p{L}{4,}/gu)) {
      if (!stopWords.has(word)) words.add(`text:${word}`);
    }
  }
  return { named, words };
}

function vocabularyOf(examples) {
  const frequency = new Map();
  for (const { tokens } of examples) {
    for (const token of [...tokens.named, ...tokens.words]) {
      frequency.set(token, (frequency.get(token) ?? 0) + 1);
    }
  }
  const eligible = [...frequency.keys()].filter(token => frequency.get(token) >= 2);
  const named = eligible.filter(token => !token.startsWith('text:')).sort(compareText);
  const words = eligible.filter(token => token.startsWith('text:'))
    .sort((a, b) => frequency.get(b) - frequency.get(a) || compareText(a, b))
    .slice(0, TEXT_CAP);
  return new Map([...named, ...words].map((token, index) => {
    const mass = token.startsWith('text:')
      ? Math.log((examples.length + 1) / (frequency.get(token) + 1)) + 1
      : 1;
    return [token, { index, mass }];
  }));
}

function featureBlock(tokens, vocabulary, scale) {
  const entries = [...tokens].map(token => vocabulary.get(token)).filter(Boolean)
    .sort((a, b) => a.index - b.index);
  const length = Math.sqrt(entries.reduce((sum, { mass }) => sum + mass ** 2, 0));
  return entries.map(({ index, mass }) => [index, scale * mass / length]);
}

function encode(tokens, vocabulary) {
  return [
    ...featureBlock(tokens.named, vocabulary, 1),
    ...featureBlock(tokens.words, vocabulary, TEXT_SCALE),
  ];
}

const dot = (features, weights) => features.reduce((sum, [index, value]) => sum + weights[index] * value, 0);

export function fitLinearProbe(train) {
  const examples = [...train].sort((a, b) => idOf(a) - idOf(b)).flatMap(row => {
    const group = labelGroup(row);
    if (group === 'favorite') return [{ target: 1, tokens: publicTokens(row.game) }];
    if (TASKS.primary.has(group)) return [{ target: -1, tokens: publicTokens(row.game) }];
    return [];
  });
  const vocabulary = vocabularyOf(examples);
  const rows = examples.map(({ target, tokens }) => ({ target, features: encode(tokens, vocabulary) }));
  const weights = new Float64Array(vocabulary.size);
  let intercept = 0;
  for (let step = 0; step < STEPS && rows.length; step++) {
    const gradient = new Float64Array(weights.length);
    let interceptGradient = 0;
    for (const { target, features } of rows) {
      const residual = (intercept + dot(features, weights) - target) / rows.length;
      interceptGradient += residual;
      for (const [index, value] of features) gradient[index] += residual * value;
    }
    intercept -= STEP_SIZE * interceptGradient;
    for (let index = 0; index < weights.length; index++) {
      weights[index] -= STEP_SIZE * (gradient[index] + RIDGE * weights[index]);
    }
  }
  return {
    vocabulary: [...vocabulary.keys()],
    score: game => intercept + dot(encode(publicTokens(game), vocabulary), weights),
  };
}

// match the public snapshot and seed labels used by robustness.mjs
const baseColumns = `g.igdb_id AS igdbId, g.name, g.release_date AS releaseDate, g.rating,
  g.rating_count AS ratingCount, g.genres, g.themes, g.game_modes AS gameModes, g.summary, g.storyline`;
const metadataLists = ['franchises', 'developers', 'keywords', 'playerPerspectives'];
const metadataScalars = [
  'parentGameId', 'versionParentId', 'criticRating', 'criticRatingCount', 'communityRating', 'communityRatingCount',
];

export function loadLibrary(seed, cache) {
  const seedRows = seed.prepare(`
    SELECT ${baseColumns}, l.status, l.user_rating AS userRating
      FROM library AS l JOIN games AS g ON l.game_id = g.id
     ORDER BY g.igdb_id`).all();
  const metadataColumns = [...metadataLists, ...metadataScalars]
    .map(key => `json_extract(m.payload, '$.${key}') AS ${key}`).join(', ');
  const cacheById = new Map();
  if (seedRows.length) {
    const placeholders = seedRows.map(() => '?').join(', ');
    const cachedRows = cache.prepare(`
      SELECT ${baseColumns}, ${metadataColumns}, m.game_id IS NOT NULL AS hasMetadata
        FROM games AS g LEFT JOIN game_metadata AS m ON m.game_id = g.id
       WHERE g.igdb_id IN (${placeholders})`).all(...seedRows.map(game => game.igdbId));
    for (const { hasMetadata, ...game } of cachedRows) cacheById.set(game.igdbId, { game, hasMetadata });
  }
  let metadataRows = 0;
  const library = seedRows.map(({ status, userRating, ...seedGame }) => {
    const cached = cacheById.get(seedGame.igdbId);
    metadataRows += cached?.hasMetadata ?? 0;
    const game = cached?.game ?? seedGame;
    for (const key of ['genres', 'themes', 'gameModes', ...metadataLists]) {
      const list = JSON.parse(game[key] ?? '[]');
      game[key] = Array.isArray(list) ? list : [];
    }
    return { status, userRating, game };
  });
  return { library, cacheRows: cacheById.size, metadataRows };
}

function evaluate(folds) {
  const perFold = folds.map((heldOut, index) => {
    const train = folds.filter((_, i) => i !== index).flat();
    const games = heldOut.map(row => row.game);
    const production = rankGames(fitTaste(train), games, { limit: games.length }).ranked;
    const productionScores = new Map(production.map(pick => [pick.id, pick.score]));
    const linear = fitLinearProbe(train);
    const scored = heldOut.map(row => ({
      group: labelGroup(row),
      production: productionScores.get(idOf(row)),
      probe: linear.score(row.game) + QUALITY_WEIGHT * qualityPrior(row.game),
    }));
    return Object.fromEntries(Object.entries(TASKS).map(([task, negatives]) => {
      const items = scored.filter(row => row.group === 'favorite' || negatives.has(row.group));
      const positives = items.filter(row => row.group === 'favorite').length;
      const scores = Object.fromEntries(['production', 'probe'].map(model => [
        model, metrics(items.map(item => ({ label: Number(item.group === 'favorite'), score: item[model] }))),
      ]));
      return [task, { positives, negatives: items.length - positives, ...scores }];
    }));
  });

  const mean = values => {
    const observed = values.filter(value => value !== null);
    return observed.length ? observed.reduce((sum, value) => sum + value, 0) / observed.length : null;
  };
  return Object.fromEntries(Object.keys(TASKS).map(task => {
    const foldsForTask = perFold.map(fold => fold[task]);
    const means = Object.fromEntries(['production', 'probe'].map(model => [
      model,
      {
        auc: mean(foldsForTask.map(fold => fold[model].auc)),
        ndcg: mean(foldsForTask.map(fold => fold[model].ndcg)),
      },
    ]));
    return [task, { ...means, perFold: foldsForTask }];
  }));
}

function splitGroupCount(folds, groups) {
  const foldById = new Map(folds.flatMap((rows, index) => rows.map(row => [idOf(row), index])));
  return groups.filter(rows => new Set(rows.map(row => foldById.get(idOf(row)))).size > 1).length;
}

function main() {
  const seed = new DatabaseSync(fileURLToPath(new URL('../backlogged.db', import.meta.url)), { readOnly: true });
  const cache = new DatabaseSync(fileURLToPath(new URL('../data/backlogged.db', import.meta.url)), { readOnly: true });
  try {
    const { library, cacheRows, metadataRows } = loadLibrary(seed, cache);
    const groups = franchiseGroups(library);
    const grouped = assignFranchiseFolds(library);
    const fixed = assignFolds(library);
    if (splitGroupCount(grouped, groups)) throw new Error('franchise components crossed folds');
    process.stdout.write(`${JSON.stringify({
      publicFieldsSha256: sha256(JSON.stringify(library.map(row => row.game))),
      scorerSha256: sha256(readFileSync(new URL('./index.mjs', import.meta.url))),
      libraryRows: library.length,
      cacheRows,
      metadataRows,
      groups: groups.length,
      fixedSplitGroups: splitGroupCount(fixed, groups),
      groupedSplitGroups: 0,
      fixed: evaluate(fixed),
      grouped: evaluate(grouped),
    }, null, 2)}\n`);
  } finally {
    cache.close();
    seed.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main();
  } catch {
    // keep database rows and parser errors out of shared command output
    process.stderr.write('Linear taste evaluation failed. Check both databases and the fold invariants.\n');
    process.exitCode = 1;
  }
}
