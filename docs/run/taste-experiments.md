# Offline linear taste probe

**Keep the live nearest-neighbor blend.** In family-held-out folds, the ridge probe lost 0.053 AUC and 0.092 NDCG@10 on the primary endpoint. It improved both played-only metrics, but missed both primary deployment gates.

## Design fixed before scoring

Compare a single ridge regression with the unchanged live nearest-neighbor blend. Both get the same public metadata snapshot and use the existing fixed and franchise-held-out five-fold assignments. Fit a single scorer per fold and use its rankings for all three endpoints.

The probe fits +1 for played favorites rated 8 or higher and −1 for skips and played or dropped games rated 5 or lower (9 and 6 before the ratings moved down a point on 2 Dec 2026; `LOVED_RATING` and `LOW_RATING` in `src/scale.mjs`, same games, same scores). It uses binary named metadata (genres, themes, modes, keywords, perspective, developer/company, and franchise) and public summary and storyline words. The vocabulary uses only primary-labeled training rows, drops features seen in fewer than two training games and caps text at the 512 most frequent training terms, breaking ties lexically. Vocabulary counts are per game. Named features share a unit-length block. Text features use training IDF and a separate unit-length block scaled by √0.55. The probe ignores titles, IDs, release dates and family links as predictors. Family links are used to form folds.

Fit an unpenalized intercept and weights using squared error, with L2 coefficient 0.25 against the mean loss. This shrinks sparse effects on the small seed. The fixed optimizer uses 120 full-batch gradient steps of size 0.25. Score with the linear prediction plus the production public-quality term at weight 0.30. The ±1 targets are on the scale of the live taste signals. These choices define one candidate with no sweep.

Recommend deployment only if both franchise-held-out primary means strictly improve and neither franchise-held-out played-only mean falls by 0.03 or more. This is a practical gate on absolute metric points. The small played-only sample makes it a coarse check. Fixed-fold results are descriptive.

## Results

Scores are unweighted five-fold means. AUC gives half credit to tied pairs, and NDCG@10 averages gains over tied ranks.

| Split | Endpoint | Live AUC / NDCG@10 | Ridge AUC / NDCG@10 | Ridge − live |
| --- | --- | ---: | ---: | ---: |
| Fixed | 8+ vs skipped or rated ≤5 | 0.778 / 0.704 | 0.701 / 0.578 | −0.077 / −0.126 |
| Fixed | 8+ vs skipped | 0.776 / 0.737 | 0.687 / 0.608 | −0.088 / −0.129 |
| Fixed | 8+ vs played ≤5 | 0.810 / 0.960 | 0.843 / 0.975 | +0.033 / +0.015 |
| Family-held-out | 8+ vs skipped or rated ≤5 | 0.728 / 0.611 | 0.675 / 0.520 | −0.053 / −0.092 |
| Family-held-out | 8+ vs skipped | 0.722 / 0.628 | 0.659 / 0.568 | −0.063 / −0.060 |
| Family-held-out | 8+ vs played ≤5 | 0.801 / 0.961 | 0.847 / 0.988 | +0.046 / +0.027 |

The primary comparison includes 43 favorites and 86 negatives, including 72 skips and 10 low-rated played games. The probe won each grouped primary metric in one of five folds and neither fixed primary metric in any fold. Played-only has just two negatives per fold, so its gains are descriptive.

Both splits use 189 published seed rows with public cache metadata. Of 144 known family components, the grouped assignment splits zero and the fixed assignment splits 18. Missing family metadata and studios that span several families can let related games cross folds. The result is retrospective for one library and one fixed candidate.

The model comparison includes a difference in supervision. The probe trains only on the primary binary labels, while the production scorer uses its existing graded training signals, including intermediate ratings and backlog or wishlist entries. The observed loss reflects the combined change in model form and supervision.

## Reproduce

From the repository root with Node 22.18 or later and the local metadata cache:

```sh
node --test taste/linear-probe.test.mjs taste/robustness.test.mjs taste/taste.test.mjs
node taste/linear-probe.mjs
```

The runner opens both databases read-only. It reads statuses and personal ratings from the tracked seed and selects public cache fields for seed game IDs only, with seed metadata as a fallback. It prints aggregate counts, metrics and digests. The live baseline uses the same public-field snapshot and production scorer as the [franchise robustness run](taste-robustness.md).

- Public-field SHA-256 `0ad4a1afe2b68e9237d0be082e033777917910c840e1fe4cddbcc0b731559e66`
- Scorer SHA-256 `9b9e4f1a8af2ac750d8d6f63f758bce224db8e71465a619f1e237ebc00177392`
