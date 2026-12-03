# Compare: how votes refine the ratings

Compare shows two rated games he has played and asks which one Mike enjoyed more: left, right, about equal, or skip. A vibe rating, a score on a game he has not played (status other than played, playing or dropped), stays out: the fit, the picker and the standings never see it, and a vote on such a game is refused. A game that leaves the played statuses after it was voted on simply drops out of the fit; its old votes stay stored and are ignored, as the fit ignores any vote about a game outside it. The votes do not rewrite his 1-10 ratings. They feed a model that keeps each rating as a soft anchor and reports a calibrated score on the same scale, so an 8.5 he keeps preferring over a 9 can end up above it. The whole model is [`src/compare/model.ts`](../src/compare/model.ts); the actions around it are in `src/compare/actions.ts`.

On 2 Dec 2026 every stored rating moved down one point (the old 10s are 9s). The model needs no change for that: the prior and the votes see only differences between strengths and ratings, so with the same votes every strength moves down exactly one point, every sd and every pick stays the same (a test pins it). Only the clamp of the calibrated score to 1-10 is not translation-invariant, and it now matters less, since his top games sit at 9. The worked examples below were written on the old scale; each holds one point lower.

## The model

Each rated game *i* has a strength *s_i*, measured in rating points.

**Prior.** The rating is the anchor: *s_i ~ Normal(r_i, τ²)*, independent per game. With no votes every strength equals its rating exactly.

**Votes.** A vote between *i* (left) and *j* (right) depends only on *d = β (s_i − s_j)*. It uses the Davidson extension of Bradley-Terry, which gives "about equal" its own probability instead of counting it as half a win:

```
P(i better)    = e^(d/2)  / Z
P(j better)    = e^(-d/2) / Z
P(about equal) = ν        / Z        Z = e^(d/2) + e^(-d/2) + ν
```

Skips are stored but carry no evidence.

**Fit.** The strengths are the posterior mode (MAP), found with Newton's method on the log posterior plus a backtracking line search. Per vote, with *y* = +½ for a left win, −½ for a right win and 0 for a tie:

```
∂ℓ/∂d  = y − sinh(d/2) / Z
−∂²ℓ/∂d² = (1 + (ν/2) cosh(d/2)) / Z²      (always positive)
```

The prior adds *1/τ²* to every diagonal entry of the negative Hessian, so it is positive definite: the log posterior is strictly concave and the mode is unique. Concavity alone does not make plain Newton converge: once one game carries dozens of lopsided votes, the curvature of the vote terms is tiny and a full step overshoots (40 wins of a 3 over a 10 then 41 used to send the 3 back down). So each Newton step is halved until the log posterior rises enough (Armijo). Very close to the mode that gain drops below the roundoff of the summed log posterior, and Armijo can then reject a good step; only there, where the expected gain is under 10⁻¹⁰ of the total, a step that at least halves the largest gradient entry is accepted instead. The loop stops when every gradient entry is under 10⁻⁹, and the fit throws instead of returning a point whose gradient is still above 10⁻⁶ or not a number at all. In normal use it takes two or three steps.

The covariance is the Laplace approximation: the inverse of the negative Hessian, evaluated at the accepted mode. It is used for the uncertainty shown in standings and for choosing pairs.

**Calibrated score.** The strength is already on the rating scale, so the score shown is *s_i* clamped to 1-10 and rounded to one decimal. Nothing is stretched to fill the range: the lowest-rated game stays anchored at its own rating rather than becoming a 1. Votes can still move it, like any other game.

## The constants and why

| | value | meaning |
| --- | --- | --- |
| β | 1 per rating point | among decided votes, a game one point higher wins *e*:1, about 73% of the time |
| ν | 1 | two equally strong games come out "about equal" a third of the time |
| τ | 0.5 rating points | how far votes can move a game before they need to be many and consistent |
| OPEN | 0.05 | a pair less likely than this to be in the wrong order is not asked |
| LEVEL | 0.75 rating points | after "about equal", the pair is settled while its fitted gap stays under this |
| FIRM | 4 votes | a unanimous upset is asked again at full weight for this many votes, then fades |
| RECENT | 6 questions | a game shown this recently is offered less |
| TIE | 10⁻⁷ rating points | strengths are snapped to a grid this fine; games on the same grid point count as tied |
| WIDEN | 0.25 rating points | an "about equal" pair reopens once other votes move its gap this far away from level since the answer, further out or across to the other side |

To first order, one decided vote pulls each game by β τ²/2 = 0.125 points (the vote's slope of ½, times β, times the prior variance). At the fitted mode each game sits where the prior's pull, 4 per rating point, balances the vote's slope, and that slope is exactly ½ only at a zero gap: it shrinks as the voted winner pulls ahead and grows while the winner still sits behind. So two games at the same rating, which the vote pushes apart, move 0.115 each; an 8 that beats a 10 once moves each game 0.186; and 0.125 is exact only where the vote leaves the two level (see the 0.25 edge below). Both τ²β and τ²β² matter, through the curvature, so β and τ are a pair: β = 1 is a plausible reading of how noisy his votes are, not a measured one, τ was tuned with β fixed at 1, and changing β means retuning τ.

τ was set from the behaviour it should produce, each point asserted in `src/compare/compare.test.ts`:

- one vote for an 8.5 over a 9 narrows the gap (8.63 and 8.87) but does not flip it;
- two such votes bring them exactly level (the 9 stays first only on the rating tiebreak), three put the 8.5 above;
- against different 9s, one win each, it takes more: three wins leave the 8.5 level with the three it beat, four put it above them, five above the 9s it never met. Each beaten 9 drops a little, so the 8.5 has less ground to make up against them;
- one stray vote between games rated half a point or more apart never reorders them; only games that shared a rating can swap.

That last guarantee has an exact edge. One vote at a small gap moves each game 0.125 points toward the other, so a gap of 0.25 closes completely: a 9.75 that beats a 10 once ends level with it. His ratings come in half points except one 8.75 (a 9.75 before the shift), so on his shelf this edge touches only that game. At an exact tie the standings put the higher rating first. The solver stops with the two a few 10⁻¹¹ apart in either direction, so strengths are snapped to a grid of TIE = 10⁻⁷ before they are compared; games on the same grid point are tied and go to the higher rating, then the lower id, which keeps the order transitive whatever order the games arrive in. The rematch rule below reads the order through the same function. The grid is not a distance: two strengths less than TIE apart can straddle a grid line, and a tie that lands exactly on one is still decided by the solver's last digits. So in rare cases two games that are mathematically tied still show in the wrong order: a constructed history on his shelf put a 7 above an 8 whose fitted strengths differed by 3.5 × 10⁻¹¹ across a grid line. Nothing is mis-scored when that happens, only the order of two games the model sees as exactly level.

With τ = 0.3 three votes were not enough; with τ = 0.75 a single vote flipped 8.5 and 9, which reads as noise winning over a rating he gave on purpose.

## Choosing the next pair

For every pair the model computes how likely their current order is wrong:

```
P(wrong order) = Φ( −|m_i − m_j| / sd(s_i − s_j) ),   sd² = Σ_ii + Σ_jj − 2 Σ_ij
```

using the full posterior covariance Σ. A pair already answered *k* times counts *P / (1 + 2k)*. Four rules sit on top, because of what his shelf looks like: of 101 played, rated games, 24 are 9s and a dozen are 8s (the 10s and 9s of the old scale), so about 600 pairs share a rating and all score exactly 0.5, while an 8.5 against a 9 scores 0.24. Ranked by *P* alone, every same-rated pair would come first, and an 8.5 he truly prefers to the 9s would not meet one for around 600 questions.

- **Every other question prefers pairs rated apart, or a rematch.** On odd turns, counted over answered questions so a skip does not use one up, the picker ranks pairs with different ratings and rematches ahead of everything else, and falls back to a same-rated pair only when none of those is open. A rematch is a pair whose net decided votes still point the other way from the standings order (one upset vote for the 8.5 leaves it at 8.63 against 8.87) and whose latest answer was not "about equal". At an exact tie between two games at the same rating the shown order is by id, and a net vote that agrees with it is no rematch. It is discounted by the votes that cancelled out: a 2-1 pair counts like a pair asked twice, and a pair that went back and forth fades like any pair asked that often. Before that discount, late in a long session a split pair of 10s came back up to 12 times in 30 questions; with it, simulated 1,500-question sessions on his shelf repeat a pair at most 3 or 4 times in any 30. A unanimous upset keeps full weight for its first FIRM = 4 votes and is asked a fifth time at full weight too: four bring a full-point pair exactly level and the fifth flips it. After that it fades one step per vote; without that, three games in a loop (A over B, B over C, C over A, every time) were re-asked forever, over 350 times in 1,500 questions on his shelf. On his ratings, with one 8.5 planted as truly a 9.25 and every other answer honest, the 8.5 passed every 9 after 32 to 130 questions (median about 70 over 80 runs), where ranking by *P* alone took 595. With each game's true value also offset by up to ±0.15 per run it typically takes 40 to 140 questions (median about 90), and about one run in six ends short of every 9 after 150. Those are mostly not failures: some 9 is then truly within 0.2 of the 8.5, and his honest "about equal" answers rightly hold the two level; in the rest the 8.5 was simply asked a handful of times on a 100-game shelf. Counted only against the 9s it truly beats by 0.2 or more, which is what the sim script reports, it passes them after a median of about 84 questions, counting runs short at 150 as slower than every pass, and 2 of 40 runs end short.
- **A game just shown waits its turn.** Among the open pairs, each pair's score is divided by 1 plus the number of times either game appeared in the last RECENT = 6 questions. It only orders the pairs: whether a pair is open (above OPEN) is decided before it, so the cooldown never ends a session on its own. Without it his lone 9.75, a quarter point from every 10 and 9.5 and so closer than any other pair rated apart, took every other question for the first 28 to 60, and an upset pair came back three times in seven questions. With it, over 20 simulated sessions on his shelf, the 9.75 appears 4 times in the first 30 questions and no pair repeats within seven. It has a measured cost: it benches a game for a few questions after each appearance, including the underrated 8.5 while it climbs. Over 120 paired runs with honest answers it took about 18 to 21 more questions to pass the 9s (mean 74 against 53 in one replication); with true values offset by ±0.15 it took about 11 to 19 more (two seeds, each ±8 at two standard errors), and more runs ended short at 150 (36 against 21 of 240). A shorter window, RECENT = 3, wins all of that speed back but brings back 34 repeats of a pair within seven questions per 1,200 (none at 6) and one game shown 8 times in 30, so 6 stays. That is the trade for the 9.75 no longer filling the session. Speed comparisons like this one need the same random draws on both sides or a few hundred runs: two identical pickers that differed only in how many random numbers they drew came out 80 and 100 questions apart in median over 80 runs. `npm run sim:compare` (scripts/compare-sim.ts) runs seeded sessions; the simulated answers are shared between versions and the picker's tie-break stream restarts from the same seed every question, which narrows the noise but does not remove it: once two versions pick differently, their sessions diverge.
- **"About equal" settles a pair.** A pair whose latest answer was "about equal" is not offered while its fitted gap stays under LEVEL = 0.75, wider than his half-point rating steps, so an 8.5 and a 9 he calls level are not asked again. It opens again, as a rematch, only on new evidence: its fitted gap is past LEVEL and has moved at least WIDEN = 0.25 away from level since the answer, either further out on the same side or across to the other side (an 8 and a 9 called level, after which other votes put the 8 above the 9), found by refitting the history up to that answer. Those refits are the slow part of a pick, so they run last and only for pairs whose score could still beat the best pair found without them. After calling an 8 and an 8.5 level, three wins of the 8.5 over a 9 reopen that pair. A gap that was already there when he answered is not a reason, so calling an 8 and a 9.25 level after an upset settles them, and a pair never comes straight back after "about equal". The reopening is at full weight, whatever was answered before the "about equal", and it happens once: a second "about equal" on the same pair settles it for good. (Past LEVEL a pair's P is at most 0.144, since Σ ≤ τ²I caps sd of a difference at 0.707, so any discount would put it under OPEN anyway; the code says so instead of leaving a discount that can never pass.) A reopened pair also competes with untouched half-point pairs at P ≈ 0.24 to 0.36, so on his full shelf reopening mostly happens late in a session or on a small shelf. Without it, three games at the same rating answered "about equal" every time are each asked about five times before the ordinary repeat discount stops them; with it, once each.
- **Nothing below OPEN = 0.05 is asked.** That rules out games more than about 1.2 points apart, and pairs answered often enough that their discounted *P* falls under it. When no pair is left, `comparison.next` says there are no close calls left instead of inventing one.

A skipped pair is never offered again. `avoid` is the pair just answered: the caller can pass it, and otherwise it is the latest answered pair in the history (a skipped pair is never offered anyway). The picker offers it only when nothing else is open, so with two rated games the same pair can come back.

**Why not rank by information gain.** Scoring pairs by expected entropy reduction spreads questions more evenly, including to his lone 2 and 3 (a 3 and 4 before the shift), which *P(wrong order)* almost never asks about. His 2 and 3 are a point apart, so *P(wrong order)* does ask about them (about 0.08), just late, and five consistent upsets would swap them. Information gain would ask about lone games because they are uncertain, whether or not an order near them is in doubt; the questions are better spent where an order is likely to change. A tiny random term breaks ties between equally open pairs, and left and right are shuffled so neither side collects the favourite.

**How strong "about equal" is.** Under Davidson the slope a tie adds is about *−d/6* near a zero gap, weaker than counting it as half a win; after the prior pulls back, one tie shrinks the fitted gap by about a thirteenth. For an 8.5 and a 9 one "about equal" gives 8.52 and 8.98. That is on purpose: half a point apart already is about equal on a 1-10 scale, so the answer agrees with the ratings and should not move them much. Its main effect is on the picker, which stops asking that pair. Further apart, an "about equal" answer is less likely (P is 0.33 at a zero gap, 0.31 at one point and 0.24 at two) but pulls harder when it comes: one shrinks a gap of 0.5, 1 and 2 by 0.04, 0.07 and 0.14. The picker rarely asks such pairs, and settles them after one answer.

## Promoting to 10

Since the shift a 10 has to be earned, and Compare is where a 9 earns it, but Compare never changes a rating. So when a 9 keeps winning, the page offers to promote it, and taking the offer is an ordinary library save with its own Undo (decided 3 Dec 2026, bead ccChat-general-jwhj.45). `promotable` in `model.ts` is the rule. A game qualifies when all of these hold:

- it is rated in the canon, 9 up and below 10 (`CANON_RATING` in `src/scale.mjs`);
- its fitted strength is at least PROMOTE_SCORE = 9.5, so the votes put it nearer a 10 than its 9;
- the votes lifted it at least PROMOTE_LIFT = 0.25 above its own rating, so a 9.5 is not offered for standing still;
- it won at least PROMOTE_WINS = 3 decided votes and more than it lost ("about equal" counts neither way).

On a shelf of two dozen 9s a 9 gets there on its fifth straight win over different 9s (9.50; four leave it at 9.42), the same point where it passes every other 9 in the standings. On a small shelf it takes fewer, since each beaten 9 drops more. Mixed results hold it back: seven wins and seven losses never qualify.

`comparison.vote` returns `promote` (the game, its rating, its calibrated score, wins and losses) only on the vote that made a game qualify, so the offer comes once, as a toast with a "Promote to 10" button. Letting it go changes nothing, and the "Where they stand" strip keeps a quiet "Promote to 10" link beside every game that still qualifies (`promotable` in `comparison.standings`). The everything app's `record_comparison` passes the same offer to the chat, which asks once and rates with `rate_game` only on a yes. A game promoted to 10 sits at its new rating like any other; 10s are never offered again.

## Undo and storage

Votes live in the `comparisons` table (left game, right game, outcome, time), apart from the library. `comparison.undo` deletes the latest row, and because the fit is a pure function of the ratings and the stored votes, the standings after an undo are exactly what they were before that vote.

## Known limits

Strengths above 10 clamp to 10.0 on screen, so among games at 10 the order shows in the rank but not in the number, and winners among them cannot show more than 10.0 while losers drop. Before the shift twenty-odd games sat at 10 and this was common; now his top games are 9s and a strength has a point of room before it clamps.

Speed: the fit is dense Newton with an n × n Cholesky, about 4 ms at 100 rated games and 20 to 30 ms at 230; picking a pair adds a few ms at 100 games and 10 to 30 ms at 230. A refit for a possible reopening costs about 1 ms at 100 games and 7 at 230; with refits deferred to pairs that could still win, a constructed worst case (50 "about equal" answers on pairs a point apart at 100 games, 115 at 230) picks in about 6 ms and 31 ms, against 36 ms and 856 ms when every such pair was refit. Late in a session, when little else is open, every such pair can still be refit once per pick. It is recomputed on every request, which is fine up to a few hundred rated games. Every pair handed out also carries `ahead`, the pair that follows each of the four answers, so the page can show the next pair the moment he answers: that is three more fits (a skip leaves the fit alone) and four more picks per request, each run on the history plus that one answer and avoiding the pair just shown, exactly what `comparison.next` with that `avoid` returns after the real vote. On a copy of his library (101 played, rated games) a vote with its look-ahead answered in about 33 ms over HTTP (20 votes, max 38 ms).
