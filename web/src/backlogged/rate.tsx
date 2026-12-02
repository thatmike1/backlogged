import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { statuses, statusLabel, type Entry, type Game, type LibraryFields } from './api';

export interface RateTarget {
  game: Game;
  anchor?: HTMLElement;
  forcedStatus?: 'played';
}

interface RateProps {
  target: RateTarget;
  entry?: Entry;
  pending: boolean;
  notice?: ReactNode;
  forcedStatus?: 'played';
  onClose: () => void;
  onSave: (fields: Partial<LibraryFields>) => Promise<boolean>;
}

export function RateDialog({ target, entry, pending, notice, forcedStatus, onClose, onSave }: RateProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draftNotes, setNotes] = useState<string>();
  const [draftHours, setHours] = useState<string>();
  const notes = draftNotes ?? entry?.notes ?? '';
  const hours = draftHours ?? entry?.hoursPlayed?.toString() ?? '';
  const [position, setPosition] = useState<CSSProperties>();
  const rating = entry?.userRating ?? null;
  const status = forcedStatus ?? entry?.status;

  useEffect(() => {
    const panel = dialog.current;
    if (!panel) return;
    panel.showModal();
    panel.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    const place = () => {
      const anchor = target.anchor;
      if (!anchor?.isConnected || window.innerWidth < 640) {
        setPosition(undefined);
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const gap = 9;
      const below = rect.bottom + gap;
      const above = rect.top - height - gap;
      let left = rect.left;
      let top = below;
      if (below + height > window.innerHeight - 14) {
        if (above >= 12) {
          top = above;
        } else {
          const toRight = rect.right + gap;
          left = toRight + width <= window.innerWidth - 18 ? toRight : rect.left - width - gap;
          top = rect.top - (height - rect.height) / 2;
        }
      }
      setPosition({
        left: Math.max(12, Math.min(left, window.innerWidth - width - 18)),
        top: Math.max(12, Math.min(top, window.innerHeight - height - 14)),
        margin: 0,
      });
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(panel);
    window.addEventListener('resize', place);
    return () => {
      resize.disconnect();
      window.removeEventListener('resize', place);
      if (panel.open) panel.close();
      if (target.anchor?.isConnected) target.anchor.focus({ preventScroll: true });
    };
  }, [target]);

  function saveRating(userRating: number | null) {
    const status = forcedStatus ?? (entry ? undefined : 'played');
    void onSave({ userRating, ...(status !== undefined && status !== entry?.status && { status }) });
  }

  return (
    <dialog ref={dialog} className="rate-dialog" style={position} aria-labelledby="rate-heading" onCancel={event => {
      event.preventDefault();
      onClose();
    }} onClick={event => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div className="rate-content">
        <header className="rate-header">
          <h2 id="rate-heading">Rate {target.game.name}</h2>
          <button type="button" className="icon-button" aria-label="Close rating" data-initial-focus onClick={onClose}>×</button>
        </header>
        <fieldset className="rate-fieldset" disabled={pending}>
          <legend>Your rating {rating !== null && <span className="rating-current">{rating}/10</span>}</legend>
          <div className="rating-chips">
            {Array.from({ length: 10 }, (_, index) => {
              const value = index + 1;
              return <button key={value} type="button" aria-label={`Rate ${value} out of 10`} aria-pressed={rating !== null && Math.floor(rating) === value} onClick={() => saveRating(value)}>{value}</button>;
            })}
            <button type="button" className="rating-half" aria-label="Toggle half point" aria-pressed={rating !== null && rating % 1 === 0.5} disabled={rating === null || rating >= 10} onClick={() => {
              if (rating !== null) saveRating(rating % 1 === 0.5 ? Math.floor(rating) : Math.floor(rating) + 0.5);
            }}>+½</button>
          </div>
          {rating !== null && <button className="text-button clear-rating" type="button" onClick={() => saveRating(null)}>Clear rating</button>}
        </fieldset>
        {!forcedStatus && <fieldset className="rate-fieldset" disabled={pending}>
          <legend>Status</legend>
          <div className="status-chips">
            {statuses.map(value => <button key={value} type="button" aria-pressed={status === value} onClick={() => void onSave({ status: value })}>{statusLabel[value]}</button>)}
          </div>
        </fieldset>}
        {!forcedStatus && <form className="rate-details" onSubmit={event => {
          event.preventDefault();
          void onSave({
            ...(notes !== (entry?.notes ?? '') && { notes: notes.trim() ? notes : null }),
            ...(hours !== (entry?.hoursPlayed?.toString() ?? '') && { hoursPlayed: hours === '' ? null : Number(hours) }),
          }).then(saved => {
            if (!saved) return;
            setNotes(current => current === draftNotes ? undefined : current);
            setHours(current => current === draftHours ? undefined : current);
          });
        }}>
          <div className="rate-detail-field">
            <label htmlFor="rate-notes">Notes</label>
            <textarea id="rate-notes" value={notes} onChange={event => setNotes(event.target.value)} rows={2} maxLength={20000} />
          </div>
          <div className="rate-detail-field">
            <label htmlFor="rate-hours">Hours played</label>
            <input id="rate-hours" value={hours} onChange={event => setHours(event.target.value)} type="number" min="0" step="any" inputMode="decimal" />
          </div>
          <div className="rate-footer">
            <Link to={`/game/${target.game.igdbId}`} onClick={onClose}>Game details</Link>
            <button className="press-button" disabled={pending || (notes === (entry?.notes ?? '') && hours === (entry?.hoursPlayed?.toString() ?? ''))} type="submit">Save details</button>
          </div>
        </form>}
        {notice}
      </div>
    </dialog>
  );
}
