# Compare: how votes refine the ratings

Compare shows two rated games and asks which one Mike enjoyed more: left, right, about equal, or skip. The votes do not rewrite his 1-10 ratings. They feed a model that keeps each rating as a soft anchor and reports a calibrated score on the same scale, so an 8.5 he keeps preferring over a 9 can end up above it. The whole model is [`src/compare/model.ts`](../src/compare/model.ts); the actions around it are in `src/compare/actions.ts`.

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

**Fit.** The strengths are the posterior mode (MAP), found with Newton's method on the log posterior. Per vote, with *y* = +½ for a left win, −½ for a right win and 0 for a tie:

```
∂ℓ/∂d  = y − sinh(d/2) / Z
−∂²ℓ/∂d² = (1 + (ν/2) cosh(d/2)) / Z²      (always positive)
```

The prior adds *1/τ²* to every diagonal entry of the negative Hessian, so it is positive definite: the log posterior is concave, the mode is unique, and Newton converges in a few steps. The inverse Hessian at the mode is the posterior covariance, used for uncertainty and for choosing pairs.

**Calibrated score.** The strength is already on the rating scale, so the score shown is *s_i* clamped to 1-10 and rounded to one decimal. Nothing is stretched to fill the range: the lowest-rated game keeps its own rating rather than becoming a 1.

## The constants and why

| | value | meaning |
| --- | --- | --- |
| β | 1 per rating point | among decided votes, a game one point higher wins *e*:1, about 73% of the time |
| ν | 1 | two equally strong games come out "about equal" a third of the time |
| τ | 0.5 rating points | how far votes can move a game before they need to be many and consistent |

τ was set from the behaviour it should produce, checked in `src/compare/compare.test.ts`:

- one vote for an 8.5 over a 9 narrows the gap (8.63 and 8.87) but does not flip it;
- two such votes bring them level, three put the 8.5 above;
- one stray vote between games rated apart never reorders them; only games that shared a rating can swap.

With τ = 0.3 three votes were not enough; with τ = 0.75 a single vote flipped 8.5 and 9, which reads as noise winning over a rating he gave on purpose.

## Choosing the next pair

For every pair the model computes how likely their current order is wrong:

```
P(wrong order) = Φ( −|m_i − m_j| / sd(s_i − s_j) ),   sd² = Σ_ii + Σ_jj − 2 Σ_ij
```

using the full posterior covariance Σ. Close pairs and uncertain pairs score highest; a pair with equal strengths scores 0.5. The score is divided by *1 + 2k* for a pair already compared *k* times, a skipped pair is never offered again, and the pair just answered is skipped once so the same two never come back to back. A tiny random term breaks ties between equally open pairs, which matters at the start when every pair of games with the same rating scores exactly 0.5, and left and right are shuffled so neither side collects the favourite.

## Undo and storage

Votes live in the `comparisons` table (left game, right game, outcome, time), apart from the library. `comparison.undo` deletes the latest row, and because the fit is a pure function of the ratings and the stored votes, the standings after an undo are exactly what they were before that vote.

## Known limit

Twenty-odd games sit at 10. Strengths above 10 clamp to 10.0 on screen, so among those the order shows in the rank but not in the number. Letting the score run past 10 would show it, at the cost of leaving the 1-10 scale.
