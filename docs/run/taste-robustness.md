# Franchise-held-out taste evaluation

Every stored rating moved down one point on 2 Dec 2026, and the eval's cut points moved with it (`LOVED_RATING` and `LOW_RATING` in `src/scale.mjs`): the favourites are now rated 8 or higher and the low ratings 5 or lower, the same games as 9+ and ≤6 before, and every score below is unchanged.

The live blend reached **0.728 AUC and 0.611 NDCG@10** on the main comparison with linked games held together. Genre alone reached 0.620 and 0.519. On the same public metadata with the original ID folds, the live blend scored 0.778 and 0.704. The harder split lowers the estimate while preserving a lead over the genre baseline.

Each cell reports mean fold AUC / NDCG@10. “Fixed” uses the existing `backlogged-v1` fold assignment with this run's public-field snapshot.

| Scorer | Main, fixed | Main, franchise-held-out | Skip only, franchise-held-out | Played only, franchise-held-out |
| --- | ---: | ---: | ---: | ---: |
| Genre average | 0.600 / 0.482 | 0.620 / 0.519 | 0.642 / 0.584 | 0.411 / 0.892 |
| Public quality | 0.568 / 0.442 | 0.582 / 0.448 | 0.551 / 0.471 | **0.886 / 0.980** |
| Taste only | 0.778 / 0.719 | 0.718 / **0.619** | **0.752 / 0.713** | 0.494 / 0.895 |
| Live blend | 0.778 / 0.704 | **0.728** / 0.611 | 0.722 / 0.628 | 0.801 / 0.961 |

The main comparison uses 43 favorites and 86 skips or ratings of 5 or lower. Skip only uses 72 negatives. Played only uses 10 negatives, two per fold, so each low-rated game can move AUC substantially and favorites dominate the top ten. The grouped live blend's main AUC ranged from 0.640 to 0.796 and its NDCG@10 from 0.455 to 0.713. It beat genre in four folds on AUC and three on NDCG@10. Its 0.010 mean AUC lead over taste alone came with a 0.007 mean NDCG@10 loss.

## Fold check

The cache had public metadata for all 189 seed games. There were 94 games with a franchise name and 13 with a parent or version link. Together those links formed 144 components, including 25 with multiple games and 70 games in those components. The largest held seven games. The grouped assignment split zero components. The fixed assignment split 18, affecting 56 games with a linked game in the corresponding training set.

| Fold | Train / test rows | Main favorites / negatives | Skip negatives | Played negatives |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 151 / 38 | 9 / 17 | 14 | 2 |
| 2 | 151 / 38 | 9 / 16 | 14 | 2 |
| 3 | 151 / 38 | 8 / 18 | 15 | 2 |
| 4 | 151 / 38 | 9 / 18 | 15 | 2 |
| 5 | 152 / 37 | 8 / 17 | 14 | 2 |

`backlogged-franchise-v1` links games by normalized franchise name and IGDB parent or version ID. Shared parent IDs also link siblings when the parent itself is outside the seed. Any chain of links stays in one fold. Groups are assigned largest first, with ties sorted by the SHA-256 of the protocol and their sorted IGDB IDs. Each group goes to the fold that adds the least normalized squared imbalance across total size and label strata. Ties go to the first fold.

Known studio overlap can still cross folds. Games with missing or inconsistent franchise and parent fields can also cross folds, and 119 games are singletons under these rules. The two assignments change which games share each test fold, so the score difference measures sensitivity to the split and cannot be attributed entirely to leakage. This is a retrospective check on one person's preselected games.

## Prior sensitivity

The fixed-fold evaluation suggested a tradeoff between using public quality for low-rated played games and favoring taste for skips. This run also checks a single midpoint variant, with a weight of 0.15 on public quality versus the live 0.30. It uses the same fold fits and does no parameter search.

| Main | Skip only | Played only |
| ---: | ---: | ---: |
| 0.736 / 0.623 | 0.744 / 0.628 | 0.693 / 0.951 |

These are grouped-fold means. The midpoint beat the live blend in three of five folds for each main metric, while played-only AUC fell from 0.801 to 0.693. **Keep the live weight for now and compare 0.30 with 0.15 on fresh Discover picks from unfamiliar franchises.** The current held-out library gives mixed evidence for a change.

## Reproduce

From the repository root with Node 22.18 or later and the local metadata cache:

```sh
node --test taste/robustness.test.mjs
node taste/robustness.mjs
```

The judge opens both databases read-only. It takes statuses and personal ratings from the tracked seed and joins current public fields by IGDB ID, falling back to seed game fields when the cache game is absent. The cache query reads only allowlisted columns and JSON fields from `games` and `game_metadata`. Notes, playtime, and private cache tables stay out of the query. Only aggregate counts, scores and digests are printed. Training examples, vocabulary and genre totals come exclusively from each training split. The five-fold means and ranges are descriptive. AUC counts tied pairs as half a win, and NDCG@10 averages gains across tied ranks.

The fixed control uses current cache game fields, which includes refreshed genres and descriptions. The separate [seed overlay run](taste-eval.md) fills or extends seed fields, so its score differs slightly even with the same fold assignment.

- Seed SHA-256 `cd9a4e4b9511a68d84b05ea382a9ce444f11b5b1f4c0b3571ec5f644d1e5f722`
- Public-field SHA-256 `0ad4a1afe2b68e9237d0be082e033777917910c840e1fe4cddbcc0b731559e66`
- Scorer SHA-256 `9b9e4f1a8af2ac750d8d6f63f758bce224db8e71465a619f1e237ebc00177392`
