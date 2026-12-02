/// <reference types="vite/client" />
import { lazy, Suspense } from 'react';
import { Route } from 'react-router-dom';

// the rating panel's demo page, only in `vite dev`; the production build drops it and its import
const RatingDemo = import.meta.env.DEV ? lazy(() => import('./rating-demo')) : null;

export const ratingDemoRoute = RatingDemo && (
  <Route path="/dev/rating-panel" element={<Suspense fallback={null}><RatingDemo /></Suspense>} />
);
