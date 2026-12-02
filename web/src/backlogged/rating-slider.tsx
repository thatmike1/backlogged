import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { animate, motion, useMotionValue, useReducedMotion, useTransform, type AnimationPlaybackControls } from 'motion/react';
import { RATING_MAX, RATING_MIN, RATING_STEP, tierFor } from '../../../src/scale.mjs';

const span = RATING_MAX - RATING_MIN;
const halves = Math.round(1 / RATING_STEP);
const numbers = Array.from({ length: span + 1 }, (_, index) => RATING_MIN + index);
const settleSpring = { type: 'spring', visualDuration: 0.26, bounce: 0.22 } as const;

const clamp = (value: number) => Math.min(RATING_MAX, Math.max(RATING_MIN, value));
const toFraction = (value: number) => (clamp(value) - RATING_MIN) / span;
const fromFraction = (fraction: number) => RATING_MIN + fraction * span;

/** the nearest half step, inside the scale */
export const snapRating = (value: number) => clamp(Math.round(value * halves) / halves);
/** the next half step above, so 8.75 goes to 9 and 8.5 to 9 */
const stepUp = (value: number) => clamp(Math.floor(value * halves + 1e-9) / halves + RATING_STEP);
/** the next half step below, so 8.75 goes to 8.5 and 8.5 to 8 */
const stepDown = (value: number) => clamp(Math.ceil(value * halves - 1e-9) / halves - RATING_STEP);

/** a rating as he reads it: 9, 8.5, and an off-grid 8.75 exactly as stored */
export function formatRating(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}

/** `.` toggles the half: 8 and 8.5 swap, an off-grid 8.75 lands on 8.5, a 10 stays */
export function toggleHalf(value: number): number {
  if (Number.isInteger(value)) return value < RATING_MAX ? value + RATING_STEP : value;
  return value % 1 === RATING_STEP ? value - RATING_STEP : Math.floor(value) + RATING_STEP;
}

/** where a rating starts when he reaches for the arrow keys before rating */
const keyboardStart = 5.5;

interface RatingSliderProps {
  value: number | null;
  onChange: (value: number | null) => void;
  labelledBy?: string;
  describedBy?: string;
  disabled?: boolean;
}

interface Drag {
  id: number;
  startX: number;
  startY: number;
  touch: boolean;
  moved: boolean;
}

export function RatingSlider({ value, onChange, labelledBy, describedBy, disabled }: RatingSliderProps) {
  const reduce = useReducedMotion();
  const track = useRef<HTMLDivElement>(null);
  const position = useMotionValue(value === null ? 0 : toFraction(value));
  const trackWidth = useMotionValue(0);
  const thumbX = useTransform(() => position.get() * trackWidth.get());
  const drag = useRef<Drag | null>(null);
  const motionRef = useRef<AnimationPlaybackControls | undefined>(undefined);
  const latest = useRef(value);
  const wasEmpty = useRef(value === null);

  function settle(target: number, jump = false) {
    motionRef.current?.stop();
    if (jump || reduce) {
      position.set(target);
      return;
    }
    motionRef.current = animate(position, target, settleSpring);
  }

  // a value set from outside the pointer (keys, digits, a number, clear) springs the thumb there;
  // while a drag is moving the thumb follows the pointer instead, and settles on release
  useEffect(() => {
    latest.current = value;
    if (value === null) {
      wasEmpty.current = true;
      return;
    }
    if (drag.current?.moved) return;
    settle(toFraction(value), wasEmpty.current);
    wasEmpty.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useEffect(() => () => motionRef.current?.stop(), []);

  // the thumb moves in pixels of the track, so nothing it carries spills past the slider
  useLayoutEffect(() => {
    const element = track.current;
    if (!element) return;
    const measure = () => trackWidth.set(element.offsetWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [trackWidth]);

  function pointerFraction(clientX: number) {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  }

  function emit(next: number | null) {
    if (next === latest.current) return;
    latest.current = next;
    onChange(next);
  }

  function valueAt(event: PointerEvent<HTMLDivElement>) {
    const number = (event.target as HTMLElement).closest<HTMLElement>('[data-number]');
    if (number) return Number(number.dataset.number);
    return snapRating(fromFraction(pointerFraction(event.clientX)));
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const touch = event.pointerType === 'touch';
    drag.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, touch, moved: false };
    // a finger may be starting a scroll, so touch waits for a tap or a sideways move; a mouse acts at once
    if (!touch) emit(valueAt(event));
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    if (!current.moved) {
      const dx = Math.abs(event.clientX - current.startX);
      const dy = Math.abs(event.clientY - current.startY);
      if (dx < 3) return;
      if (current.touch && dy > dx) return;
      current.moved = true;
      motionRef.current?.stop();
      if (wasEmpty.current) wasEmpty.current = false;
    }
    const fraction = pointerFraction(event.clientX);
    position.set(fraction);
    emit(snapRating(fromFraction(fraction)));
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    if (current.moved) {
      settle(toFraction(latest.current ?? RATING_MIN));
    } else if (current.touch) {
      emit(valueAt(event));
    }
  }

  function onPointerCancel(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    if (current.moved && latest.current !== null) settle(toFraction(latest.current));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const from = value ?? null;
    let next: number | null | undefined;
    switch (event.key) {
      case 'ArrowRight': case 'ArrowUp': next = from === null ? keyboardStart : stepUp(from); break;
      case 'ArrowLeft': case 'ArrowDown': next = from === null ? keyboardStart : stepDown(from); break;
      case 'PageUp': next = from === null ? keyboardStart : stepUp(stepUp(from)); break;
      case 'PageDown': next = from === null ? keyboardStart : stepDown(stepDown(from)); break;
      case 'Home': next = RATING_MIN; break;
      case 'End': next = RATING_MAX; break;
      case 'Delete': case 'Backspace': next = null; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    emit(next);
  }

  const tier = value === null ? undefined : tierFor(value);
  return (
    <div
      className="rating-slider"
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-valuemin={RATING_MIN}
      aria-valuemax={RATING_MAX}
      aria-valuenow={value ?? undefined}
      aria-valuetext={value === null ? 'Not rated' : `${formatRating(value)}, ${tier?.label}`}
      aria-orientation="horizontal"
      aria-disabled={disabled || undefined}
      aria-keyshortcuts="1 2 3 4 5 6 7 8 9 0 . Delete"
      data-empty={value === null || undefined}
      data-tier={tier?.key}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
    >
      <div className="rating-slider-track" ref={track}>
        <motion.span className="rating-slider-fill" style={{ scaleX: position }} />
        {numbers.map(number => <span key={number} className="rating-slider-tick" style={{ left: `${toFraction(number) * 100}%` }} />)}
      </div>
      <motion.span className="rating-slider-rail" style={{ x: thumbX }} aria-hidden="true">
        <span className="rating-slider-thumb" />
      </motion.span>
      <div className="rating-slider-numbers" aria-hidden="true">
        {numbers.map(number => (
          <span
            key={number}
            data-number={number}
            data-on={value !== null && Math.floor(value) === number ? '' : undefined}
            style={{ left: `calc(var(--thumb-r) + ${toFraction(number)} * (100% - 2 * var(--thumb-r)))` }}
          >{number}</span>
        ))}
      </div>
    </div>
  );
}
