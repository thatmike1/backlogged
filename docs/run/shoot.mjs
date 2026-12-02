import { deepStrictEqual } from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values } = parseArgs({ options: {
  label: { type: 'string', default: 'app' },
  'shelf-scale': { type: 'string' },
  url: { type: 'string', default: 'http://127.0.0.1:1370' },
} });
if (!/^[a-z0-9-]+$/.test(values.label)) throw new Error('Use a lowercase screenshot label.');
const base = new URL(values.url);
if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1') throw new Error('Use the loopback app address.');

async function action(name, input) {
  const response = await fetch(new URL(`/api/actions/${name}`, base), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(`Could not read ${name}: HTTP ${response.status}`);
  return (await response.json()).result;
}

// public evidence may only show the original seed's shelf and notes.
const seed = new DatabaseSync(new URL('../../backlogged.db', import.meta.url), { readOnly: true });
const published = seed.prepare(`SELECT game.igdb_id AS igdbId, entry.status, entry.user_rating AS userRating,
  entry.notes, entry.hours_played AS hoursPlayed FROM library entry JOIN games game ON game.id = entry.game_id
  ORDER BY game.igdb_id`).all().map(row => ({ ...row }));
seed.close();
const library = await action('library.list', {});
const visible = library.map(({ game, status, userRating, notes, hoursPlayed }) => ({
  igdbId: game.igdbId, status, userRating, notes, hoursPlayed,
})).sort((a, b) => a.igdbId - b.igdbId);
try { deepStrictEqual(visible, published); }
catch { throw new Error('Public screenshot capture requires a server running the published seed labels.'); }

if (!values['shelf-scale']) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { message } = await action('discovery.get', { limit: 6 });
    if (!message) break;
    await pause(500);
  }
}

const dish = library.find(({ game }) => game.name === 'Dishonored').game.igdbId;
const routes = values['shelf-scale'] ? [['shelf', '/shelf', '.shelf-compact .shelf-covers img']] : [
  ['discover', '/', '.discovery-pick'],
  ['shelf', '/shelf', '.shelf-covers img'],
  ['recall', '/recall', '.recall-card'],
  ['game', `/game/${dish}`, '.game-page-fit ul'],
];
const destination = new URL('./shots/', import.meta.url);
await mkdir(destination, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  const page = await browser.newPage();
  if (values['shelf-scale']) {
    const count = Number(values['shelf-scale']);
    if (!Number.isSafeInteger(count) || count < 500 || count > 900) throw new Error('Use 500–900 games for the scale fixture.');
    const covers = library.filter(({ game }) => game.coverUrl);
    const fixture = Array.from({ length: count - library.length }, (_, index) => ({
      ...covers[index % covers.length], id: 100_000 + index, status: 'played',
      userRating: [10, 9.5, 8, 7.5, 6][index % 5], notes: index % 8 ? null : 'synthetic shelf note', hoursPlayed: null,
      game: { ...covers[index % covers.length].game, igdbId: 100_000_000 + index,
        name: `Fixture game ${String(index + 1).padStart(3, '0')}` },
    }));
    await page.route('**/api/actions/library.list', route => route.fulfill({ json: { result: [...library, ...fixture] } }));
  }
  for (const [width, height] of [[2560, 1440], [1600, 1000], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const [name, path, ready] of routes) {
      await page.goto(new URL(path, base).href);
      await page.locator(ready).first().waitFor({ state: 'visible', timeout: 15_000 });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].filter(image => {
          const box = image.getBoundingClientRect();
          return box.top < innerHeight && box.bottom > 0 && box.left < innerWidth && box.right > 0;
        }).map(image => image.decode().catch(() => undefined)));
      });
      const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      if (pageWidth > width) throw new Error(`${name} overflows at ${width}px by ${pageWidth - width}px.`);
      const file = new URL(`${values.label}-${name}-${width}.png`, destination);
      await page.screenshot({ path: file.pathname, animations: 'disabled' });
      console.log(`${name} ${width}px`);
    }
  }
} finally {
  await browser.close();
}
