/**
 * Compare's rating model, all of it. docs/compare-model.md explains the choices; this file is meant to be read
 * on its own.
 *
 * every rated game i has a strength s_i measured in rating points. its 1-10 rating r_i is a soft anchor:
 *   prior        s_i ~ Normal(r_i, TAU^2)
 * a vote between i and j sees only d = BETA * (s_i - s_j), through the Davidson tie extension of Bradley-Terry:
 *   P(i better) = e^(d/2) / Z    P(j better) = e^(-d/2) / Z    P(about equal) = NU / Z
 *   Z = e^(d/2) + e^(-d/2) + NU
 * the fit is the posterior mode (MAP). the log posterior is strictly concave, so the mode is unique; Newton's method
 * with a backtracking line search reaches it, and the fit throws rather than return a point that is not the mode.
 * the calibrated score is s_i itself, clamped to 1-10 and rounded to one decimal: a game nobody voted on keeps its rating, and the lowest game
 * stays anchored at its own rating instead of being stretched to 1.
 */

import { CANON_RATING, RATING_MAX } from "../scale.mjs";

/** logit per rating point: among decided votes, a game one point higher wins e^BETA : 1, about 73% */
export const BETA = 1;
/** prior sd in rating points: how far votes may move a game before they need to be many and consistent */
export const TAU = 0.5;
/** Davidson tie weight: two games of equal strength come out "about equal" NU / (2 + NU) of the time, a third */
export const NU = 1;
/** a pair whose order is less likely than this to be wrong is not worth asking about */
export const OPEN = 0.05;
/** strengths closer than this are a tie: well above what the solver leaves (its gradient stops under 1e-9) */
export const TIE = 1e-7;
/** an "about equal" pair reopens once other votes move its fitted gap this far away from level since the answer, further out or across */
export const WIDEN = 0.25;
/** a unanimous upset is asked again at full weight for this many votes, then fades */
export const FIRM = 4;
/** a game shown in one of the last RECENT questions is offered less, so one game cannot fill a session */
export const RECENT = 6;
/** after "about equal", a pair counts as settled while its fitted gap stays under this: wider than his half-point steps */
export const LEVEL = 0.75;

export type Outcome = "left" | "right" | "equal";
export type Vote = { left: number; right: number; outcome: Outcome };
export type Rated = { id: number; rating: number };
export type Fit = {
  ids: number[];
  /** the rating of each game, the prior mean */
  ratings: Float64Array;
  /** posterior mode of each strength, in rating points */
  mean: Float64Array;
  /** Laplace approximation of the posterior covariance: the inverse negative Hessian at the mode, row-major n x n */
  covariance: Float64Array;
};
export type Standing = { id: number; rating: number; strength: number; sd: number; votes: number };

/** log P(outcome | d), written to stay finite for any d */
function voteLog(d: number, outcome: Outcome): number {
  const half = Math.abs(d / 2);
  // log Z = |d/2| + log(1 + e^(-|d|) + NU e^(-|d/2|))
  const logZ = half + Math.log1p(Math.exp(-2 * half) + NU * Math.exp(-half));
  return (outcome === "left" ? d / 2 : outcome === "right" ? -d / 2 : Math.log(NU)) - logZ;
}

/** the vote's derivatives in d: slope y - g(d) and curvature g'(d), both bounded */
function voteTerms(d: number, outcome: Outcome) {
  const half = d / 2;
  // divide through by e^|d/2| so large gaps do not overflow
  const big = Math.exp(-Math.abs(half));
  const z = 1 + big * big + NU * big;
  // y is d/dd of the numerator's log: +1/2 for a win, -1/2 for a loss, 0 for a tie
  const y = outcome === "left" ? 0.5 : outcome === "right" ? -0.5 : 0;
  const g = (Math.sign(half) * (1 - big * big)) / 2 / z;
  const curvature = (big * big + (NU / 4) * big * (1 + big * big)) / (z * z);
  return { slope: y - g, curvature };
}

type Problem = { n: number; prior: Float64Array; pairs: { i: number; j: number; outcome: Outcome }[] };
const precision = 1 / TAU ** 2;

function logPosterior({ prior, pairs }: Problem, mean: Float64Array): number {
  let total = 0;
  for (let i = 0; i < mean.length; i += 1) total -= (precision / 2) * (mean[i]! - prior[i]!) ** 2;
  for (const { i, j, outcome } of pairs) total += voteLog(BETA * (mean[i]! - mean[j]!), outcome);
  return total;
}

/** gradient and negative Hessian of the log posterior at `mean` (the Hessian left empty when not wanted) */
function derivatives({ n, prior, pairs }: Problem, mean: Float64Array, withHessian = true) {
  const gradient = new Float64Array(n);
  const hessian = new Float64Array(withHessian ? n * n : 0);
  for (let i = 0; i < n; i += 1) {
    gradient[i] = -precision * (mean[i]! - prior[i]!);
    hessian[i * n + i] = precision;
  }
  for (const { i, j, outcome } of pairs) {
    const { slope, curvature } = voteTerms(BETA * (mean[i]! - mean[j]!), outcome);
    gradient[i]! += BETA * slope;
    gradient[j]! -= BETA * slope;
    if (!withHessian) continue;
    const c = BETA * BETA * curvature;
    hessian[i * n + i]! += c;
    hessian[j * n + j]! += c;
    hessian[i * n + j]! -= c;
    hessian[j * n + i]! -= c;
  }
  return { gradient, hessian };
}

function problem(games: readonly Rated[], votes: readonly Vote[]): Problem & { ids: number[] } {
  const ids = games.map(({ id }) => id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const pairs = votes.flatMap(({ left, right, outcome }) => {
    const i = index.get(left);
    const j = index.get(right);
    return i === undefined || j === undefined || i === j ? [] : [{ i, j, outcome }];
  });
  return { n: ids.length, ids, prior: Float64Array.from(games, ({ rating }) => rating), pairs };
}

/** `strengthsOnly` skips the covariance (an n x n inverse) and returns it empty, for callers that read only the means */
export function fit(games: readonly Rated[], votes: readonly Vote[], strengthsOnly = false): Fit {
  const setup = problem(games, votes);
  const { n, ids, prior } = setup;
  let mean = Float64Array.from(prior);
  // the factor of the negative Hessian at the accepted mode, kept for the covariance
  let atMode: Float64Array | undefined;
  for (let iteration = 0; iteration < 100; iteration += 1) {
    const { gradient, hessian } = derivatives(setup, mean);
    const factor = cholesky(hessian, n);
    if (largest(gradient) < 1e-9) {
      atMode = factor;
      break;
    }
    const step = solveWith(factor, gradient, n);
    // backtracking (Armijo): a full Newton step can overshoot once one game carries a lot of lopsided votes.
    // near the mode the gain falls below the roundoff of the summed log posterior and Armijo can no longer
    // tell a good step from a bad one; there a step that at least halves the gradient is accepted instead
    const start = logPosterior(setup, mean);
    const steepest = largest(gradient);
    let slope = 0;
    for (let i = 0; i < n; i += 1) slope += gradient[i]! * step[i]!;
    let t = 1;
    let next = mean;
    for (; t > 1e-12; t /= 2) {
      next = mean.map((value, i) => value + t * step[i]!);
      if (logPosterior(setup, next) >= start + 1e-4 * t * slope) break;
      // only where the expected gain is too small for the summed log posterior to resolve; further out a
      // smaller gradient can sit on the wrong side of the mode
      const unresolvable = t * slope < 1e-10 * (1 + Math.abs(start));
      if (unresolvable && largest(derivatives(setup, next, false).gradient) <= steepest / 2) break;
    }
    if (t <= 1e-12) break;
    mean = next;
  }
  if (!atMode) {
    const { gradient, hessian } = derivatives(setup, mean);
    // written so a NaN anywhere fails the check instead of slipping through it
    if (!(largest(gradient) < 1e-6)) throw new Error("compare model: the fit did not reach the posterior mode");
    atMode = cholesky(hessian, n);
  }
  // covariance at the accepted mode, not at the last iterate before it
  return { ids, ratings: prior, mean, covariance: strengthsOnly ? new Float64Array(0) : invertWith(atMode, n) };
}

/** largest absolute entry; NaN if any entry is NaN */
function largest(values: Float64Array): number {
  let top = 0;
  for (const value of values) {
    if (Number.isNaN(value)) return Number.NaN;
    top = Math.max(top, Math.abs(value));
  }
  return top;
}

/**
 * +1 when game a stands above game b, -1 below; the standings sort and the rematch test both use it, so they always
 * agree. strengths are snapped to a TIE grid first, so ties form fixed groups and the order is transitive; a tie goes
 * to the higher rating, then the lower id.
 */
function order(a: { id: number; strength: number; rating: number }, b: { id: number; strength: number; rating: number }): number {
  return Math.sign(Math.round(a.strength / TIE) - Math.round(b.strength / TIE)) || Math.sign(a.rating - b.rating)
    || Math.sign(b.id - a.id);
}

export function standings(games: readonly Rated[], votes: readonly Vote[]): Standing[] {
  const { mean, covariance } = fit(games, votes);
  const n = games.length;
  const counts = new Map<number, number>();
  const known = new Set(games.map(({ id }) => id));
  for (const { left, right } of votes) {
    // the same votes the fit uses: both games rated, two different games
    if (left === right || !known.has(left) || !known.has(right)) continue;
    counts.set(left, (counts.get(left) ?? 0) + 1);
    counts.set(right, (counts.get(right) ?? 0) + 1);
  }
  return games.map(({ id, rating }, i) => ({
    id, rating, strength: mean[i]!, sd: Math.sqrt(covariance[i * n + i]!), votes: counts.get(id) ?? 0,
  })).sort((a, b) => order(b, a));
}

/** a canon game the votes carry this high (halfway from 9 to 10) is offered a promotion to 10 */
export const PROMOTE_SCORE = 9.5;
/** and they must have lifted it at least this far above its own rating, so a 9.5 is not offered for standing still */
export const PROMOTE_LIFT = 0.25;
/** and it must have won at least this many decided votes, more than it lost */
export const PROMOTE_WINS = 3;

/**
 * the games Compare offers to promote to 10: rated in the canon (9 up, below 10), whose votes keep going their way.
 * the offer is only an offer; Compare never changes a rating. see docs/compare-model.md, "Promoting to 10"
 */
export function promotable(games: readonly Rated[], votes: readonly Vote[], rows = standings(games, votes)): Set<number> {
  const record = records(games, votes);
  return new Set(rows.flatMap(({ id, rating, strength }) => {
    const { wins, losses } = record.get(id) ?? { wins: 0, losses: 0 };
    const canon = rating >= CANON_RATING && rating < RATING_MAX;
    return canon && wins >= PROMOTE_WINS && wins > losses && strength >= PROMOTE_SCORE && strength - rating >= PROMOTE_LIFT ? [id] : [];
  }));
}

/** each game's decided record: wins and losses, ties left out */
export function records(games: readonly Rated[], votes: readonly Vote[]) {
  const record = new Map<number, { wins: number; losses: number }>();
  const known = new Set(games.map(({ id }) => id));
  for (const { left, right, outcome } of votes) {
    if (outcome === "equal" || left === right || !known.has(left) || !known.has(right)) continue;
    const [winner, loser] = outcome === "left" ? [left, right] : [right, left];
    for (const [id, key] of [[winner, "wins"], [loser, "losses"]] as const) {
      const row = record.get(id) ?? { wins: 0, losses: 0 };
      row[key] += 1;
      record.set(id, row);
    }
  }
  return record;
}

/** the score shown on the 1-10 scale, to one decimal */
export const calibrated = (strength: number) => Math.round(Math.min(10, Math.max(1, strength)) * 10) / 10;

/**
 * the next matchup. each pair scores P(order wrong) = Phi(-|m_i - m_j| / sd(s_i - s_j)) from the full posterior,
 * divided by 1 + 2k for a pair already answered k times, and by 1 + the times either game was shown in the last
 * RECENT questions. on his shelf most pairs share a rating and score exactly 0.5, so every other answered question
 * prefers pairs rated apart, or a rematch: a pair whose net decided votes disagree with the standings order and
 * whose latest answer was not "about equal"; a rematch is discounted only by the votes that cancelled out. a pair
 * answered "about equal" is skipped unless its fitted gap is past LEVEL and has moved WIDEN away from level since that
 * answer (further out on the same side, or across), when other votes have pulled the two apart; then it comes back once as a rematch at full weight; a second "about equal" settles it for good.
 * recent exposure orders the open pairs but does not decide which are open. never offered: a
 * skipped pair; a pair answered "about equal" whose fitted gap is still under LEVEL; any pair scoring under OPEN.
 * `avoid`, the pair just answered (by default the latest answered pair in `history`), is offered only when nothing else is
 * open. null means nothing is worth asking. left and right are shuffled.
 */
export function nextPair(
  model: Fit,
  history: readonly { left: number; right: number; outcome: Outcome | "skip" }[],
  random: () => number,
  avoid?: readonly [number, number],
): [number, number] | null {
  const { ids, ratings, mean, covariance } = model;
  const n = ids.length;
  const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  // per pair: answers, decided answers, net decided votes for the smaller id, latest answer "equal" and where it
  // sits in the history, how many "about equal" answers, skipped
  type Seen = { answers: number; decided: number; net: number; level: boolean; levelAt: number; equals: number; skipped: boolean };
  const seen = new Map<string, Seen>();
  history.forEach(({ left, right, outcome }, at) => {
    const pair = key(left, right);
    const entry = seen.get(pair) ?? { answers: 0, decided: 0, net: 0, level: false, levelAt: -1, equals: 0, skipped: false };
    if (outcome === "skip") entry.skipped = true;
    else {
      entry.answers += 1;
      entry.level = outcome === "equal";
      if (entry.level) {
        entry.levelAt = at;
        entry.equals += 1;
      }
      const lowerWon = (outcome === "left") === (left < right);
      if (outcome !== "equal") {
        entry.decided += 1;
        entry.net += lowerWon ? 1 : -1;
      }
    }
    seen.set(pair, entry);
  });
  // the fitted gap of a pair right after its latest "about equal", refit from the history up to that answer.
  // only pairs that could reopen get here, so the refits are rare
  const games = ids.map((id, k) => ({ id, rating: ratings[k]! }));
  const refits = new Map<number, Fit>();
  const gapAfter = (at: number, i: number, j: number) => {
    if (!refits.has(at)) {
      const decided = history.slice(0, at + 1).flatMap(({ left, right, outcome }) => outcome === "skip" ? [] : [{ left, right, outcome }]);
      refits.set(at, fit(games, decided, true));
    }
    const { mean: then } = refits.get(at)!;
    return then[i]! - then[j]!;
  };
  // parity over answered questions, so a skipped question does not use up the turn for pairs rated apart
  const crossTurn = history.filter(({ outcome }) => outcome !== "skip").length % 2 === 1;
  const recent = new Map<number, number>();
  for (const { left, right } of history.slice(-RECENT)) {
    recent.set(left, (recent.get(left) ?? 0) + 1);
    recent.set(right, (recent.get(right) ?? 0) + 1);
  }
  // without an explicit avoid, the latest answered pair is the one to keep from coming straight back
  const answered = [...history].reverse().find(({ outcome }) => outcome !== "skip");
  const last = avoid ?? (answered ? [answered.left, answered.right] : undefined);
  const avoided = last && key(last[0], last[1]);
  let best: { pair: [number, number]; value: number; rank: number } | undefined;
  const maybe: { i: number; j: number; gap: number; at: number; value: number; rank: number }[] = [];
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const pair = key(ids[i]!, ids[j]!);
      const past = seen.get(pair);
      const gap = mean[i]! - mean[j]!;
      if (past?.skipped || (past?.level && Math.abs(gap) < LEVEL)) continue;
      const variance = covariance[i * n + i]! + covariance[j * n + j]! - 2 * covariance[i * n + j]!;
      const wrongOrder = normalCdf(-Math.abs(gap) / Math.sqrt(Math.max(variance, 1e-12)));
      // he called them about equal, and other votes have since moved their gap at least WIDEN away from level
      // compared with right after that answer, further out on the same side or across to the other: new evidence,
      // so ask again. a gap that was already there is not a reason. only the first "about equal" can reopen: after a
      // second one the pair is settled for good (past LEVEL its P is at most 0.144, and the old 1 + 2 discount put it
      // under OPEN anyway). the refit that answers "moved?" is the slow part, so such a pair waits in `maybe` with
      // the value it would have if reopened, and is refit after this loop only if that value could still win
      if (past?.level) {
        if (past.equals !== 1 || wrongOrder < OPEN) continue;
        const value = wrongOrder / (1 + (recent.get(ids[i]!) ?? 0) + (recent.get(ids[j]!) ?? 0));
        maybe.push({ i, j, gap, at: past.levelAt, value, rank: pair === avoided ? 2 : 0 });
        continue;
      }
      // net counts wins for the smaller id; turn it into wins for game i
      const net = past ? (ids[i]! < ids[j]! ? past.net : -past.net) : 0;
      const standing = (k: number) => ({ id: ids[k]!, strength: mean[k]!, rating: ratings[k]! });
      const upset = net !== 0 && Math.sign(net) !== order(standing(i), standing(j));
      // a rematch is discounted by the votes that cancelled out, so a pair that went back and forth fades; a unanimous
      // upset keeps full weight for its first FIRM votes, enough to flip a point's gap, then fades too, so a loop of
      // three games (A over B over C over A) runs out instead of being asked forever. (a reopened "about equal" pair,
      // below, is asked at full weight)
      const repeats = upset ? past!.decided - Math.abs(net) + Math.max(0, Math.abs(net) - FIRM)
        : (past?.answers ?? 0);
      const open = wrongOrder / (1 + 2 * repeats);
      if (open < OPEN) continue;
      // recent exposure only ranks the open pairs; it never closes the session
      const value = open / (1 + (recent.get(ids[i]!) ?? 0) + (recent.get(ids[j]!) ?? 0));
      // rank: 0 = the slot this turn is for, 1 = anything else, 2 = the pair just answered
      const slot = !crossTurn || upset || ratings[i] !== ratings[j] ? 0 : 1;
      const rank = pair === avoided ? 2 : slot;
      const score = value + random() * 1e-6;
      if (!best || rank < best.rank || (rank === best.rank && score > best.value)) {
        best = { pair: [ids[i]!, ids[j]!], value: score, rank };
      }
    }
  }
  // the "about equal" pairs that might reopen, best first; each is refit only while it could still beat the pick
  maybe.sort((a, b) => a.rank - b.rank || b.value - a.value);
  for (const { i, j, gap, at, value, rank } of maybe) {
    if (best && (rank > best.rank || (rank === best.rank && value + 1e-6 <= best.value))) break;
    const then = gapAfter(at, i, j);
    // moved WIDEN away from level since the answer: further out on the same side, or across to the other side
    if (Math.abs(gap - then) < WIDEN || (Math.abs(gap) <= Math.abs(then) && Math.sign(gap) === Math.sign(then))) continue;
    const score = value + random() * 1e-6;
    if (!best || rank < best.rank || (rank === best.rank && score > best.value)) best = { pair: [ids[i]!, ids[j]!], value: score, rank };
  }
  if (!best) return null;
  return random() < 0.5 ? best.pair : [best.pair[1], best.pair[0]];
}

// numerics: the Hessian is symmetric positive definite (the prior alone makes it so), so Cholesky is enough

function cholesky(a: Float64Array, n: number): Float64Array {
  const l = new Float64Array(n * n);
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = a[i * n + j]!;
      for (let k = 0; k < j; k += 1) sum -= l[i * n + k]! * l[j * n + k]!;
      l[i * n + j] = i === j ? Math.sqrt(sum) : sum / l[j * n + j]!;
    }
  }
  return l;
}

function solveWith(l: Float64Array, b: Float64Array, n: number): Float64Array {
  const y = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = b[i]!;
    for (let k = 0; k < i; k += 1) sum -= l[i * n + k]! * y[k]!;
    y[i] = sum / l[i * n + i]!;
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i -= 1) {
    let sum = y[i]!;
    for (let k = i + 1; k < n; k += 1) sum -= l[k * n + i]! * x[k]!;
    x[i] = sum / l[i * n + i]!;
  }
  return x;
}

function invertWith(l: Float64Array, n: number): Float64Array {
  const inverse = new Float64Array(n * n);
  for (let column = 0; column < n; column += 1) {
    const unit = new Float64Array(n);
    unit[column] = 1;
    const x = solveWith(l, unit, n);
    for (let row = 0; row < n; row += 1) inverse[row * n + column] = x[row]!;
  }
  return inverse;
}

/** standard normal CDF via erf (Abramowitz and Stegun 7.1.26, error under 1.5e-7) */
function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** for tests: the log posterior and its gradient at a point, to check the fit is the mode */
export function probe(games: readonly Rated[], votes: readonly Vote[], mean: Float64Array) {
  const setup = problem(games, votes);
  return { logPosterior: logPosterior(setup, mean), gradient: derivatives(setup, mean).gradient };
}
