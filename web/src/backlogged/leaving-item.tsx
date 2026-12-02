// list items and lanes for AnimatePresence: while one animates out it is inert and hidden from
// assistive tech, so a cover or a lane on its way out is never a second copy he can tab to or click.
import { forwardRef } from 'react';
import { m, useIsPresent, type HTMLMotionProps } from 'motion/react';

const leaving = { inert: '', 'aria-hidden': true };

export const LeavingItem = forwardRef<HTMLLIElement, HTMLMotionProps<'li'>>(function LeavingItem(props, ref) {
  const present = useIsPresent();
  return <m.li ref={ref} {...props} {...(present ? null : leaving as HTMLMotionProps<'li'>)} />;
});

export const LeavingSection = forwardRef<HTMLElement, HTMLMotionProps<'section'>>(function LeavingSection(props, ref) {
  const present = useIsPresent();
  return <m.section ref={ref} {...props} {...(present ? null : leaving as HTMLMotionProps<'section'>)} />;
});
