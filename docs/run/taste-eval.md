# Taste evaluation

Every stored rating moved down one point on 2 Dec 2026, and the eval's cut points moved with it (`LOVED_RATING` and `LOW_RATING` in `src/scale.mjs`): the favourites are now rated 8 or higher and the low ratings 5 or lower, the same games as 9+ and ≤6 before, and every score below is unchanged.

The live blend scored **0.687 AUC and 0.606 NDCG@10** at placing held-out favorites above skips and ratings of 5 or lower. The genre baseline scored 0.642 AUC and 0.559 NDCG@10. Removing the public-rating prior improved that comparison and the skip-only comparison. Public ratings led on the played-only comparison, which has 10 low-rated games.

| Scorer | 8+ vs skipped or ≤5 (43 / 86) | 8+ vs skipped (43 / 72) | 8+ vs played ≤5 (43 / 10) |
| --- | ---: | ---: | ---: |
| Constant score | 0.500 / 0.366 | 0.500 / 0.411 | 0.500 / 0.892 |
| Public quality only | 0.549 / 0.416 | 0.512 / 0.421 | **0.847 / 0.990** |
| Genre average | 0.642 / 0.559 | 0.672 / 0.638 | 0.417 / 0.873 |
| Taste only | **0.730 / 0.668** | **0.764 / 0.707** | 0.535 / 0.915 |
| Live blend | 0.687 / 0.606 | 0.682 / 0.608 | 0.757 / 0.959 |

Column counts are positives / negatives. Each cell reports mean fold AUC / NDCG@10. With 8–9 favorites out of 10–11 games in each played-only fold, even the constant scorer gets high NDCG.

## Reproduce

From the repository root with Node 22.18 or later:

```sh
node --test taste/taste.test.mjs
node taste/eval.mjs
```

Verified on Node 26.8.1. All 10 synthetic tests passed. Two consecutive judge runs produced byte-identical JSON. The CLI opens the root `backlogged.db` using Node SQLite's read-only mode. The seed contains 189 library entries joined to games, and its SHA-256 before and after the evaluation was `cd9a4e4b9511a68d84b05ea382a9ce444f11b5b1f4c0b3571ec5f644d1e5f722`. Its Git object matched `HEAD:backlogged.db`. The rating shift rewrote the seed, whose SHA-256 is now `50e3345d4df25ad7cfa2eddf1ab5016d46d03f360893f4165dfae5303c16fdbf`; the eval prints the same scores on it. [Node 22.18 SQLite API](https://github.com/nodejs/node/blob/v22.18.0/doc/api/sqlite.md#new-databasesyncpath-options)

## Folds and baselines

`backlogged-v1` assigns each IGDB ID to one of five folds. First split the joined library into strata in this order.

1. Skipped.
2. Played and rated 8 or higher.
3. Played and rated 5 or lower.
4. Dropped and rated 5 or lower.
5. Remaining entries grouped by their exact status.

Within each stratum, sort by the hex SHA-256 of the UTF-8 string `backlogged-v1:<igdbId>`, breaking ties by ascending numeric ID. Assign sorted index `i` to fold `i % 5`, starting at zero. Train on four folds and rank the fifth as unseen candidates. The primary fold sizes are (positives, negatives) `(9,18), (9,18), (9,17), (8,17), (8,16)`. Other rows train the learner on their respective folds, then drop out of the endpoint metrics. For AUC, a tied favorite/negative pair counts as half a success. NDCG@10 uses binary relevance and the expected gain of random ordering within a tie. Fold scores are averaged with equal weights.

The constant score gives every game the same score. Public quality uses the same shrinkage as the live blend, with the seed's combined IGDB score. For the genre baseline, each training favorite contributes +1 and each primary training negative contributes −1 to every genre it has. The scorer averages the game's genre values, each computed as the signed sum divided by the example count plus five. The taste-only ablation uses the fitted matching score by itself. The live blend adds 0.30 times the public-quality score to that score.

The fit, document frequencies and genre baseline use training rows only. Held-out statuses and ratings define folds and metrics. The scorer gets public game metadata only. The query leaves out notes, user categories, playtime and recommendation history. The model also leaves out title features, ID features and IGDB's similar-games graph. IDs identify rows and break ties only. Related games may land in different folds, and their shared metadata or similar descriptions can make prediction easier.

## Optional metadata backfill

`node taste/eval.mjs --backfill metadata.json` overlays public fields supplied as a JSON object keyed by IGDB ID. Name arrays extend the seed, and scalar values or descriptions fill empty fields. The accepted fields are declared in [the judge](../../taste/eval.mjs). IDs, statuses, ratings from Mike and notes are outside the overlay. Keep the mapping local if it contains private information. The judge reports the file's digest and joined rows enriched. Fold membership and endpoint counts stay fixed.

The committed-seed results above use zero enriched rows. A smoke run piped one synthetic keyword mapped to an existing seed ID and confirmed one enriched row with the same 189 library entries. If the working cache has backfilled public metadata, the same join can be exported straight into the judge on Linux:

```sh
sqlite3 -readonly data/backlogged.db \
  "SELECT json_group_object(g.igdb_id, json(m.payload))
     FROM game_metadata m JOIN games g ON g.id = m.game_id" \
  | node taste/eval.mjs --backfill /dev/stdin
```

## Limits

These 189 entries reflect one person's recalled and preselected library. A skip records interest before play, while a low rating records an experience with the game. Catalog-wide behavior, wildcard usefulness and future enjoyment need feedback from real discovery sessions. The fixed folds are a regression benchmark, so repeated tuning on them would make subsequent gains optimistic. The live blend's primary AUC varied from 0.603 to 0.750 across these folds.

## Night 1 enriched run

The oneset CLI backfilled all 189 games on the ignored working copy. The metadata-only overlay above then verified the same fixed folds and fitted label counts. The committed seed remained byte-identical. Enriched metadata raises the live blend from 0.687 to 0.776 AUC on the main comparison. All results below keep the same prior weight and folds.

| Scorer | 8+ vs skipped or ≤5 | 8+ vs skipped | 8+ vs played ≤5 |
| --- | ---: | ---: | ---: |
| Public quality only | 0.568 / 0.442 | 0.535 / 0.449 | **0.849 / 0.977** |
| Genre average | 0.642 / 0.559 | 0.672 / 0.638 | 0.417 / 0.873 |
| Taste only | 0.775 / **0.719** | **0.797 / 0.783** | 0.632 / 0.930 |
| Live blend | **0.776** / 0.695 | 0.776 / 0.742 | 0.810 / 0.960 |

Scores are mean fold AUC / NDCG@10. The primary comparison still has more than eight times as many negatives as the played-only comparison. As in the seed run, the default keeps the public-quality prior because the played-only signal is useful for ranking candidates of similar taste fit.

The [franchise-held-out run](taste-robustness.md) holds connected groups together. The [offline ridge probe](taste-experiments.md) measured whether a second learner improved that harder split. It did not improve the primary endpoint, so the production nearest-neighbor blend remains in use.
