# Design comps

Static comps for the full app, built on the approved slice (`../slice/slice-1600.png`). Each screen is one responsive HTML page, rendered at 2560, 1600 and 390 into `png/`.

| screen | page | shots |
|---|---|---|
| Discover front page | `discover.html` | `png/discover-{2560,1600,390}.png` |
| Recall quick rating deck | `recall.html` | `png/recall-*.png` |
| Game page with similar games | `game.html` | `png/game-*.png` |
| Compact shelf at 546 games | `shelf.html` | `png/shelf-*.png` |

`tokens.css` (and the same values in `tokens.json`) holds the system. `comp.css` holds the components, with the pages prefixed `.d-` `.r-` `.g-` `.s-`.

## The rules the comps follow

- Hung numbers are always ratings, or the tier of your ratings that a lane leans on. Lanes that aren't about a rating hang a glyph instead: `?` for the wildcard, `✓` `+` `×` for the similar-games lanes. A count never hangs.
- The wildcard is marked by texture (an ink-hatched left edge and a dashed tape), not by a sixth pastel, so it never reads as a tier.
- A Discover reason names your rated games as ref chips: a tiny cover, the name, your score. The actions are always Want it (ink), Not for me, and Played it, which opens the slice's rating chips (inline on mobile).
- Compact shelf: covers at 56px, integer scores hidden until hover (the hung number already says it), halves always shown. A dark corner means the game has a note. The 8 and 7 lanes cap with a `+N more` tile, and the lowest tier becomes a text list. At 390, every lane caps at 23 covers.
- Mobile: the nav moves to a bottom tab bar, hung numbers sit inline with the lane label, and the shelf index becomes a sticky strip.

## Data

Only published or invented data:

- `fixtures/slice.json` is pulled from `../slice/index.html` (already public on `night-1`) by `extract-slice.mjs`.
- `fixtures/igdb-candidates.json` holds public IGDB facts (cover, year, genres, platforms, summary) for the invented Discover, Recall and similar-games candidates.
- Every recommendation reason, the three Recall ratings, the wildcard counts, and the 450 drawn-cover games on the 546 shelf are invented fixture data. Each page's footer says which is which.

## Rebuild

```
node docs/design/build.mjs        # html from fixtures
node docs/design/shoot.mjs        # pngs, local headless chromium, file:// only
node docs/design/shoot.mjs game 390   # one page, one width
```

Headless Chromium won't size a window under 500px, so `shoot.mjs` renders narrow widths inside an iframe of the exact width and crops. It also warns on horizontal overflow. The covers load from images.igdb.com and the fonts from Google Fonts, so both need network.
