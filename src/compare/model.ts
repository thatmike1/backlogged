/**
 * Compare's rating model, all of it. docs/compare-model.md explains the choices; this file is meant to be read
 * on its own.
 *
 * every rated game i has a strength s_i measured in rating points. its 1-10 rating r_i is a soft anchor:
 *   prior        s_i ~ Normal(r_i, TAU^2)
 * a vote between i and j sees only d = BETA * (s_i - s_j), through the Davidson tie extension of Bradley-Terry:
 *   P(i better) = e^(d/2) / Z    P(j better) = e^(-d/2) / Z    P(about equal) = NU / Z
 *   Z = e^(d/2) + e^(-d/2) + NU
 * the fit is the posterior mode (MAP), found with Newton's method; the log posterior is concave, so it converges.
 * the calibrated score is s_i itself, clamped to 1-10: a game nobody voted on keeps its rating, and the worst game
 * keeps its own rating instead of becoming a 1.
 */

/** logit per rating point: among decided votes, a game one point higher wins e^BETA : 1, about 73% */
export const BETA = 1;
/** prior sd in rating points: how far votes may move a game before they need to be many and consistent */
export const TAU = 0.5;
/** Davidson tie weight: two games of equal strength come out "about equal" NU / (2 + NU) of the time, a third */
export const NU = 1;

export type Outcome = "left" | "right" | "equal";
export type Vote = { left: number; right: number; outcome: Outcome };
export type Rated = { id: number; rating: number };
export type Fit = {
  ids: number[];
  /** posterior mode of each strength, in rating points */
  mean: Float64Array;
  /** posterior covariance (inverse Hessian at the mode), row-major n x n */
  covariance: Float64Array;
};
export type Standing = { id: number; rating: number; strength: number; sd: number; votes: number };

/** the vote's log-likelihood terms as a function of d: slope y - g(d) and curvature g'(d) */
function voteTerms(d: number, outcome: Outcome) {
  const half = d / 2;
  const z = Math.exp(half) + Math.exp(-half) + NU;
  // y is d/dd of the numerator's log: +1/2 for a win, -1/2 for a loss, 0 for a tie
  const y = outcome === "left" ? 0.5 : outcome === "right" ? -0.5 : 0;
  const g = Math.sinh(half) / z;
  const curvature = (1 + (NU / 2) * Math.cosh(half)) / (z * z);
  return { slope: y - g, curvature };
}

export function fit(games: readonly Rated[], votes: readonly Vote[]): Fit {
  const n = games.length;
  const ids = games.map(({ id }) => id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const prior = Float64Array.from(games, ({ rating }) => rating);
  const precision = 1 / TAU ** 2;
  const pairs = votes.flatMap(({ left, right, outcome }) => {
    const i = index.get(left);
    const j = index.get(right);
    return i === undefined || j === undefined || i === j ? [] : [{ i, j, outcome }];
  });
  const mean = Float64Array.from(prior);
  let hessian = new Float64Array(n * n);

  for (let iteration = 0; iteration < 50; iteration += 1) {
    // gradient and negative Hessian of the log posterior
    const gradient = new Float64Array(n);
    hessian = new Float64Array(n * n);
    for (let i = 0; i < n; i += 1) {
      gradient[i] = -precision * (mean[i]! - prior[i]!);
      hessian[i * n + i] = precision;
    }
    for (const { i, j, outcome } of pairs) {
      const { slope, curvature } = voteTerms(BETA * (mean[i]! - mean[j]!), outcome);
      gradient[i]! += BETA * slope;
      gradient[j]! -= BETA * slope;
      const c = BETA * BETA * curvature;
      hessian[i * n + i]! += c;
      hessian[j * n + j]! += c;
      hessian[i * n + j]! -= c;
      hessian[j * n + i]! -= c;
    }
    const step = solve(hessian, gradient, n);
    let largest = 0;
    for (let i = 0; i < n; i += 1) {
      mean[i]! += step[i]!;
      largest = Math.max(largest, Math.abs(step[i]!));
    }
    if (largest < 1e-10) break;
  }
  return { ids, mean, covariance: invert(hessian, n) };
}

export function standings(games: readonly Rated[], votes: readonly Vote[]): Standing[] {
  const { mean, covariance } = fit(games, votes);
  const n = games.length;
  const counts = new Map<number, number>();
  for (const { left, right } of votes) {
    counts.set(left, (counts.get(left) ?? 0) + 1);
    counts.set(right, (counts.get(right) ?? 0) + 1);
  }
  return games.map(({ id, rating }, i) => ({
    id, rating, strength: mean[i]!, sd: Math.sqrt(covariance[i * n + i]!), votes: counts.get(id) ?? 0,
  })).sort((a, b) => b.strength - a.strength || b.rating - a.rating || a.id - b.id);
}

/** the score shown on the 1-10 scale, to one decimal */
export const calibrated = (strength: number) => Math.round(Math.min(10, Math.max(1, strength)) * 10) / 10;

/**
 * the next matchup: the pair whose current order is most likely wrong, P = Phi(-|mean_i - mean_j| / sd(s_i - s_j)),
 * using the full posterior covariance. a pair already compared k times counts 1 / (1 + 2k), a skipped pair is never
 * offered again, and `avoid` (the pair just answered) is left out. `random` breaks ties between equally open pairs,
 * which matters at the start, when every pair with the same rating scores exactly 0.5. left and right are shuffled.
 */
export function nextPair(
  model: Fit,
  history: readonly { left: number; right: number; outcome: Outcome | "skip" }[],
  random: () => number,
  avoid?: readonly [number, number],
): [number, number] | null {
  const { ids, mean, covariance } = model;
  const n = ids.length;
  const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const asked = new Map<string, number>();
  const skipped = new Set<string>();
  for (const { left, right, outcome } of history) {
    if (outcome === "skip") skipped.add(key(left, right));
    else asked.set(key(left, right), (asked.get(key(left, right)) ?? 0) + 1);
  }
  const avoided = avoid && key(avoid[0], avoid[1]);
  let best: { pair: [number, number]; value: number } | undefined;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const pair = key(ids[i]!, ids[j]!);
      if (pair === avoided || skipped.has(pair)) continue;
      const variance = covariance[i * n + i]! + covariance[j * n + j]! - 2 * covariance[i * n + j]!;
      const wrongOrder = normalCdf(-Math.abs(mean[i]! - mean[j]!) / Math.sqrt(Math.max(variance, 1e-12)));
      const value = wrongOrder / (1 + 2 * (asked.get(pair) ?? 0)) + random() * 1e-6;
      if (!best || value > best.value) best = { pair: [ids[i]!, ids[j]!], value };
    }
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

function solve(a: Float64Array, b: Float64Array, n: number): Float64Array {
  return solveWith(cholesky(a, n), b, n);
}

function invert(a: Float64Array, n: number): Float64Array {
  const l = cholesky(a, n);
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
