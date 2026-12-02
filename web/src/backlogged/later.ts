// "later" in the unrated queue keeps a game out of it for a week on this browser
const laterKey = 'backlogged.unrated.later';
const week = 7 * 24 * 3600 * 1000;

export function laterIds(): Set<number> {
  try {
    const stored = JSON.parse(localStorage.getItem(laterKey) ?? '{}') as Record<string, number>;
    return new Set(Object.entries(stored).filter(([, until]) => until > Date.now()).map(([id]) => Number(id)));
  } catch {
    return new Set();
  }
}

export function putOff(id: number) {
  try {
    const stored = JSON.parse(localStorage.getItem(laterKey) ?? '{}') as Record<string, number>;
    const kept = Object.fromEntries(Object.entries(stored).filter(([, until]) => until > Date.now()));
    localStorage.setItem(laterKey, JSON.stringify({ ...kept, [id]: Date.now() + week }));
  } catch {
    // private mode: later lasts for this visit only
  }
}
