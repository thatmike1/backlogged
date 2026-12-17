import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient } from "@tanstack/react-query";
import App from "./app";
import { Welcome } from "./backlogged/account";
import { getSession, startSession } from "./backlogged/session";
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/dynapuff";
import "./backlogged/style.css";

const element = document.getElementById("root");
if (!element) throw new Error("Missing application root.");
const root = ReactDOM.createRoot(element);

// retire the single-library cache. no private data is hydrated or written to disk.
try {
  indexedDB.deleteDatabase("backlogged");
  localStorage.removeItem("backlogged.unrated.later");
} catch {
  // blocked storage also prevents reading the previous cache
}

void getSession().then(({ user, demos }) => {
  startSession(user);
  const client = new QueryClient({
    defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
  });
  root.render(<React.StrictMode>
    {user ? <App client={client} user={user} /> : <Welcome demos={demos} />}
  </React.StrictMode>);
}).catch(() => {
  root.render(<main className="empty-content">
    <h1>Can’t reach Backlogged</h1>
    <p>Reload the page to try again.</p>
    <button className="press-button" onClick={() => window.location.reload()}>Reload</button>
  </main>);
});
