# Backlogged taste model

```js
import { fitTaste, rankGames } from './taste/index.mjs';

const model = fitTaste(library);
const { ranked, wildcard } = rankGames(model, candidates, { limit: 6 });
```

Pass the current library as `{ game, status, userRating }[]`. Each row replaces the previous state for that game when supplied more than once. Call `fitTaste` again after a rating, status change, removal or metadata update. It returns an in-memory model. Use `rankGames` with cached or hydrated candidates. The module does no I/O.

A game needs a positive integer `igdbId` (or `id` for callers whose `id` is the IGDB ID) and a `name`. Use the same ID namespace for both lists. Omitted metadata is valid. Supported fields are `genres`, `themes`, `keywords`, `playerPerspectives`, `gameModes`, `companies` or `developers`, `franchises`, `releaseDate` (Unix seconds) or `year`, `summary`, `storyline`, `rating` and `ratingCount` (legacy combined), and `criticRating`/`criticRatingCount` and `communityRating`/`communityRatingCount` (0–100 scores). Name lists accept strings or `{ name }` values. User notes, playtime, categories and the title field are outside the feature set.

`rankGames` returns up to `limit` entries and a distinct wildcard if another candidate exists. It excludes all library IDs, even unrated entries, and any extra IDs supplied in `excludeIds`. The default limit is 5. Each result includes `id` (canonical game ID), `game` (the supplied candidate), `score`, `tasteScore`, `qualityScore`, `confidence`, `evidence` and `reasons`. The wildcard has the same shape. Scores are relative ranking values. `confidence` describes the strength of the local evidence and has values `low` and `moderate`. Reasons carry `text`, `kind`, `feature` and `source` (`{ id, name, rating }`) and cite only positive overlaps with a rating of at least `FAVORITE_RATING` (7, in `src/scale.mjs`). `reasons` can be empty.

The fit keeps a weighted set of labeled neighbors. Rated play supplies the strongest signal. Drops remain negative, skips carry a weaker negative weight, and backlog and wishlist entries indicate weak positive interest. A score of `NEUTRAL_RATING` (6.5) in a played entry is neutral. Both thresholds come from `src/scale.mjs` and moved down a point with the ratings on 2 Dec 2026 (they were 8 and 7.5). Matching uses frequency-weighted overlap within each named field, TF-IDF cosine over public descriptions and a small boost for shared content released in a similar era. Few strong matches pull the taste score toward zero. Public ratings shrink toward 70/100 based on vote counts. The final score is `tasteScore + 0.30 * qualityScore`.

`evidence` reports the number of close contributors, their weighted support (including weak matches) and the share of signed evidence left after conflicting signals cancel. Confidence stays low when that evidence is sparse or mixed. Treat it as a support indicator, not a probability or predicted personal rating. The wildcard searches the next 24 picks and trades off score against similarity to the main picks. For duplicate candidate IDs the first candidate wins. Tied scores sort by IGDB ID.

Run the unit tests with `node --test taste/taste.test.mjs` and the read-only judge with `node taste/eval.mjs`. See [the evaluation report](../docs/run/taste-eval.md) for folds, baselines and optional metadata input.
