import assert from 'node:assert/strict';
import test from 'node:test';
import { assignFranchiseFolds, franchiseGroups } from './robustness.mjs';

const game = (igdbId, fields = {}, status = 'played', userRating = 9) =>
  ({ game: { igdbId, ...fields }, status, userRating });
const ids = rows => rows.map(row => row.game.igdbId);

const library = [
  game(1, { franchises: ['Ａrcade'] }),
  game(2, { franchises: [' arcade ', 'Relay'] }, 'skipped', null),
  game(3, { franchises: [{ name: 'relay' }] }, 'played', 5),
  game(4, { versionParentId: 3 }),
  game(5, { parentGameId: 500, developers: ['Studio'] }, 'skipped', null),
  game(6, { versionParentId: 500 }),
  game(7, { developers: ['Studio'] }),
  game(8, { franchises: ['Other'] }, 'played', 6),
  game(9, { parentGameId: 9 }),
  game(10, {}, 'skipped', null),
  game(11, {}),
];

test('franchise folds are deterministic under row and franchise-name reordering', () => {
  const shuffled = [...library].reverse().map(({ game, ...row }) => ({
    ...row,
    game: { ...game, franchises: game.franchises?.slice().reverse() },
  }));
  const folds = assignFranchiseFolds(library).map(ids);
  assert.deepEqual(assignFranchiseFolds(shuffled).map(ids), folds);
  assert.deepEqual(folds.flat().sort((a, b) => a - b), ids(library));
  assert.equal(folds.filter(fold => fold.length > 0).length, 5);
});

test('franchises, editions and missing shared parents form indivisible groups', () => {
  const expected = [[1, 2, 3, 4], [5, 6], [7], [8], [9], [10], [11]];
  assert.deepEqual(franchiseGroups(library).map(ids), expected);
  const folds = assignFranchiseFolds(library).map(ids);
  for (const group of expected) {
    const heldOut = folds.find(fold => fold.includes(group[0]));
    assert.ok(group.every(id => heldOut.includes(id)));
    const train = folds.filter(fold => fold !== heldOut).flat();
    assert.ok(group.every(id => !train.includes(id)));
  }
});
