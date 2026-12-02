// the one horizontal row of covers. it scrolls with touch and Shift+wheel as any overflow does,
// drags with the mouse with a little inertia, never opens a cover at the end of a drag, keeps its
// edge fade, and comes back to the same scroll position on Back.
import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, type HTMLAttributes, type MutableRefObject } from 'react';
import { useLocation } from 'react-router-dom';

/** how far the mouse moves before a press becomes a drag, in px */
const dragThreshold = 5;
/** how much speed the row keeps per 16 ms frame after he lets go */
const friction = 0.94;

// scroll positions by history entry and row, so Back lands where he was
const positions = new Map<string, number>();

function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function useDragScroll(row: MutableRefObject<HTMLUListElement | null>) {
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    let start: { x: number; scroll: number; id: number } | undefined;
    let dragging = false;
    let samples: { x: number; t: number }[] = [];
    let frame = 0;

    const stopGlide = () => cancelAnimationFrame(frame);
    const glide = (velocity: number) => {
      let last = performance.now();
      const step = (now: number) => {
        const elapsed = now - last;
        last = now;
        element.scrollLeft -= velocity * elapsed;
        velocity *= friction ** (elapsed / 16);
        const atEdge = element.scrollLeft <= 0 || element.scrollLeft >= element.scrollWidth - element.clientWidth;
        if (Math.abs(velocity) > 0.02 && !atEdge) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    };
    const swallowClick = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };

    const down = (event: PointerEvent) => {
      stopGlide();
      if (event.pointerType !== 'mouse' || event.button !== 0 || element.scrollWidth <= element.clientWidth) return;
      start = { x: event.clientX, scroll: element.scrollLeft, id: event.pointerId };
      samples = [{ x: event.clientX, t: event.timeStamp }];
    };
    const move = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      if (!dragging && Math.abs(dx) < dragThreshold) return;
      if (!dragging) {
        dragging = true;
        element.dataset.dragging = '';
        element.setPointerCapture(event.pointerId);
      }
      element.scrollLeft = start.scroll - dx;
      samples = [...samples.filter(sample => event.timeStamp - sample.t < 80), { x: event.clientX, t: event.timeStamp }];
    };
    const up = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      start = undefined;
      if (!dragging) return;
      dragging = false;
      delete element.dataset.dragging;
      // the click that ends a drag is not a click on the cover under the mouse
      element.addEventListener('click', swallowClick, { capture: true, once: true });
      window.setTimeout(() => element.removeEventListener('click', swallowClick, { capture: true }), 0);
      const first = samples[0];
      const last = samples.at(-1);
      if (first && last && last.t > first.t && !reducedMotion()) glide((last.x - first.x) / (last.t - first.t));
    };
    const cancel = (event: PointerEvent) => {
      if (start && event.pointerId === start.id) {
        start = undefined;
        dragging = false;
        delete element.dataset.dragging;
      }
    };
    const noNativeDrag = (event: DragEvent) => event.preventDefault();

    element.addEventListener('pointerdown', down);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', cancel);
    element.addEventListener('wheel', stopGlide, { passive: true });
    element.addEventListener('dragstart', noNativeDrag);
    return () => {
      stopGlide();
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up);
      element.removeEventListener('pointercancel', cancel);
      element.removeEventListener('wheel', stopGlide);
      element.removeEventListener('dragstart', noNativeDrag);
    };
  }, [row]);
}

/** marks the row while its covers overflow, so the grab cursor only shows where dragging does something */
function useOverflowMark(row: MutableRefObject<HTMLUListElement | null>) {
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const mark = () => {
      if (element.scrollWidth > element.clientWidth + 1) element.dataset.overflowing = '';
      else delete element.dataset.overflowing;
    };
    mark();
    const observer = new ResizeObserver(mark);
    observer.observe(element);
    const mutations = new MutationObserver(mark);
    mutations.observe(element, { childList: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
    };
  }, [row]);
}

function useScrollMemory(row: MutableRefObject<HTMLUListElement | null>, restoreId: string | undefined) {
  const { key } = useLocation();
  const id = restoreId && `${key}:${restoreId}`;
  useLayoutEffect(() => {
    const element = row.current;
    if (!element || !id) return;
    const saved = positions.get(id);
    if (saved !== undefined) element.scrollLeft = saved;
    const remember = () => positions.set(id, element.scrollLeft);
    element.addEventListener('scroll', remember, { passive: true });
    return () => element.removeEventListener('scroll', remember);
  }, [row, id]);
}

export type CoverRowProps = HTMLAttributes<HTMLUListElement> & {
  /** names the row on its page, so its scroll position comes back on Back; leave out to not remember */
  restoreId?: string;
  /** a wrapped grid instead of a single scrolling row */
  wrap?: boolean;
};

export const CoverRow = forwardRef<HTMLUListElement, CoverRowProps>(function CoverRow({ restoreId, wrap = false, className, children, ...props }, forwarded) {
  const row = useRef<HTMLUListElement | null>(null);
  const ref = useCallback((element: HTMLUListElement | null) => {
    row.current = element;
    if (typeof forwarded === 'function') forwarded(element);
    else if (forwarded) forwarded.current = element;
  }, [forwarded]);
  useDragScroll(row);
  useOverflowMark(row);
  useScrollMemory(row, restoreId);
  return (
    <ul ref={ref} className={['cover-row', wrap && 'cover-row-wrap', className].filter(Boolean).join(' ')} {...props}>
      {children}
    </ul>
  );
});
