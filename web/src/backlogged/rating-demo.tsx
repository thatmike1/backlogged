// dev-only page at /dev/rating-panel: every state of the rating panel, inline and in the popover, against a fake shelf
import { useRef, useState } from 'react';
import type { Game } from './api';
import type { RatingChanges, RatingEntry } from './rating-panel';
import { RatingPanel } from './rating-panel';
import { RatingPanelHost, useRatingPanel, type RatingPanelOptions } from './rating-popover';
import './rating-demo.css';

const cover = (id: string) => `https://images.igdb.com/igdb/image/upload/t_cover_big/${id}.jpg`;
const game = (igdbId: number, name: string, year: number, coverId: string | null): Game => ({
  igdbId, name, coverUrl: coverId && cover(coverId), releaseDate: Date.UTC(year, 5, 1) / 1000,
  summary: null, genres: [], themes: [], platforms: [], similarGames: [],
});

const games = {
  fresh: game(119273, 'Shadows of Doubt', 2024, 'co5bat'),
  nine: game(1942, 'The Witcher 3: Wild Hunt', 2015, 'coaarl'),
  offGrid: game(434, 'Red Dead Redemption', 2010, 'co2lcv'),
  vibe: game(14593, 'Hollow Knight', 2017, 'cobfzp'),
  long: game(990001, 'The Legend of Heroes: Trails of Cold Steel IV – The End of Saga, Deluxe Ultimate Anniversary Edition Supercalifragilisticexpialidociousandthensomemorewithoutanyspaces', 2021, null),
  note: game(26472, 'Disco Elysium', 2019, 'co1sfj'),
  recall: game(9630, 'Fallout 4', 2015, 'co1yc6'),
  fails: game(17447, 'Titanfall 2', 2016, 'fhbeilnghyhhmjqhinqa'),
  playedIt: game(990002, 'Hitman: Blood Money', 2006, null),
};

const longNote = 'Played it the first time on a laptop that could barely run it, then again on the desktop with everything turned up. '
  + 'The writing is the best I have read in a game, full stop: every skill talks to you like a person in your head, and failing a check is often more fun than passing it. '
  + 'Dropped it the first run somewhere in day four because the pace slowed, came back a year later and finished it in a weekend.\n\n'
  + 'Would love a second run as a full physical build. Kim Kitsuragi is the best companion ever written. https://www.example.com/an/unbreakable/link/that/keeps/going/and/going/without/a/single/space/anywhere/in/it';

type DemoEntry = RatingEntry & { game: Game };
const startEntries: DemoEntry[] = [
  { game: games.nine, status: 'played', userRating: 9, notes: 'The canon. Blood and Wine alone.', hoursPlayed: 160, progress: 'replayed' },
  { game: games.offGrid, status: 'played', userRating: 8.75, notes: null, hoursPlayed: null, progress: 'finished' },
  { game: games.vibe, status: 'wishlist', userRating: 7.5, notes: null, hoursPlayed: null, progress: null },
  { game: games.note, status: 'played', userRating: 10, notes: longNote, hoursPlayed: 42.5, progress: 'finished' },
  { game: games.recall, status: 'played', userRating: null, notes: 'bethesda open world goodness', hoursPlayed: null, progress: null },
  { game: games.fails, status: 'played', userRating: 8, notes: null, hoursPlayed: 12, progress: null },
];

interface LogLine { at: string; text: string; failed?: boolean }

export default function RatingDemo() {
  const [entries, setEntries] = useState(startEntries);
  const [log, setLog] = useState<LogLine[]>([]);
  const write = (text: string, failed?: boolean) =>
    setLog(lines => [{ at: new Date().toLocaleTimeString(), text, failed }, ...lines].slice(0, 30));

  async function change(target: Game, fields: RatingChanges) {
    write(`save ${target.name}: ${JSON.stringify(fields)}`);
    await new Promise(resolve => setTimeout(resolve, 450));
    if (target.igdbId === games.fails.igdbId) {
      write(`failed ${target.name} (on purpose)`, true);
      return false;
    }
    setEntries(current => {
      const index = current.findIndex(item => item.game.igdbId === target.igdbId);
      const before = index >= 0 ? current[index] : { game: target, status: 'backlog' as const, userRating: null, notes: null, hoursPlayed: null, progress: null };
      const next = { ...before, ...fields };
      return index >= 0 ? current.map((item, at) => at === index ? next : item) : [...current, next];
    });
    write(`saved ${target.name}`);
    return true;
  }

  return (
    <RatingPanelHost entries={entries} change={change}>
      <main id="main-content" className="rating-demo">
        <header className="rating-demo-head">
          <h1>Rating panel</h1>
          <p>Dev only. Saves go to a fake shelf on this page, resolve after 450 ms, and Titanfall 2 always fails.</p>
          <button type="button" className="press-button" onClick={() => { setEntries(startEntries); setLog([]); }}>Reset the fake shelf</button>
        </header>
        <div className="rating-demo-grid">
          <section className="rating-demo-section">
            <h2>Popover</h2>
            <Openers entries={entries} />
            <h2>Log</h2>
            <ol className="rating-demo-log" aria-live="polite">
              {log.map((line, index) => <li key={log.length - index} data-failed={line.failed || undefined}><time>{line.at}</time> {line.text}</li>)}
              {!log.length && <li>Nothing saved yet.</li>}
            </ol>
          </section>
          <section className="rating-demo-section rating-demo-inline">
            <h2>Inline, as on Recall’s deck</h2>
            <p className="rating-demo-note">Digits and <kbd>.</kbd> work from anywhere on the page here, unless a popover is open or you are typing.</p>
            <InlineDeck entries={entries} change={change} write={write} />
          </section>
        </div>
        <Corners />
      </main>
    </RatingPanelHost>
  );
}

function Openers({ entries }: { entries: DemoEntry[] }) {
  const panel = useRatingPanel();
  const rows: { label: string; game: Game; options?: RatingPanelOptions }[] = [
    { label: 'Unrated new game', game: games.fresh },
    { label: 'Rated 9', game: games.nine },
    { label: 'The 8.75', game: games.offGrid },
    { label: 'Vibe rating (wishlist, 7.5)', game: games.vibe },
    { label: 'Long title, not on the shelf', game: games.long },
    { label: 'Long note', game: games.note, options: { focus: 'notes' } },
    { label: 'Discover’s “Played it”', game: games.playedIt, options: { initial: { status: 'played' } } },
    { label: 'With Recall’s extras', game: games.recall, options: { extras: panelApi => <RecallExtras save={panelApi.save} /> } },
    { label: 'Save fails', game: games.fails },
  ];
  return (
    <ul className="rating-demo-openers">
      {rows.map(row => {
        const entry = entries.find(item => item.game.igdbId === row.game.igdbId);
        return (
          <li key={row.label}>
            <button type="button" className="rating-demo-opener" onClick={event => panel.open(row.game, event.currentTarget, row.options)}>
              {row.game.coverUrl ? <img src={row.game.coverUrl} alt="" /> : <span className="rating-demo-blank" />}
              <span><strong>{row.label}</strong><small>{row.game.name}</small></span>
              <span className="rating-demo-score">{entry?.userRating ?? '–'}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function RecallExtras({ save, onAnswer }: { save: (extra?: RatingChanges) => Promise<boolean>; onAnswer?: (text: string) => void }) {
  return <>
    <button type="button" className="press-button" onClick={() => void save({ status: 'skipped' })}>Not for me</button>
    <button type="button" className="press-button" onClick={() => void save({ status: 'wishlist' })}>Add to wishlist</button>
    <button type="button" className="press-button" onClick={() => onAnswer?.('haven’t played')}>Haven’t played</button>
    <button type="button" className="press-button" onClick={() => onAnswer?.('later')}>Later</button>
  </>;
}

const deck = [games.recall, games.fresh, games.offGrid, games.vibe];

function InlineDeck({ entries, change, write }: { entries: DemoEntry[]; change: (game: Game, fields: RatingChanges) => Promise<boolean>; write: (text: string) => void }) {
  const [index, setIndex] = useState(0);
  const turn = useRef(0);
  const current = deck[index % deck.length];
  const entry = entries.find(item => item.game.igdbId === current.igdbId);
  const next = () => {
    turn.current += 1;
    setIndex(value => value + 1);
  };
  return (
    <div className="rating-demo-deck">
      {current.coverUrl ? <img className="rating-demo-cover" src={current.coverUrl} alt="" /> : <span className="rating-demo-cover rating-demo-blank" />}
      <RatingPanel
        key={`${current.igdbId}-${turn.current}`}
        game={current}
        entry={entry}
        shortcuts="page"
        onSave={async fields => {
          const saved = await change(current, fields);
          if (saved) next();
          return saved;
        }}
        onCancel={() => write(`cancel on ${current.name} (Recall would reset or skip)`)}
        extras={panelApi => <RecallExtras save={panelApi.save} onAnswer={text => { write(`${text}: ${current.name}`); next(); }} />}
      />
    </div>
  );
}

/** openers in the four corners, to see the popover flip and shift */
function Corners() {
  const panel = useRatingPanel();
  return <>
    {(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const).map(corner => (
      <button key={corner} type="button" className={`press-button rating-demo-corner rating-demo-${corner}`} onClick={event => panel.open(games.nine, event.currentTarget)}>
        {corner}
      </button>
    ))}
  </>;
}
