/**
 * simulated Compare sessions, to measure a change to src/compare/model.ts before shipping it.
 *
 *   BACKLOGGED_DB=data/live/work.db npm run sim:compare [-- --runs 40 --seed 1]
 *
 * every run is seeded. the simulated Mike is the same for two versions on the same --seed and --runs, and the
 * picker's tie-break stream restarts from the same seed every question, so the comparison is paired (common random
 * numbers). that narrows the noise without removing it: once two versions pick differently their sessions diverge,
 * so rerun on a second seed before trusting a small difference. without BACKLOGGED_DB it uses a synthetic shelf shaped like
 * his (many 10s and 9s, one 9.75).
 */
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { fit, nextPair, standings, type Outcome, type Rated, type Vote } from "../src/compare/model.js";

const { values } = parseArgs({ options: { runs: { type: "string", default: "40" }, seed: { type: "string", default: "1" } } });
const runs = Number(values.runs);
const seed = Number(values.seed);

/** mulberry32: a small seeded generator, enough for simulation */
function stream(start: number) {
  let state = start >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shelf(): Rated[] {
  const path = process.env.BACKLOGGED_DB;
  if (path) {
    const store = new DatabaseSync(path, { readOnly: true });
    return store.prepare(`SELECT g.igdb_id id, l.user_rating rating FROM library l JOIN games g ON g.id = l.game_id
      WHERE l.user_rating IS NOT NULL ORDER BY g.igdb_id`).all() as Rated[];
  }
  const tiers: [number, number][] = [[10, 24], [9.75, 1], [9.5, 6], [9, 12], [8.5, 7], [8, 16], [7.5, 8], [7, 10], [6, 8], [5, 5], [4, 1], [3, 1]];
  let id = 1;
  return tiers.flatMap(([rating, count]) => Array.from({ length: count }, () => ({ id: id++, rating })));
}

type Asked = { left: number; right: number; outcome: Outcome | "skip" };
const decided = (history: Asked[]) => history.filter((v): v is Vote => v.outcome !== "skip");

/** one session: `truth` answers each question, decisively when the true gap is at least 0.2; `picker(asked)` is the tie-break stream for question `asked` */
function session(games: Rated[], truth: Map<number, number>, questions: number, picker: (asked: number) => () => number, after?: (history: Asked[]) => boolean) {
  const history: Asked[] = [];
  for (let asked = 0; asked < questions; asked += 1) {
    const pair = nextPair(fit(games, decided(history)), history, picker(asked));
    if (!pair) break;
    const [left, right] = pair;
    const gap = truth.get(left)! - truth.get(right)!;
    history.push({ left, right, outcome: Math.abs(gap) < 0.2 ? "equal" : gap > 0 ? "left" : "right" });
    if (after?.(history)) break;
  }
  return history;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const games = shelf();
const nines = games.filter(({ rating }) => rating === 9).map(({ id }) => id);
const planted = games.find(({ rating }) => rating === 8.5)?.id;

// 1. a game rated too low: one 8.5 truly a 9.25, every true value offset by up to +-0.15 per run. how many questions
// until it passes the 9s it is truly at least 0.2 above (the ones an honest Mike would not call about equal)
if (planted !== undefined && nines.length) {
  const passed: number[] = [];
  let short = 0;
  for (let run = 0; run < runs; run += 1) {
    const noise = stream(seed * 1000 + run);
    const truth = new Map(games.map(({ id, rating }) => [id, (id === planted ? 9.25 : rating) + (noise() - 0.5) * 0.3]));
    const below = nines.filter((id) => truth.get(planted)! - truth.get(id)! >= 0.2);
    const ahead = (history: Asked[]) => {
      const ranked = standings(games, decided(history));
      const place = ranked.findIndex(({ id }) => id === planted);
      return ranked.every(({ id }, index) => !below.includes(id) || index > place);
    };
    const history = session(games, truth, 150, (asked) => stream(seed * 2000 + run * 100003 + asked), ahead);
    // a run short at 150 counts as slower than every run that passed, so the median is not biased down by dropping it
    if (ahead(history)) passed.push(history.length);
    else { short += 1; passed.push(Infinity); }
  }
  console.log(`underrated 8.5: passes the 9s it truly beats after a median of ${median(passed) === Infinity ? "over 150" : median(passed)} questions (short runs counted as over 150); ${short} of ${runs} runs short at 150`);
}

// 2. a long session: the most times one pair comes up in any 30 questions
{
  const worst: number[] = [];
  for (let run = 0; run < Math.min(runs, 5); run += 1) {
    const noise = stream(seed * 3000 + run);
    const truth = new Map(games.map(({ id, rating }) => [id, rating + (noise() - 0.5) * 0.6]));
    const history = session(games, truth, 1500, (asked) => stream(seed * 4000 + run * 100003 + asked));
    const keys = history.map(({ left, right }) => (left < right ? `${left}:${right}` : `${right}:${left}`));
    let most = 0;
    keys.forEach((pair, at) => { most = Math.max(most, keys.slice(Math.max(0, at - 29), at + 1).filter((k) => k === pair).length); });
    worst.push(most);
  }
  console.log(`long sessions (1,500 questions): at most ${Math.max(...worst)} asks of one pair in any 30 questions`);
}

// 3. small shelves run until nothing is open, with honest answers
for (const [label, ratings, truths] of [
  ["10 down to 5, honest", [10, 9, 8, 7, 6, 5], [10, 9, 8, 7, 6, 5]],
  ["10 down to 5, the 5 truly a 6.5", [10, 9, 8, 7, 6, 5], [10, 9, 8, 7, 6, 6.5]],
  ["three 8s and three 7s, one 7 truly an 8.5", [8, 8, 8, 7, 7, 7], [8, 8, 8, 8.5, 7, 7]],
] as [string, number[], number[]][]) {
  const small = ratings.map((rating, index) => ({ id: index + 1, rating }));
  const history = session(small, new Map(small.map(({ id }, index) => [id, truths[index]!])), 200, (asked) => stream(seed * 5000 + asked));
  console.log(`small shelf, ${label}: ${history.length} questions before nothing is open`);
}
