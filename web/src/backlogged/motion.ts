// the motion tokens for Motion (motion/react), mirroring the CSS custom properties in style.css.
// change both together. CSS transitions do hover and press; Motion does layout: things entering,
// leaving and closing a gap.
import type { Transition } from 'motion/react';

export const ease = {
  /** entering, exiting, most UI */
  out: [0.23, 1, 0.32, 1],
  /** something moving across the screen */
  inOut: [0.77, 0, 0.175, 1],
  /** panels and sheets */
  drawer: [0.32, 0.72, 0, 1],
} as const;

/** seconds */
export const duration = {
  press: 0.12,
  hover: 0.16,
  enter: 0.22,
  panel: 0.28,
} as const;

/** for layout moves he can interrupt: a pill sliding, a gap closing */
export const spring: Transition = { type: 'spring', duration: 0.36, bounce: 0.12 };

/** a small thing appearing next to its trigger */
export const popIn = {
  initial: { opacity: 0, y: -4, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, y: -4, scale: 0.98 },
  transition: { duration: duration.enter, ease: ease.out },
} as const;
