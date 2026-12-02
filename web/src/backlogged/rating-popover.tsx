import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type ReactNode,
} from 'react';
import {
  FloatingFocusManager, FloatingPortal, autoUpdate, flip, offset, shift, size, useDismiss, useFloating, useInteractions,
  type Placement, type VirtualElement,
} from '@floating-ui/react';
import { AnimatePresence, m, useIsPresent, useReducedMotion } from 'motion/react';
import type { Game } from './api';
import { RatingPanel, type RatingChanges, type RatingEntry, type RatingFocus, type RatingPanelHandle, type RatingPanelProps } from './rating-panel';

const phoneQuery = '(max-width: 640px)';

function useMediaQuery(query: string) {
  return useSyncExternalStore(
    notify => {
      const list = window.matchMedia(query);
      list.addEventListener('change', notify);
      return () => list.removeEventListener('change', notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** how much of the layout viewport the on-screen keyboard covers, where the browser does not resize for it (iOS) */
function useKeyboardInset(enabled: boolean) {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!enabled || !viewport) return;
    const measure = () => setInset(Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)));
    measure();
    viewport.addEventListener('resize', measure);
    viewport.addEventListener('scroll', measure);
    return () => {
      viewport.removeEventListener('resize', measure);
      viewport.removeEventListener('scroll', measure);
    };
  }, [enabled]);
  return inset;
}

/** a stand-in anchor near the top centre, for a popover opened without an element */
const centreAnchor: VirtualElement = {
  getBoundingClientRect: () => {
    const x = window.innerWidth / 2;
    return { x, y: 72, left: x, right: x, top: 72, bottom: 72, width: 0, height: 0 };
  },
};

const side = (placement: Placement) => placement.split('-')[0] as 'top' | 'bottom' | 'left' | 'right';
const origin: Record<ReturnType<typeof side>, string> = {
  bottom: 'top left', top: 'bottom left', right: 'left top', left: 'right top',
};
const nudge: Record<ReturnType<typeof side>, { x?: number; y?: number }> = {
  bottom: { y: -8 }, top: { y: 8 }, right: { x: -8 }, left: { x: 8 },
};

type CloseReason = 'save' | 'cancel' | 'outside';

export interface RatingPopoverProps extends Omit<RatingPanelProps, 'onCancel' | 'autoFocus' | 'shortcuts'> {
  /** the element that asked for the panel; it sits beside it and focus goes back to it on close */
  anchor: HTMLElement | null;
  /** which field takes focus on open; the rating by default */
  focus?: RatingFocus;
  /** called once, when the popover should go away (after a save started, a cancel, or an outside click) */
  onClose: (reason: CloseReason) => void;
}

/**
 * the rating panel in a non-modal popover beside its anchor, or a sheet above the bottom nav on a phone.
 * render it inside <AnimatePresence> so it can leave with motion; the host does that.
 */
export function RatingPopover({ anchor, focus = 'rating', onClose, onSave, ...panel }: RatingPopoverProps) {
  const phone = useMediaQuery(phoneQuery);
  const reduce = useReducedMotion();
  const present = useIsPresent();
  const handle = useRef<RatingPanelHandle>(null);
  const closed = useRef(false);
  const keyboard = useKeyboardInset(phone);
  const [typing, setTyping] = useState(false);

  const { refs, floatingStyles, context, placement, isPositioned } = useFloating({
    open: true,
    strategy: 'fixed',
    placement: 'bottom-start',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(10),
      flip({ fallbackPlacements: ['top-start', 'right-start', 'left-start'], padding: 12 }),
      shift({ padding: 12, crossAxis: true }),
      size({
        padding: 12,
        apply: ({ availableHeight, elements }) => {
          elements.floating.style.setProperty('--popover-max-height', `${Math.max(260, Math.floor(availableHeight))}px`);
        },
      }),
    ],
    onOpenChange: (open, _event, reason) => {
      if (!open && reason === 'outside-press') void outside();
    },
  });
  useLayoutEffect(() => refs.setReference(anchor ?? centreAnchor), [anchor, refs]);
  const dismiss = useDismiss(context, { escapeKey: false, outsidePressEvent: 'pointerdown', enabled: present });
  const { getFloatingProps } = useInteractions([dismiss]);

  function close(reason: CloseReason) {
    if (closed.current) return;
    closed.current = true;
    if (reason !== 'outside' && anchor?.isConnected) anchor.focus({ preventScroll: true });
    onClose(reason);
  }

  // a click outside saves what changed and closes; a draft with a bad field stays open on that field
  async function outside() {
    const changes = handle.current?.changes();
    if (changes === null) {
      handle.current?.focus('notes');
      return;
    }
    if (!changes || !Object.keys(changes).length) return close('outside');
    closing.current = 'outside';
    await handle.current?.save();
  }

  const closing = useRef<CloseReason>('save');
  async function save(changes: RatingChanges, opened: RatingEntry | null) {
    // a popover already cancelled (and still leaving) never saves what he cancelled
    if (closed.current) return false;
    const reason = closing.current;
    closing.current = 'save';
    close(reason);
    return onSave(changes, opened);
  }

  const where = side(placement);
  const variants = phone
    ? { hidden: { y: '100%', opacity: 1 }, shown: { y: 0, opacity: 1 } }
    : { hidden: { ...nudge[where], scale: 0.96, opacity: 0 }, shown: { x: 0, y: 0, scale: 1, opacity: 1 } };
  const enter = reduce ? { duration: 0 } : phone ? { type: 'spring', visualDuration: 0.3, bounce: 0.08 } as const : { duration: 0.17, ease: [0.23, 1, 0.32, 1] } as const;
  const leave = reduce ? { duration: 0 } : { duration: phone ? 0.2 : 0.12, ease: [0.4, 0, 1, 1] } as const;

  const sheetStyle = { '--keyboard': `${keyboard}px` } as CSSProperties;
  return (
    <FloatingPortal>
      <FloatingFocusManager context={context} modal={false} initialFocus={-1} returnFocus={false} closeOnFocusOut={false}>
        <div
          ref={refs.setFloating}
          className={phone ? 'rating-sheet' : 'rating-popover'}
          data-shortcut-scope={present ? '' : undefined}
          data-typing={phone && typing ? '' : undefined}
          role="dialog"
          aria-label={`Rate ${panel.game.name}`}
          style={phone ? sheetStyle : floatingStyles}
          {...getFloatingProps({
            // once he types, the sheet stays docked low until it closes: dropping back above the nav on blur
            // would move Save out from under a finger that is already on it
            onFocus: event => {
              if (event.target instanceof HTMLElement && event.target.closest('textarea, input')) setTyping(true);
            },
          })}
        >
          <m.div
            className="rating-popover-body"
            style={{ transformOrigin: phone ? undefined : origin[where], pointerEvents: present ? undefined : 'none' }}
            variants={variants}
            initial="hidden"
            animate={phone || isPositioned ? 'shown' : 'hidden'}
            exit={{ ...variants.hidden, transition: leave }}
            transition={enter}
          >
            <RatingPanel
              ref={handle}
              {...panel}
              autoFocus={focus}
              shortcuts="focus"
              onSave={save}
              onCancel={() => close('cancel')}
            />
          </m.div>
        </div>
      </FloatingFocusManager>
    </FloatingPortal>
  );
}

export interface RatingPanelOptions {
  /** starting values over the shelf entry (Discover's "Played it" passes `{ status: 'played' }`) */
  initial?: RatingChanges;
  /** which field takes focus first; the rating by default */
  focus?: RatingFocus;
  extras?: RatingPanelProps['extras'];
}

export interface RatingPanelControls {
  /** open the panel for a game beside `anchor` (null opens it near the top centre, or as the sheet on a phone) */
  open: (game: Game, anchor: HTMLElement | null, options?: RatingPanelOptions) => void;
  /** close without saving */
  close: () => void;
}

const RatingPanelContext = createContext<RatingPanelControls | null>(null);

export function useRatingPanel(): RatingPanelControls {
  const controls = useContext(RatingPanelContext);
  if (!controls) throw new Error('useRatingPanel needs a <RatingPanelHost> above it.');
  return controls;
}

interface Target {
  key: number;
  game: Game;
  anchor: HTMLElement | null;
  options: RatingPanelOptions;
  /** reopened after a refused save: the shelf may not have the newer entry yet */
  stale?: boolean;
}

export interface RatingPanelHostProps {
  /** the shelf, to find the open game's entry */
  entries: readonly (RatingEntry & { game: { igdbId: number } })[];
  /**
   * writes the fields for a game; resolves true when it saved (useLibrary's `change` fits). `opened` is the entry the
   * panel opened with (null when the game was not on the shelf), the guard against a change made elsewhere meanwhile
   */
  change: (game: Game, fields: RatingChanges, opened: RatingEntry | null) => Promise<boolean>;
  children?: ReactNode;
}

/**
 * holds the one rating popover for everything below it. a save closes the popover at once and writes behind it;
 * if the write fails and nothing else opened meanwhile, the popover comes back with his draft.
 */
export function RatingPanelHost({ entries, change, children }: RatingPanelHostProps) {
  const [target, setTargetState] = useState<Target>();
  const current = useRef<Target>();
  const counter = useRef(0);
  const changeRef = useRef(change);
  changeRef.current = change;

  const setTarget = useCallback((next: Target | undefined) => {
    current.current = next;
    setTargetState(next);
  }, []);

  const controls = useMemo<RatingPanelControls>(() => ({
    open: (game, anchor, options = {}) => {
      const open = current.current;
      if (open && open.game.igdbId === game.igdbId && open.anchor === anchor) return;
      setTarget({ key: ++counter.current, game, anchor, options });
    },
    close: () => setTarget(undefined),
  }), [setTarget]);

  async function save(opened: Target, fields: RatingChanges, base: RatingEntry | null) {
    const saved = await changeRef.current(opened.game, fields, base).catch(() => false);
    if (!saved && !current.current) {
      setTarget({
        key: ++counter.current,
        game: opened.game,
        anchor: opened.anchor?.isConnected ? opened.anchor : null,
        options: { ...opened.options, initial: { ...opened.options.initial, ...fields } },
        stale: true,
      });
    }
    return saved;
  }

  const entry = target && entries.find(item => item.game.igdbId === target.game.igdbId);
  return (
    <RatingPanelContext.Provider value={controls}>
      {children}
      <AnimatePresence>
        {target && (
          <RatingPopover
            key={target.key}
            game={target.game}
            entry={entry}
            stale={target.stale}
            anchor={target.anchor}
            initial={target.options.initial}
            focus={target.options.focus}
            extras={target.options.extras}
            onSave={(fields, base) => save(target, fields, base)}
            onClose={() => {
              if (current.current?.key === target.key) setTarget(undefined);
            }}
          />
        )}
      </AnimatePresence>
    </RatingPanelContext.Provider>
  );
}
