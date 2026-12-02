// the frame around every page: wordmark, main nav, header counts, and the shell a first visit
// shows while the shelf loads.
import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { statusLabel } from './api';
import { useEntries } from './library';
import { prefetchRoute } from './queries';
import { Skeleton } from './skeleton';

const pages = [
  { path: '/', label: 'Discover' },
  { path: '/shelf', label: 'Shelf' },
  { path: '/recall', label: 'Recall' },
  { path: '/compare', label: 'Compare' },
];

function usePrefetchRoute(path: string) {
  const client = useQueryClient();
  return () => prefetchRoute(client, path);
}

export function Wordmark() {
  const warm = usePrefetchRoute('/');
  return (
    <Link to="/" className="wordmark" aria-label="Backlogged home" onPointerEnter={warm} onFocus={warm}>
      <span className="wordmark-back">backlog</span><span className="wordmark-ged">ged</span>
    </Link>
  );
}

function NavItem({ path, label }: { path: string; label: string }) {
  const warm = usePrefetchRoute(path);
  return <NavLink to={path} end={path === '/'} onPointerEnter={warm} onFocus={warm}>{label}</NavLink>;
}

interface Pill {
  clip: string;
  hidden: boolean;
  /** first placement and resizes jump; only a change of page slides */
  instant: boolean;
}

/**
 * the active item is an ink copy of the links laid over them and clipped to the current one.
 * moving the clip slides the pill, and its white text comes with it in the same frame.
 */
function useActivePill(nav: RefObject<HTMLElement>) {
  const { pathname } = useLocation();
  const [pill, setPill] = useState<Pill>();
  useLayoutEffect(() => {
    const element = nav.current;
    if (!element) return;
    const place = (instant: boolean) => {
      const active = element.querySelector<HTMLElement>('a[aria-current]');
      setPill(previous => {
        if (!active) return previous && { ...previous, hidden: true, instant };
        const left = active.offsetLeft;
        const right = element.clientWidth - left - active.offsetWidth;
        const top = active.offsetTop;
        const bottom = element.clientHeight - top - active.offsetHeight;
        return { clip: `inset(${top}px ${right}px ${bottom}px ${left}px round 7px)`, hidden: false, instant: instant || !previous || previous.hidden };
      });
    };
    place(false);
    // the observer reports once on observe; only real resizes after that place the pill
    let observed = false;
    const observer = new ResizeObserver(() => {
      if (observed) place(true);
      observed = true;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [nav, pathname]);
  return pill;
}

export function MainNav() {
  const nav = useRef<HTMLElement>(null);
  const pill = useActivePill(nav);
  const style: CSSProperties | undefined = pill && { clipPath: pill.clip };
  return (
    <nav className="main-nav" aria-label="Main" ref={nav}>
      {pages.map(page => <NavItem key={page.path} {...page} />)}
      {pill && <div className="main-nav-active" aria-hidden="true" style={style}
        data-hidden={pill.hidden || undefined} data-instant={pill.instant || undefined}>
        {pages.map(page => <span key={page.path}>{page.label}</span>)}
      </div>}
    </nav>
  );
}

export function LibraryCounts() {
  const entries = useEntries();
  const count = (test: (status: string) => boolean) => entries.filter(entry => test(entry.status)).length;
  return (
    <div className="library-counts" aria-label="Library totals">
      <span><strong>{count(status => status === 'played')}</strong> {statusLabel.played.toLowerCase()}</span>
      <span><strong>{count(status => status === 'backlog' || status === 'wishlist')}</strong> waiting</span>
      <span><strong>{count(status => status === 'skipped')}</strong> {statusLabel.skipped.toLowerCase()}</span>
    </div>
  );
}

/** a first visit's wait: lanes of cover-shaped blocks where the shelf will be */
export function LoadingShell() {
  return (
    <main id="main-content" className="loading-shell">
      <p className="sr-only" role="status">Opening your shelf…</p>
      <div className="loading-shell-header"><Skeleton width="min(22rem, 60%)" height="2.6rem" radius={8} /></div>
      {Array.from({ length: 4 }, (_, lane) => (
        <div className="loading-shell-lane" key={lane}>
          <Skeleton width="4rem" height="3.4rem" radius={8} />
          <div className="loading-shell-covers">
            {Array.from({ length: 12 }, (_, index) => <Skeleton key={index} aspectRatio="3 / 4" radius={7} />)}
          </div>
        </div>
      ))}
    </main>
  );
}
