import {
  forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState,
  type FormEvent, type KeyboardEvent, type ReactNode,
} from 'react';
import {
  hasPlayed, isVibeRating, progressHint, progressLabel, progressSteps, statusForProgress, statusHint, statusLabel, statuses, tierFor,
  type Progress, type Status,
} from '../../../src/scale.mjs';
import { releaseYear, type EntryFields, type Game, type LibraryFields } from './api';
import { GameLink } from './game-link';
import { RatingSlider, formatRating, toggleHalf } from './rating-slider';
import './rating-panel.css';

/** the fields the panel edits: the library's own */
export type RatingFields = LibraryFields;
export type RatingChanges = Partial<RatingFields>;

/** what the panel reads from a shelf entry */
export type RatingEntry = EntryFields;

export type RatingFocus = 'rating' | 'notes';

/** what the extras slot gets, so a quick answer can save the draft along with its own fields */
export interface RatingPanelApi {
  /** the draft as it would save now (status filled in for a game not on the shelf yet) */
  draft: RatingFields;
  /** the fields he changed from the shelf entry as it was when the panel opened */
  changes: RatingChanges;
  busy: boolean;
  /** save the draft's changes merged with `extra`, in one call; extra wins on the same field */
  save: (extra?: RatingChanges) => Promise<boolean>;
}

export interface RatingPanelHandle {
  /** the changes a save would send; null when a field is invalid */
  changes: () => RatingChanges | null;
  save: (extra?: RatingChanges) => Promise<boolean>;
  focus: (field: RatingFocus) => void;
}

export interface RatingPanelProps {
  game: Game;
  /**
   * the game's shelf entry, when it is on the shelf. the panel keeps the entry it opened with as its base: a save
   * sends only the fields he changed from that base, and the base's values are the write guard, so a change made
   * elsewhere meanwhile is never overwritten by a field he did not touch, and one he did touch is refused
   */
  entry?: RatingEntry;
  /** the entry may be behind the server (a panel reopened after a refused save): the next entry that arrives becomes the base */
  stale?: boolean;
  /** starting values over the entry, as if he had already picked them (Discover's "Played it" passes status `played`) */
  initial?: RatingChanges;
  /** which field takes focus on mount; leave unset to focus nothing */
  autoFocus?: RatingFocus;
  /**
   * `focus`: digits and `.` work while focus is in the panel (the popover).
   * `page`: they also work from anywhere on the page outside a text field (Recall's deck).
   */
  shortcuts?: 'focus' | 'page';
  /** `opened` is the base the changes were made against: the entry when the panel opened, or null when the game was not on the shelf */
  onSave: (changes: RatingChanges, opened: RatingEntry | null) => Promise<boolean>;
  /** Esc, Cancel, or Enter with nothing changed */
  onCancel: () => void;
  /** more actions under the fields, such as Recall's quick answers */
  extras?: ReactNode | ((panel: RatingPanelApi) => ReactNode);
  /** a rating on a shelf game he has not played moves it to Played, unless he picked a status (Recall's unrated deck) */
  ratingMeansPlayed?: boolean;
  className?: string;
}

interface Draft {
  status: Status | null;
  userRating: number | null;
  notes: string;
  hours: string;
  progress: Progress | null;
}

function startDraft(entry: RatingEntry | undefined, initial: RatingChanges = {}): Draft {
  const has = (key: keyof RatingFields) => key in initial;
  const userRating = has('userRating') ? initial.userRating : entry?.userRating;
  const notes = has('notes') ? initial.notes : entry?.notes;
  const hours = has('hoursPlayed') ? initial.hoursPlayed : entry?.hoursPlayed;
  const progress = has('progress') ? initial.progress : entry?.progress;
  return {
    status: initial.status ?? entry?.status ?? null,
    userRating: userRating ?? null,
    notes: notes ?? '',
    hours: hours?.toString() ?? '',
    progress: progress ?? null,
  };
}

/**
 * after a refused save, move the draft onto a newer entry: a field he left as the old base had it takes the new
 * value, a field he changed keeps his value
 */
function carryOver(draft: Draft, before: RatingEntry | undefined, after: RatingEntry | undefined): Draft {
  const was = startDraft(before);
  const now = startDraft(after);
  return {
    status: draft.status === null || draft.status === was.status ? null : draft.status,
    userRating: draft.userRating === was.userRating ? now.userRating : draft.userRating,
    notes: draft.notes === was.notes ? now.notes : draft.notes,
    hours: draft.hours === was.hours ? now.hours : draft.hours,
    progress: draft.progress === was.progress ? now.progress : draft.progress,
  };
}

function readHours(text: string): number | null | undefined {
  const trimmed = text.trim().replace(',', '.');
  if (!trimmed) return null;
  const hours = Number(trimmed);
  return Number.isFinite(hours) && hours >= 0 && hours < 100_000 ? hours : undefined;
}

/** the status a save would write: his pick, else the shelf's, else played for a rated or progressed game */
function savedStatus(draft: Draft, entry: RatingEntry | undefined): Status {
  return draft.status ?? entry?.status ?? (draft.userRating !== null || draft.progress !== null ? 'played' : 'backlog');
}

function diff(draft: Draft, entry: RatingEntry | undefined): { fields: RatingFields; changes: RatingChanges } | null {
  const hoursPlayed = readHours(draft.hours);
  if (hoursPlayed === undefined) return null;
  const fields: RatingFields = {
    status: savedStatus(draft, entry),
    userRating: draft.userRating,
    notes: draft.notes.trim() ? draft.notes.trimEnd() : null,
    hoursPlayed,
    progress: draft.progress,
  };
  if (!entry) {
    const touched = draft.status !== null || fields.userRating !== null || fields.notes !== null || fields.hoursPlayed !== null || fields.progress !== null;
    if (!touched) return { fields, changes: {} };
    const changes: RatingChanges = { status: fields.status };
    if (fields.userRating !== null) changes.userRating = fields.userRating;
    if (fields.notes !== null) changes.notes = fields.notes;
    if (fields.hoursPlayed !== null) changes.hoursPlayed = fields.hoursPlayed;
    if (fields.progress !== null) changes.progress = fields.progress;
    return { fields, changes };
  }
  const changes: RatingChanges = {};
  if (fields.status !== entry.status) changes.status = fields.status;
  if (fields.userRating !== entry.userRating) changes.userRating = fields.userRating;
  // a note he left as it was is not sent, even when saving would tidy its whitespace
  if (draft.notes !== (entry.notes ?? '') && fields.notes !== (entry.notes ?? null)) changes.notes = fields.notes;
  if (fields.hoursPlayed !== (entry.hoursPlayed ?? null)) changes.hoursPlayed = fields.hoursPlayed;
  if (fields.progress !== (entry.progress ?? null)) changes.progress = fields.progress;
  return { fields, changes };
}

const typingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || !!target.closest('input, textarea, select'));

export const RatingPanel = forwardRef<RatingPanelHandle, RatingPanelProps>(function RatingPanel(
  { game, entry: latest, stale = false, initial, autoFocus, shortcuts = 'focus', onSave, onCancel, extras, ratingMeansPlayed = false, className },
  ref,
) {
  const id = useId();
  const root = useRef<HTMLFormElement>(null);
  const slider = useRef<HTMLDivElement>(null);
  const notesField = useRef<HTMLTextAreaElement>(null);
  const hoursField = useRef<HTMLInputElement>(null);
  // the entry as it was when the panel opened: what he edits against, and the guard a save sends
  const [entry, setEntry] = useState(latest);
  const [behind, setBehind] = useState(stale);
  const [draft, setDraft] = useState(() => startDraft(latest, initial));
  const [statusByHand, setStatusByHand] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<{ group: 'status' | 'progress'; text: string }>();
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  // after a refused save the base is behind the server: the next entry the shelf brings in becomes the base
  useEffect(() => {
    if (!behind || latest === entry) return;
    setDraft(current => carryOver(current, entry, latest));
    setEntry(latest);
    setBehind(false);
  }, [behind, latest, entry]);

  const result = diff(draft, entry);
  const changes = result?.changes ?? {};
  const changed = Object.keys(changes).length > 0;
  const status = savedStatus(draft, entry);
  const shownStatus = draft.status ?? entry?.status ?? null;
  const vibe = draft.userRating !== null && isVibeRating({ status, userRating: draft.userRating });
  const tier = draft.userRating === null ? undefined : tierFor(draft.userRating);
  const year = releaseYear(game.releaseDate);

  function setRating(userRating: number | null) {
    setDraft(current => {
      if (current.userRating === userRating) return current;
      // rating a game that has no status yet means he played it; a status he picked stays
      const unplayed = entry ? ratingMeansPlayed && !statusByHand && !hasPlayed(current.status ?? entry.status) : current.status === null;
      const status = userRating !== null && unplayed ? 'played' : current.status;
      return { ...current, userRating, status };
    });
  }

  function setStatus(next: Status) {
    setStatusByHand(true);
    setDraft(current => ({ ...current, status: next }));
  }

  function setProgress(next: Progress | null) {
    setDraft(current => ({
      ...current,
      progress: next,
      status: next !== null && !statusByHand ? statusForProgress(next, current.status ?? entry?.status) : current.status,
    }));
  }

  /** digits set the whole number (0 is ten), `.` toggles the half; true when the key was one of them */
  function typeRating(key: string): boolean {
    if (/^[0-9]$/.test(key)) {
      setRating(key === '0' ? 10 : Number(key));
      return true;
    }
    if (key === '.' || key === ',') {
      if (draft.userRating !== null) setRating(toggleHalf(draft.userRating));
      return true;
    }
    return false;
  }

  async function save(extra?: RatingChanges): Promise<boolean> {
    if (busy) return false;
    const current = diff(draft, entry);
    if (!current) {
      hoursField.current?.focus();
      return false;
    }
    const all = { ...current.changes, ...extra };
    if (!Object.keys(all).length) {
      onCancel();
      return true;
    }
    setBusy(true);
    const saved = await onSave(all, entry ?? null).catch(() => false);
    if (mounted.current) {
      setBusy(false);
      // his draft stays; once the shelf has the newer entry, a second Save is made against it
      if (!saved) setBehind(true);
    }
    return saved;
  }

  function focusField(field: RatingFocus) {
    const target = field === 'notes' ? notesField.current : slider.current?.querySelector<HTMLElement>('[role="slider"]');
    target?.focus({ preventScroll: true });
    if (field === 'notes' && notesField.current) {
      const end = notesField.current.value.length;
      notesField.current.setSelectionRange(end, end);
      notesField.current.scrollTop = notesField.current.scrollHeight;
    }
  }

  useImperativeHandle(ref, () => ({ changes: () => diff(draft, entry)?.changes ?? null, save, focus: focusField }));

  useEffect(() => {
    if (autoFocus) focusField(autoFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the notes field grows with the text, up to a cap where it scrolls
  useLayoutEffect(() => {
    const field = notesField.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight + 4}px`;
  }, [draft.notes]);

  // on Recall's deck the digits work from anywhere on the page, unless he is typing or a popover has the keys
  const typeRatingRef = useRef(typeRating);
  typeRatingRef.current = typeRating;
  useEffect(() => {
    if (shortcuts !== 'page') return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || typingTarget(event.target)) return;
      const panel = root.current;
      if (!panel || (event.target instanceof Node && panel.contains(event.target))) return;
      const scopes = [...document.querySelectorAll('[data-shortcut-scope]')];
      if (scopes.some(scope => !scope.contains(panel))) return;
      if (typeRatingRef.current(event.key)) event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcuts]);

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    const target = event.target as HTMLElement;
    if (event.key === 'Enter') {
      if (event.nativeEvent.isComposing) return;
      const inNotes = target === notesField.current;
      if (inNotes && !(event.ctrlKey || event.metaKey)) return;
      // the link, Cancel, Save and the extras keep Enter as their own click
      if (!inNotes && target.closest('a, [data-rating-own-enter]')) return;
      event.preventDefault();
      event.stopPropagation();
      void save();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || typingTarget(target)) return;
    if (typeRating(event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void save();
  }

  const statusHintText = hint?.group === 'status' ? hint.text
    : shownStatus ? statusHint[shownStatus]
    : 'Not on your shelf yet';
  const progressHintText = hint?.group === 'progress' ? hint.text
    : draft.progress ? progressHint[draft.progress]
    : 'Not said yet';
  const api: RatingPanelApi = { draft: result?.fields ?? { status, userRating: draft.userRating, notes: draft.notes || null, hoursPlayed: null, progress: draft.progress }, changes, busy, save };

  return (
    <form
      ref={root}
      className={['rating-panel', className].filter(Boolean).join(' ')}
      aria-labelledby={`${id}-title`}
      aria-busy={busy || undefined}
      onKeyDown={onKeyDown}
      onSubmit={onSubmit}
      noValidate
    >
      <div className="rating-panel-grid">
        <header className="rating-panel-head">
          <h2 id={`${id}-title`} className="rating-panel-title">{game.name}{year && <small> {year}</small>}</h2>
          <GameLink className="rating-panel-link" gameId={game.igdbId} onClick={() => void (changed ? save() : onCancel())}>
            Game page<span aria-hidden="true"> →</span>
          </GameLink>
        </header>

        <section className="rating-panel-rating" ref={slider} aria-labelledby={`${id}-rating`}>
          <div className="rating-readout" data-tier={tier?.key}>
            <span id={`${id}-rating`} className="sr-only">Your rating</span>
            <output className="rating-readout-value" htmlFor={`${id}-slider`} aria-live="off">
              {draft.userRating === null ? '–' : formatRating(draft.userRating)}
            </output>
            <span className="rating-readout-label">
              {tier ? <strong>{tier.label}</strong> : <strong>Not rated yet</strong>}
              <small>{tier ? 'out of 10' : 'Drag, or press 1 to 9 and 0 for ten'}</small>
            </span>
            {draft.userRating !== null && <button type="button" className="rating-chip-clear" data-rating-own-enter onClick={() => setRating(null)}>Clear</button>}
          </div>
          <RatingSlider value={draft.userRating} onChange={setRating} labelledBy={`${id}-rating`} describedBy={vibe ? `${id}-vibe` : undefined} disabled={busy} />
          <p id={`${id}-vibe`} className="rating-vibe" data-on={vibe || undefined} aria-live="polite">
            {vibe && <><strong>Vibe rating.</strong> You haven’t played it, so it stays apart from played ratings and Compare leaves it out.</>}
          </p>
        </section>

        <fieldset className="rating-group rating-group-status" disabled={busy}>
          <legend className="rating-group-label">Status</legend>
          <div className="rating-panel-chips rating-panel-chips-status" onPointerLeave={() => setHint(undefined)}>
            {statuses.map(value => (
              <button
                key={value}
                type="button"
                className="rating-chip"
                aria-pressed={shownStatus === value}
                aria-describedby={`${id}-status-hint`}
                onClick={() => setStatus(value)}
                onPointerEnter={event => event.pointerType === 'mouse' && setHint({ group: 'status', text: statusHint[value] })}
                onFocus={() => setHint({ group: 'status', text: statusHint[value] })}
                onBlur={() => setHint(undefined)}
              >{statusLabel[value]}</button>
            ))}
          </div>
          <p id={`${id}-status-hint`} className="rating-hint">{statusHintText}</p>
        </fieldset>

        <fieldset className="rating-group rating-group-progress" disabled={busy}>
          <legend className="rating-group-label">
            How far you got
            {draft.progress && <button type="button" className="rating-chip-clear" data-rating-own-enter onClick={() => setProgress(null)}>Unset</button>}
          </legend>
          <div className="rating-panel-chips rating-panel-chips-progress" onPointerLeave={() => setHint(undefined)}>
            {progressSteps.map(step => (
              <button
                key={step}
                type="button"
                className="rating-chip"
                aria-pressed={draft.progress === step}
                aria-describedby={`${id}-progress-hint`}
                onClick={() => setProgress(draft.progress === step ? null : step)}
                onPointerEnter={event => event.pointerType === 'mouse' && setHint({ group: 'progress', text: progressHint[step] })}
                onFocus={() => setHint({ group: 'progress', text: progressHint[step] })}
                onBlur={() => setHint(undefined)}
              >{progressLabel[step]}</button>
            ))}
          </div>
          <p id={`${id}-progress-hint`} className="rating-hint">{progressHintText}</p>
        </fieldset>

        <div className="rating-fields">
          <label className="rating-field rating-field-notes">
            <span className="rating-group-label">Notes</span>
            <textarea
              ref={notesField}
              value={draft.notes}
              rows={2}
              maxLength={20000}
              disabled={busy}
              placeholder="What stuck with you?"
              aria-keyshortcuts="Control+Enter Meta+Enter"
              onChange={event => {
                const notes = event.target.value;
                setDraft(current => ({ ...current, notes }));
              }}
              onFocus={event => {
                const field = event.currentTarget;
                // on a phone the keyboard takes a moment to open; keep the field in sight once it has
                if (window.matchMedia('(max-width: 640px)').matches) window.setTimeout(() => field.scrollIntoView({ block: 'nearest' }), 320);
              }}
            />
          </label>
          <label className="rating-field rating-field-hours">
            <span className="rating-group-label">Hours</span>
            <input
              ref={hoursField}
              value={draft.hours}
              inputMode="decimal"
              autoComplete="off"
              disabled={busy}
              aria-invalid={result === null || undefined}
              aria-describedby={result === null ? `${id}-hours-error` : undefined}
              onChange={event => {
                const hours = event.target.value;
                setDraft(current => ({ ...current, hours }));
              }}
            />
            {result === null && <small id={`${id}-hours-error`} className="rating-field-error">A number of hours</small>}
          </label>
        </div>

        {extras && <div className="rating-extras" data-rating-own-enter>{typeof extras === 'function' ? extras(api) : extras}</div>}

        <footer className="rating-panel-foot">
          <button type="button" className="rating-cancel" data-rating-own-enter onClick={onCancel}>Cancel</button>
          <button type="submit" className="press-button rating-save" data-rating-own-enter disabled={busy || !changed || result === null}>
            {busy ? 'Saving…' : 'Save'}<kbd aria-hidden="true">Enter</kbd>
          </button>
        </footer>
      </div>
    </form>
  );
});
