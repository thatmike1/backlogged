import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fitLinearProbe, loadLibrary } from './linear-probe.mjs';

const row = (igdbId, status, userRating, fields) => ({ status, userRating, game: { igdbId, ...fields } });

const train = [
  row(1, 'played', 9, { genres: ['Puzzle', 'Single occurrence'], summary: 'Arcade clockwork mystery' }),
  row(2, 'played', 10, { genres: [{ name: ' Ｐｕｚｚｌｅ ' }], storyline: 'Mystery clockwork' }),
  row(3, 'skipped', null, { genres: ['Sports'], summary: 'Championship stadium' }),
  row(4, 'played', 5, { genres: ['Sports'], summary: 'Stadium championship' }),
];

test('ridge learns a ranking and fits identically when training rows or metadata lists are reordered', () => {
  const candidates = [
    { genres: ['Puzzle'], summary: 'Clockwork' },
    { genres: ['Sports'], storyline: 'Stadium' },
  ];
  const original = fitLinearProbe(train);
  const reordered = fitLinearProbe(train.toReversed().map(({ game, ...row }) => ({
    ...row, game: { ...game, genres: game.genres.toReversed() },
  })));
  const scores = candidates.map(original.score);
  assert.ok(scores[0] > scores[1]);
  assert.deepEqual(reordered.vocabulary, original.vocabulary);
  assert.deepEqual(candidates.map(reordered.score), scores);
});

test('excluded labels, private fields, singleton features and held-out terms cannot affect the fit', () => {
  const original = fitLinearProbe(train);
  const poisoned = train.map(({ game, ...row }) => ({
    ...row, game: {
      ...game, name: 'secretmarker', notes: 'secretmarker', playtime: 500,
      status: 'played', userRating: 10, parentGameId: 99,
    },
  }));
  poisoned.push(row(5, 'wishlist', null, { genres: ['Single occurrence', 'Unlabeled'], summary: 'secretmarker' }));
  poisoned.push(row(6, 'played', 8, { genres: ['Unlabeled'], summary: 'secretmarker' }));
  const probe = fitLinearProbe(poisoned);
  assert.deepEqual(probe.vocabulary, original.vocabulary);
  const known = { genres: ['Puzzle'], summary: 'Clockwork' };
  const expected = original.score(known);
  for (let i = 0; i < 3; i++) {
    assert.equal(probe.score({
      ...known, genres: ['Puzzle', 'Single occurrence', 'Future'], summary: 'Clockwork holdoutword',
      name: 'Stadium', notes: 'Championship', status: 'skipped', userRating: 1,
    }), expected);
  }
  assert.deepEqual(probe.vocabulary, original.vocabulary);
});

test('text vocabulary has a deterministic cap and counts a term once per game', () => {
  const common = Array.from({ length: 520 }, (_, index) =>
    'term' + String.fromCharCode(97 + Math.floor(index / 26), 97 + index % 26));
  const vocabulary = fitLinearProbe([
    row(1, 'played', 9, { summary: [...common, 'singleton', 'singleton'].join(' '), storyline: 'singleton' }),
    row(2, 'skipped', null, { summary: common.toReversed().join(' ') }),
  ]).vocabulary;
  assert.deepEqual(vocabulary, common.slice(0, 512).map(word => `text:${word}`));
});

test('snapshot uses seed labels and only explicitly selected public cache fields', () => {
  const seed = new DatabaseSync(':memory:');
  const cache = new DatabaseSync(':memory:');
  const gamesTable = `CREATE TABLE games (
    id INTEGER, igdb_id INTEGER, name TEXT, release_date INTEGER, rating REAL, rating_count INTEGER,
    genres TEXT, themes TEXT, game_modes TEXT, summary TEXT, storyline TEXT, notes TEXT
  );`;
  try {
    seed.exec(gamesTable);
    seed.exec(`
      CREATE TABLE library (game_id INTEGER, status TEXT, user_rating INTEGER, notes TEXT);
      INSERT INTO games (id, igdb_id, name) VALUES (10, 1, 'Seed'), (20, 2, 'Fallback');
      INSERT INTO library VALUES (10, 'played', 9, 'private'), (20, 'skipped', NULL, 'private');
    `);
    cache.exec(gamesTable);
    cache.exec(`
      CREATE TABLE game_metadata (game_id INTEGER, payload TEXT);
      CREATE TABLE library (game_id INTEGER, status TEXT, user_rating INTEGER);
      INSERT INTO games (id, igdb_id, name, notes)
        VALUES (11, 1, 'Cache', 'private'), (30, 3, 'Out of seed', 'private');
      INSERT INTO library VALUES (11, 'skipped', 1);
      INSERT INTO game_metadata VALUES (11, '{"franchises":["Public"],"notes":"private","userRating":1}');
    `);
    const { library, cacheRows, metadataRows } = loadLibrary(seed, cache);
    assert.deepEqual([cacheRows, metadataRows], [1, 1]);
    assert.deepEqual(library.map(({ status, userRating, game }) =>
      [status, userRating, game.igdbId, game.name, game.franchises]), [
      ['played', 9, 1, 'Cache', ['Public']],
      ['skipped', null, 2, 'Fallback', []],
    ]);
    assert.ok(library.every(({ game }) => !Object.hasOwn(game, 'notes') && !Object.hasOwn(game, 'userRating')));
  } finally {
    cache.close();
    seed.close();
  }
});
