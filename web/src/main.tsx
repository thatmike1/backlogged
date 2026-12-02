import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient } from "@tanstack/react-query";
import App from "./app";
import { persistCache, restoreCache } from "./backlogged/persist";
import "./backlogged/style.css";

const client = new QueryClient({
  defaultOptions: {
    // a refetch on focus would reshuffle picks and decks under him; queries that want it opt in
    queries: { refetchOnWindowFocus: false, retry: 1 },
  },
});

// the last visit's shelf goes into the cache before the first render, so a return visit paints at once
void restoreCache(client).then(() => {
  persistCache(client);
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App client={client} />
    </React.StrictMode>,
  );
});
