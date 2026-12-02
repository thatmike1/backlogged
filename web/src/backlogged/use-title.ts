import { useEffect } from 'react';

/** sets the tab title to "<page> · Backlogged" while the page is open */
export function useTitle(page: string | undefined) {
  useEffect(() => {
    document.title = page ? `${page} · Backlogged` : 'Backlogged';
  }, [page]);
}
