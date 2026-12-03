// the rating scale and the shelf's words, in one place for the server, the taste model and the page.
// every stored rating moved down one point on 2 Dec 2026 (see the rating shift in src/db): the old 10s are 9s,
// and a 10 is kept for a game that earns it afterwards. anything that reads a rating as "liked" or names a tier
// takes it from here, so the scale can never be half-moved again.

export const RATING_MIN = 1;
export const RATING_MAX = 10;
export const RATING_STEP = 0.5;

/** shelf tiers from the top down; `floor` is the lowest rating in the tier */
export const tiers = [
  { key: 'ten', score: '10', floor: 10, label: 'Would replay' },
  { key: 'nine', score: '9', floor: 9, label: 'The canon' },
  { key: 'eight', score: '8', floor: 8, label: 'Loved it' },
  { key: 'seven', score: '7', floor: 7, label: 'Really good' },
  { key: 'six', score: '6', floor: 6, label: 'Solid' },
  { key: 'low', score: '5', floor: RATING_MIN, label: 'And below' },
];

export function tierFor(rating) {
  return tiers.find(tier => rating >= tier.floor) ?? tiers[tiers.length - 1];
}

/** a played game rated here neither counts for his taste nor against it (7.5 on the old scale) */
export const NEUTRAL_RATING = 6.5;
/** from here up a rated game is a favourite: a reason for picks and an anchor for discovery (8 on the old scale) */
export const FAVORITE_RATING = 7;
/** from here up a game is in the canon, which leads Discover (10 on the old scale) */
export const CANON_RATING = 9;
/** the taste eval's favourites to find: played games rated here or higher, the "Loved it" tier up (9 on the old scale) */
export const LOVED_RATING = 8;
/** the taste eval's misses: played or dropped games rated here or lower (6 on the old scale) */
export const LOW_RATING = 5;

export const statuses = ['backlog', 'playing', 'played', 'dropped', 'wishlist', 'skipped'];

/** one name per status, used everywhere a status is shown */
export const statusLabel = {
  backlog: 'Backlog',
  playing: 'Playing',
  played: 'Played',
  dropped: 'Dropped',
  wishlist: 'Wishlist',
  skipped: 'Not for me',
};

/** what each status means, for a tooltip or a line under the control */
export const statusHint = {
  backlog: 'You have it and haven’t played it yet',
  playing: 'You’re on it now',
  played: 'You played it',
  dropped: 'You stopped playing it',
  wishlist: 'You want it and don’t have it yet',
  skipped: 'Not interested, so Discover stops suggesting it',
};

/** the button that puts a game into a status, where that is an action of its own */
export const statusAction = {
  wishlist: 'Add to wishlist',
  skipped: 'Not for me',
  backlog: 'Add to backlog',
};

/** statuses that mean he played at least some of it, so a rating is a played rating */
export const playedStatuses = ['played', 'playing', 'dropped'];
export const hasPlayed = status => playedStatuses.includes(status);

/** a vibe rating: a score on a game he has not played */
export const isVibeRating = ({ status, userRating }) => userRating != null && !hasPlayed(status);

/** how far he got, its own field beside status; null when he hasn't said */
export const progressSteps = ['tried', 'abandoned', 'drifted', 'finished', 'replayed'];

export const progressLabel = {
  tried: 'Tried it',
  abandoned: 'Dropped it',
  drifted: 'Drifted off',
  finished: 'Finished',
  replayed: 'Finished more than once',
};

export const progressHint = {
  tried: 'Played a little',
  abandoned: 'Stopped because it wasn’t fun',
  drifted: 'Stopped for no real reason, would go back; stays in Played',
  finished: 'Saw it through',
  replayed: 'The highest praise',
};

/**
 * the status that goes with a step, given the status the game has now. drifting off is not dropping: he would
 * happily go back, so it files the game as played, where the taste model reads only its rating (3 Dec 2026)
 */
export function statusForProgress(progress, status) {
  if (progress === 'abandoned') return 'dropped';
  if (progress === 'drifted' || progress === 'finished' || progress === 'replayed') return 'played';
  return status && hasPlayed(status) ? status : 'played';
}
