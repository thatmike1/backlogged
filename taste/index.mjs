import { FAVORITE_RATING, NEUTRAL_RATING, RATING_MAX, RATING_MIN } from '../src/scale.mjs';

const NAMED_FIELDS = {
  genres: 0.23,
  themes: 0.17,
  keywords: 0.21,
  playerPerspectives: 0.08,
  gameModes: 0.07,
  companies: 0.10,
  franchises: 0.22,
};
const TEXT_WEIGHT = 0.55;
const PRIOR_WEIGHT = 0.30;
const STOP_WORDS = new Set((
  'about after also been before being both can could each first from game games have into like more most much ' +
  'must only other over play player players same some such than that their them then there these they this those ' +
  'through under very what when where which while will with world would your'
).split(' '));

const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const canonicalId = game => game?.igdbId ?? game?.id;
const isId = id => Number.isSafeInteger(id) && id > 0;
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

function namedValues(...lists) {
  const names = new Map();
  for (const value of lists.flatMap(list => Array.isArray(list) ? list : [])) {
    const rawName = typeof value === 'string' ? value : value?.name;
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (name) names.set(name.normalize('NFKC').toLowerCase(), name);
  }
  return names;
}

function publicWords(game) {
  const words = new Set();
  for (const value of [game.summary, game.storyline]) {
    const text = typeof value === 'string' ? value.slice(0, 8000).normalize('NFKC').toLowerCase() : '';
    for (const [word] of text.matchAll(/\p{L}{4,}/gu)) {
      if (!STOP_WORDS.has(word)) words.add(word);
    }
  }
  return words;
}

function yearOf(game) {
  const year = game.year ?? (Number.isFinite(game.releaseDate) && game.releaseDate !== 0
    ? new Date(game.releaseDate * 1000).getUTCFullYear()
    : null);
  return Number.isInteger(year) && year >= 1950 && year <= 2200 ? year : null;
}

function describe(game) {
  const named = Object.fromEntries(Object.keys(NAMED_FIELDS).map(kind => [kind, namedValues(game[kind])]));
  named.companies = namedValues(game.companies, game.developers);
  return {
    named,
    words: publicWords(game),
    year: yearOf(game),
  };
}

function signalOf(status, userRating, progress) {
  // drifting off is neutral: a drifted game filed as dropped counts like a played one, by its rating alone
  if (status === 'dropped' && progress === 'drifted') status = 'played';
  const rating = Number.isFinite(userRating) && userRating >= RATING_MIN && userRating <= RATING_MAX ? userRating : null;
  switch (status) {
    case 'played':
    case 'playing':
      return rating === null ? null : { rating, value: clamp((rating - NEUTRAL_RATING) / 2.5, -1.2, 1), weight: 1 };
    case 'dropped': {
      const value = rating === null ? -0.75 : clamp((rating - NEUTRAL_RATING) / 2.5, -1.2, 1);
      return { rating, value: Math.min(-0.15, value), weight: 0.85 };
    }
    case 'skipped':
      return { rating: null, value: -0.65, weight: 0.55 };
    case 'backlog':
    case 'wishlist':
    case 'wanted':
      return { rating: null, value: 0.45, weight: 0.35 };
    default:
      return null;
  }
}

function addDocument(frequency, keys) {
  for (const key of keys) frequency.set(key, (frequency.get(key) ?? 0) + 1);
}

function namedMass(key, frequency, size) {
  return Math.min(1, Math.log1p(size / ((frequency.get(key) ?? 0) + 1)) / 2.5);
}

function prepare(description, model) {
  const named = {};
  for (const [kind, values] of Object.entries(description.named)) {
    const terms = new Map();
    for (const key of values.keys()) {
      terms.set(key, namedMass(key, model.namedFrequency[kind], model.size));
    }
    named[kind] = terms;
  }

  const words = new Map();
  let lengthSquared = 0;
  for (const word of description.words) {
    const count = model.wordFrequency.get(word) ?? 0;
    // ignore terms seen in fewer than two training documents and downweight common terms
    if (count < 2) continue;
    const weight = Math.log((model.size + 1) / (count + 1)) + 1;
    words.set(word, weight);
    lengthSquared += weight ** 2;
  }
  return { ...description, named, words, wordLength: Math.sqrt(lengthSquared) };
}

function similarity(a, b) {
  let named = 0;
  for (const [kind, mix] of Object.entries(NAMED_FIELDS)) {
    const first = a.named[kind];
    const second = b.named[kind];
    if (!first.size || !second.size) continue;
    let shared = 0;
    for (const [key, mass] of first) {
      if (second.has(key)) shared += mass;
    }
    named += mix * shared / Math.sqrt(first.size * second.size);
  }

  let text = 0;
  if (a.wordLength && b.wordLength) {
    const [small, large] = a.words.size <= b.words.size ? [a.words, b.words] : [b.words, a.words];
    for (const [word, weight] of small) text += weight * (large.get(word) ?? 0);
    text /= a.wordLength * b.wordLength;
  }
  const content = named + TEXT_WEIGHT * text;
  const era = a.year === null || b.year === null ? 0 : Math.max(0, 1 - Math.abs(a.year - b.year) / 12);
  return Math.min(1, content * (1 + era * 0.12));
}

export function fitTaste(library) {
  const rows = new Map();
  for (const row of library) {
    const id = canonicalId(row.game);
    if (isId(id)) rows.set(id, row);
  }

  const namedFrequency = Object.fromEntries(Object.keys(NAMED_FIELDS).map(kind => [kind, new Map()]));
  const wordFrequency = new Map();
  const examples = [];
  for (const [id, row] of [...rows].sort(([a], [b]) => a - b)) {
    const signal = signalOf(row.status, row.userRating, row.progress);
    if (signal === null) continue;
    const description = describe(row.game);
    for (const [kind, names] of Object.entries(description.named)) addDocument(namedFrequency[kind], names.keys());
    addDocument(wordFrequency, description.words);
    examples.push({ id, name: row.game.name, signal, description });
  }
  const model = { libraryIds: new Set(rows.keys()), size: examples.length, namedFrequency, wordFrequency };
  return {
    ...model,
    examples: examples.map(({ description, ...example }) => ({ ...example, features: prepare(description, model) })),
  };
}

function adjustedRating(rating, count, priorCount) {
  if (!Number.isFinite(rating) || rating <= 0 || rating > 100) return null;
  if (!Number.isFinite(count) || count <= 0) return null;
  return (rating - 70) / 30 * (count / (count + priorCount));
}

export function qualityPrior(game) {
  const critic = adjustedRating(game.criticRating, game.criticRatingCount, 8);
  const community = adjustedRating(game.communityRating, game.communityRatingCount, 80);
  const combined = adjustedRating(game.rating, game.ratingCount, 80);
  if (critic !== null && community !== null) return 0.55 * critic + 0.45 * community;
  return critic ?? community ?? combined ?? 0;
}

const reasonPhrases = {
  genres: 'Genre',
  themes: 'Theme',
  keywords: 'Keyword',
  playerPerspectives: 'Perspective',
  gameModes: 'Mode',
  companies: 'Company',
  franchises: 'Franchise',
};

function explain(description, features, matches, caution = false) {
  const options = [];
  for (const { example, similarity: shared } of matches) {
    const { id, name, signal } = example;
    const strengthSign = caution ? -signal.value : signal.value;
    if (signal.rating === null || (caution ? signal.rating >= NEUTRAL_RATING : signal.rating < FAVORITE_RATING) || strengthSign <= 0 || !name || shared <= 0) continue;
    for (const [kind, mix] of Object.entries(NAMED_FIELDS)) {
      const terms = features.named[kind];
      const other = example.features.named[kind];
      for (const [key, mass] of terms) {
        if (!other.has(key)) continue;
        const feature = description.named[kind].get(key);
        const specificity = kind === 'franchises' ? 1.5 : kind === 'companies' ? 1.35 : 1;
        const strength = specificity * mix * mass / Math.sqrt(terms.size * other.size) * strengthSign * shared;
        options.push({ key, strength, reason: {
          text: `${reasonPhrases[kind]}: ${feature}, shared with ${name} (your rating: ${signal.rating}/10)`,
          kind,
          feature,
          source: { id, name, rating: signal.rating },
        } });
      }
    }
  }

  options.sort((a, b) => b.strength - a.strength || a.reason.source.id - b.reason.source.id || compareText(a.key, b.key));
  const reasons = [];
  const seen = new Set();
  const sources = new Set();
  for (const { key, reason } of options) {
    const featureKey = `${reason.kind}:${key}`;
    if (seen.has(featureKey) || sources.has(reason.source.id)) continue;
    seen.add(featureKey);
    sources.add(reason.source.id);
    reasons.push(reason);
    if (reasons.length === 2) break;
  }
  return reasons;
}

function scoreGame(model, game) {
  const description = describe(game);
  const features = prepare(description, model);
  const matches = [];
  let support = 0;
  let weightedTaste = 0;
  let totalSignal = 0;
  let matchingGames = 0;
  for (const example of model.examples) {
    const shared = similarity(features, example.features);
    if (shared <= 0) continue;
    const weight = shared ** 2 * example.signal.weight;
    support += weight;
    const signal = weight * example.signal.value;
    weightedTaste += signal;
    totalSignal += Math.abs(signal);
    if (shared >= 0.2 && weight >= 0.03 && signal !== 0) matchingGames += 1;
    matches.push({ example, similarity: shared });
  }

  const tasteScore = weightedTaste / (support + 0.30);
  const qualityScore = qualityPrior(game);
  const agreement = totalSignal ? Math.abs(weightedTaste) / totalSignal : 0;
  return {
    features,
    result: {
      id: canonicalId(game),
      game,
      score: tasteScore + PRIOR_WEIGHT * qualityScore,
      tasteScore,
      qualityScore,
      confidence: matchingGames >= 3 && support >= 0.30 && agreement >= 0.30 ? 'moderate' : 'low',
      evidence: { matchingGames, support, agreement },
    },
    explain: caution => explain(description, features, matches, caution),
  };
}

function seriesTitle(name) {
  return typeof name === 'string' ? name.normalize('NFKC').toLowerCase().split(':')[0].trim()
    .replace(/(?: part)? (?:[1-9]|10|i|ii|iii|iv|v|vi|vii|viii|ix|x)$/, '') : '';
}

export function rankGames(model, candidates, { limit = 5, excludeIds = [], maxPerFranchise = Infinity, freshFranchisesFirst = 0, includeCautions = false } = {}) {
  const seen = new Set([...model.libraryIds, ...excludeIds]);
  const scored = [];
  for (const game of candidates) {
    const id = canonicalId(game);
    if (!isId(id) || seen.has(id)) continue;
    seen.add(id);
    scored.push(scoreGame(model, game));
  }
  scored.sort((a, b) => b.result.score - a.result.score || a.result.id - b.result.id);
  const count = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : scored.length;
  const head = [];
  const used = new Set();
  const franchiseCount = new Map();
  function fill(upTo, cap) {
    for (const entry of scored) {
      if (head.length === upTo) break;
      if (used.has(entry.result.id)) continue;
      const franchises = [...entry.features.named.franchises.keys()];
      if (franchises.some(name => (franchiseCount.get(name) ?? 0) >= cap)) continue;
      for (const name of franchises) franchiseCount.set(name, (franchiseCount.get(name) ?? 0) + 1);
      head.push(entry);
      used.add(entry.result.id);
    }
  }
  fill(Math.min(count, Math.max(0, Math.floor(freshFranchisesFirst))), Math.min(1, maxPerFranchise));
  fill(count, maxPerFranchise);

  let wildcard = null;
  let best = -Infinity;
  const remaining = scored.filter(entry => !used.has(entry.result.id));
  const familiarFranchises = new Set(franchiseCount.keys());
  const familiarSeriesTitles = new Set(head.map(entry => seriesTitle(entry.result.game.name)).filter(Boolean));
  if (Number.isFinite(maxPerFranchise)) {
    for (const example of model.examples) {
      if (example.signal.rating < FAVORITE_RATING || example.signal.value <= 0) continue;
      for (const name of example.features.named.franchises.keys()) familiarFranchises.add(name);
      const title = seriesTitle(example.name);
      if (title) familiarSeriesTitles.add(title);
    }
  }
  const otherFranchises = Number.isFinite(maxPerFranchise) ? remaining.filter(entry => !familiarSeriesTitles.has(seriesTitle(entry.result.game.name))
    && [...entry.features.named.franchises.keys()].every(name => !familiarFranchises.has(name))) : [];
  for (const candidate of (otherFranchises.length ? otherFranchises : remaining).slice(0, 24)) {
    const nearest = head.reduce((max, pick) => Math.max(max, similarity(candidate.features, pick.features)), 0);
    const value = candidate.result.score - 0.45 * nearest;
    if (value > best) {
      best = value;
      wildcard = candidate;
    }
  }

  const present = entry => ({
    ...entry.result,
    reasons: entry.explain(false),
    ...(includeCautions && { cautions: entry.result.tasteScore < 0 ? entry.explain(true) : [] }),
  });
  return { ranked: head.map(present), wildcard: wildcard ? present(wildcard) : null };
}
