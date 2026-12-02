// a block that holds the size of what is coming and shimmers quietly. for the few waits that
// prefetching can't cover; give it the real thing's size so nothing shifts when it arrives.
import type { CSSProperties } from 'react';

interface SkeletonProps {
  width?: CSSProperties['width'];
  height?: CSSProperties['height'];
  /** e.g. "3 / 4" for a cover */
  aspectRatio?: CSSProperties['aspectRatio'];
  radius?: CSSProperties['borderRadius'];
  className?: string;
  style?: CSSProperties;
}

export function Skeleton({ width, height, aspectRatio, radius, className, style }: SkeletonProps) {
  return <span className={['skeleton', className].filter(Boolean).join(' ')} aria-hidden="true"
    style={{ width, height, aspectRatio, borderRadius: radius, ...style }} />;
}

/** lines of text, the last one shorter */
export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return <span className={['skeleton-text', className].filter(Boolean).join(' ')} aria-hidden="true">
    {Array.from({ length: lines }, (_, index) => <Skeleton key={index} width={index === lines - 1 && lines > 1 ? '62%' : '100%'} height="0.9em" />)}
  </span>;
}
