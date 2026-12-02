// the one way to link to a game's page. it warms that page's data when he shows intent:
// a hover that lasts, a keyboard focus, or a touch.
import { forwardRef, useEffect, useRef, type FocusEvent, type PointerEvent, type TouchEvent } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchGame } from './queries';

/** a pass over a link on the way elsewhere is not intent */
const intentDelay = 90;

export function gamePath(id: number) {
  return `/game/${id}`;
}

export type GameLinkProps = Omit<LinkProps, 'to'> & { gameId: number };

export const GameLink = forwardRef<HTMLAnchorElement, GameLinkProps>(function GameLink(
  { gameId, onPointerEnter, onPointerLeave, onFocus, onTouchStart, ...props }, ref,
) {
  const client = useQueryClient();
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const warm = () => prefetchGame(client, gameId);
  return (
    <Link
      ref={ref}
      to={gamePath(gameId)}
      {...props}
      onPointerEnter={(event: PointerEvent<HTMLAnchorElement>) => {
        onPointerEnter?.(event);
        if (event.pointerType !== 'mouse') return;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(warm, intentDelay);
      }}
      onPointerLeave={(event: PointerEvent<HTMLAnchorElement>) => {
        onPointerLeave?.(event);
        window.clearTimeout(timer.current);
      }}
      onFocus={(event: FocusEvent<HTMLAnchorElement>) => {
        onFocus?.(event);
        warm();
      }}
      onTouchStart={(event: TouchEvent<HTMLAnchorElement>) => {
        onTouchStart?.(event);
        warm();
      }}
    />
  );
});
