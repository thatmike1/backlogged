import assert from 'node:assert/strict';
import test from 'node:test';
import { fitTaste, qualityPrior, rankGames } from './index.mjs';
import { assignFolds, evaluate, metrics } from './eval.mjs';

const game = (igdbId, name, metadata = {}) => ({ igdbId, name, ...metadata });
const row = (game, status, userRating = null) => ({ game, status, userRating });

test('re-fit follows the latest state for a game while keeping every library status out of discovery', () => {
  const anchor = game(1, 'Canopy Workshop', { keywords: ['Clockwork birds'], genres: ['Puzzle'] });
  const unrelated = game(2, 'Paper Fable');
  const want = game(3, 'Wind Orchard');
  const missingRating = game(4, 'Copper Ledger');
  const candidate = game(5, 'Brass Wings', { keywords: ['Clockwork birds'], genres: ['Puzzle'] });
  const library = [row(anchor, 'played', 9), row(unrelated, 'skipped'), row(want, 'wishlist'), row(missingRating, 'playing')];
  const candidates = [unrelated, anchor, want, missingRating, candidate, candidate];

  const first = rankGames(fitTaste(library), candidates).ranked;
  const updated = rankGames(fitTaste([...library, row(anchor, 'dropped', 3)]), candidates).ranked;
  assert.deepEqual(first.map(pick => pick.id), [5]);
  assert.ok(first[0].tasteScore > 0);
  assert.ok(updated[0].tasteScore < 0);
  assert.deepEqual(updated[0].reasons, []);
  assert.ok(rankGames(fitTaste(library.slice(1)), candidates).ranked.some(pick => pick.id === 1));
});

test('skip, want, unrated play and low played rating carry different evidence', () => {
  const training = game(1, 'Sunken Orchard', { franchises: ['Riverglass'] });
  const candidate = game(2, 'Riverglass Spring', { franchises: ['Riverglass'] });
  const score = (status, rating) => rankGames(fitTaste([row(training, status, rating)]), [candidate]).ranked[0].tasteScore;
  assert.ok(score('wishlist') > 0);
  assert.equal(score('playing'), 0);
  assert.ok(score('skipped') < 0);
  assert.ok(score('played', 4) < score('skipped'));
  assert.ok(score('dropped') < score('skipped'));
});

test('reasons cite only real named overlaps and source ratings', () => {
  const favorite = game(1, 'Tin Lighthouse', { developers: ['North Studio'], keywords: ['Orbital gardening'] });
  const wanted = game(2, 'Daybreak', { genres: ['Simulation'], companies: ['North Studio'] });
  const dropped = game(3, 'Storm Dock', { genres: ['Simulation'] });
  const candidate = game(4, 'Station Garden', {
    companies: [{ name: 'North Studio' }, { name: 234 }],
    keywords: ['Orbital gardening', 'orbital gardening'],
    genres: ['Simulation'],
  });
  const otherFavorite = game(5, 'Wind Orchard', { genres: ['Simulation'] });
  const library = [row(favorite, 'played', 8.5), row(wanted, 'backlog'), row(dropped, 'dropped', 8), row(otherFavorite, 'played', 7)];
  const { ranked } = rankGames(fitTaste(library), [candidate]);
  const reasons = ranked[0].reasons;
  assert.equal(reasons.length, 2);
  assert.deepEqual(reasons.map(reason => reason.source), [
    { id: 1, name: 'Tin Lighthouse', rating: 8.5 },
    { id: 5, name: 'Wind Orchard', rating: 7 },
  ]);
  assert.match(reasons[0].text, /Tin Lighthouse.*8\.5\/10/);
  assert.match(reasons[1].text, /Wind Orchard.*7\/10/);
  assert.equal(ranked[0].confidence, 'low');
});

test('unsupported metadata and personal notes supply no taste score or reasons', () => {
  const source = game(11, 'Quiet Fjord', { notes: 'ceramics and orchids', rating: 99, ratingCount: 900 });
  const model = fitTaste([row(source, 'played', 10)]);
  const { ranked } = rankGames(model, [
    game(21, 'Quiet Fjord', { notes: 'ceramics and orchids' }),
    game(22, 'Ceramics', { summary: 'ceramics and orchids', year: 2005 }),
  ]);
  assert.deepEqual(ranked.map(pick => [pick.score, pick.reasons, pick.confidence]), [[0, [], 'low'], [0, [], 'low']]);
});

test('repeated public text can inform a score and one-off words do not enter the vocabulary', () => {
  const library = [
    row(game(1, 'Ember Railway', { summary: 'repairing mechanical clocks under water' }), 'played', 10),
    row(game(2, 'Copper Valley', { storyline: 'repairing mechanical towers' }), 'played', 9),
  ];
  const candidates = [
    game(11, 'Underwater Basin', { summary: 'clocks' }),
    game(12, 'Eclipse', { summary: 'repairing mechanical equipment' }),
  ];
  const { ranked } = rankGames(fitTaste(library), candidates);
  assert.deepEqual(ranked.map(pick => pick.id), [12, 11]);
  assert.ok(ranked[0].tasteScore > 0);
  assert.equal(ranked[1].tasteScore, 0);
  assert.deepEqual(ranked[0].reasons, []);
});

test('ranking has stable ties and wildcard bends toward a less similar candidate', () => {
  const source = game(1, 'Silent Garden', { genres: ['Puzzle'], franchises: ['Dewglass'] });
  const games = [
    game(4, 'Fresh Water'),
    game(3, 'Silent Garden III', { genres: ['Puzzle'], franchises: ['Dewglass'] }),
    game(2, 'Silent Garden II', { genres: ['Puzzle'], franchises: ['Dewglass'] }),
    game(5, 'Elsewhere', { rating: 78, ratingCount: 200 }),
  ];
  const model = fitTaste([row(source, 'played', 8)]);
  const options = { limit: 1, excludeIds: new Set([5]) };
  const ranking = rankGames(model, games, options);
  assert.deepEqual(ranking.ranked.map(pick => pick.id), [2]);
  assert.equal(ranking.wildcard.id, 4);
  assert.deepEqual(rankGames(model, [...games].reverse(), options), ranking);
  assert.equal(rankGames(model, [games[0]], options).wildcard, null);
});

test('quality shrinks small counts and accepts the legacy combined and separate sources', () => {
  assert.equal(qualityPrior(game(1, 'Unrated')), 0);
  assert.ok(qualityPrior(game(2, 'Few votes', { rating: 99, ratingCount: 1 }))
    < qualityPrior(game(3, 'Many votes', { rating: 85, ratingCount: 500 })));
  assert.equal(qualityPrior(game(4, 'Mixed votes', {
    criticRating: 70, criticRatingCount: 20, communityRating: 70, communityRatingCount: 200,
  })), 0);
  assert.ok(qualityPrior(game(5, 'Critical favorite', { criticRating: 92, criticRatingCount: 20 })) > 0);
  assert.ok(qualityPrior(game(6, 'Disliked by players', { communityRating: 48, communityRatingCount: 300 })) < 0);
});

test('folds are deterministic under shuffling and each game is held out once', () => {
  const entries = Array.from({ length: 10 }, (_, index) => [
    row(game(index + 1, 'Positives'), 'played', 8),
    row(game(index + 11, 'Negatives'), 'skipped'),
    row(game(index + 21, 'Low ratings'), 'played', 5),
  ]).flat();
  const folds = assignFolds(entries);
  assert.deepEqual(assignFolds([...entries].reverse()), folds);
  for (const fold of folds) {
    assert.equal(fold.length, 6);
    assert.equal(fold.filter(entry => entry.userRating === 8).length, 2);
    assert.equal(fold.filter(entry => entry.status === 'skipped').length, 2);
  }
  assert.equal(new Set(folds.flat().map(entry => entry.game.igdbId)).size, entries.length);
  assert.equal(evaluate(entries)['8+ vs skipped or <=5'].models.model.auc, 0.5);
});

test('AUC and NDCG handle perfect, reversed and tied rankings at cutoff', () => {
  assert.deepEqual(metrics([{ label: 1, score: 2 }, { label: 0, score: 1 }], 1), { auc: 1, ndcg: 1 });
  assert.deepEqual(metrics([{ label: 1, score: 1 }, { label: 0, score: 2 }], 1), { auc: 0, ndcg: 0 });
  assert.deepEqual(metrics([{ label: 1, score: 0 }, { label: 0, score: 0 }], 1), { auc: 0.5, ndcg: 0.5 });
  assert.deepEqual(metrics([], 1), { auc: null, ndcg: null });
});

test('conflicting neighbors lower confidence even when metadata overlap is strong', () => {
  const metadata = { genres: ['Strategy'], themes: ['Historic'], franchises: ['Cinderford'], keywords: ['Town planning'] };
  const training = Array.from({ length: 10 }, (_, index) =>
    row(game(index + 1, 'Town Archive', metadata), 'played', 9));
  const candidate = game(11, 'Harbor Office', metadata);
  const score = library => rankGames(fitTaste(library), [candidate]).ranked[0];
  const positive = score(training);
  const split = score(training.map((entry, index) => index < 5 ? { ...entry, userRating: 4 } : entry));
  assert.equal(positive.confidence, 'moderate');
  assert.equal(split.confidence, 'low');
  assert.equal(split.evidence.matchingGames, positive.evidence.matchingGames);
  assert.ok(split.evidence.agreement < Number.EPSILON);
});


test('Discover caps repeated franchises and looks outside them for a wildcard', () => {
  const model = fitTaste([]);
  const candidates = [
    ...[1, 2, 3].map(id => game(id, `Blue Orchard ${id}`, { franchises: ['Blue Orchard'], rating: 90, ratingCount: 100 })),
    game(4, 'Copper', { franchises: ['Copper'], rating: 72, ratingCount: 100 }),
  ];
  const { ranked, wildcard } = rankGames(model, candidates, { limit: 2, maxPerFranchise: 2 });
  assert.deepEqual(ranked.map(pick => pick.id), [1, 2]);
  assert.equal(wildcard.id, 4);
  assert.deepEqual(rankGames(model, candidates, { limit: 3, maxPerFranchise: 2, freshFranchisesFirst: 2 }).ranked.map(pick => pick.id), [1, 4, 2]);
  assert.deepEqual(rankGames(model, candidates, { limit: 3, maxPerFranchise: 2 }).ranked.map(pick => pick.id), [1, 2, 4]);
});


test('fit cautions name an actual low-rated match when signed evidence is negative', () => {
  const disliked = game(1, 'Old Bastion', { genres: ['Strategy'], themes: ['Medieval'] });
  const similar = game(2, 'Border Fort', { genres: ['Strategy'], themes: ['Medieval'] });
  const model = fitTaste([row(disliked, 'played', 3)]);
  const fit = rankGames(model, [similar], { includeCautions: true }).ranked[0];
  assert.ok(fit.tasteScore < 0);
  assert.deepEqual(fit.reasons, []);
  assert.deepEqual(fit.cautions[0].source, { id: 1, name: 'Old Bastion', rating: 3 });
});


test('an exploratory wildcard favors another franchise over a direct sequel to a favorite', () => {
  const favorite = game(1, 'Clock Village', { franchises: ['Clock Village'], genres: ['Adventure'] });
  const sequel = game(2, 'Clock Village II', { franchises: ['Clock Village'], genres: ['Adventure'] });
  const other = game(3, 'Lamp Orchard', { franchises: ['Lamp Orchard'], genres: ['Adventure'] });
  const model = fitTaste([row(favorite, 'played', 9)]);
  assert.equal(rankGames(model, [sequel, other], { limit: 0, maxPerFranchise: 2 }).wildcard.id, 3);
  assert.equal(rankGames(model, [sequel], { limit: 0, maxPerFranchise: 2 }).wildcard.id, 2);
  const noFranchise = [{ ...sequel, franchises: [] }, other];
  assert.equal(rankGames(model, noFranchise, { limit: 0, maxPerFranchise: 2 }).wildcard.id, 3);
});

test('drifting off is neutral: a drifted game counts by its rating even when filed as dropped', () => {
  const training = game(1, 'Sunken Orchard', { franchises: ['Riverglass'] });
  const candidate = game(2, 'Riverglass Spring', { franchises: ['Riverglass'] });
  const score = (status, rating, progress) =>
    rankGames(fitTaste([{ game: training, status, userRating: rating, progress }]), [candidate]).ranked[0].tasteScore;
  assert.equal(score('dropped', 8, 'drifted'), score('played', 8));
  assert.ok(score('dropped', 8, 'drifted') > 0);
  assert.equal(score('dropped', null, 'drifted'), 0);
  // dropping because it wasn't fun still counts against it
  assert.ok(score('dropped', 8, 'abandoned') < 0);
});
