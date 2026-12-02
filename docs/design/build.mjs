// builds the static design comps from fixture data only:
// fixtures/slice.json is the already-published slice content, fixtures/igdb-candidates.json holds public igdb facts
// for invented discover and recall candidates, and the 500+ shelf pads with generated fixture games.
// run: node docs/design/build.mjs   (then node docs/design/shoot.mjs for the pngs)
import { readFileSync, writeFileSync } from "node:fs";

const here = (p) => new URL(p, import.meta.url);
const slice = JSON.parse(readFileSync(here("./fixtures/slice.json"), "utf8"));
const cand = JSON.parse(readFileSync(here("./fixtures/igdb-candidates.json"), "utf8"));
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const P = (name) => {
  const g = slice.played.find((x) => x.name === name);
  if (!g) throw new Error(`not in slice: ${name}`);
  return g;
};
const C = (name) => {
  const g = cand[name];
  if (!g) throw new Error(`no candidate: ${name}`);
  return { name: g.igdb === "Deus Ex" ? "Deus Ex" : name, ...g };
};
const fmt = (r) => (r == null ? "–" : String(r));
const tierOf = (r) => (r >= 10 ? "t10" : r >= 9 ? "t9" : r >= 8 ? "t8" : r >= 7 ? "t7" : "t6");

// a named rated game inside a reason
const ref = (name) => {
  const g = P(name);
  return `<span class="ref"><img src="${esc(g.cover)}" alt="">${esc(g.name)}<i>${fmt(g.r)}</i></span>`;
};
// replaces [[Game]] in a reason string with a ref chip
const reason = (s) => esc(s).replace(/\[\[(.+?)\]\]/g, (_, n) => ref(n.replace(/&amp;/g, "&").replace(/&#39;/g, "'")));

const cover = (g, { w, score = true, note = true, caption = true, cls = "", extra = "" } = {}) => `<figure class="cv ${cls}"${w ? ` style="--w:${w}px"` : ""}>
  ${g.fx ? fxCover(g) : `<img src="${esc(g.cover)}" alt="" loading="eager">`}
  ${score && g.r !== undefined ? `<span class="score${Number.isInteger(g.r) ? " int" : ""}">${fmt(g.r)}</span>` : ""}
  ${note && g.note ? `<span class="tape">${esc(g.note)}</span>` : ""}
  ${caption ? `<figcaption>${esc(g.name)}</figcaption>` : ""}${extra}
</figure>`;

const rateBox = (name, on = null) => `<div class="rate" role="group" aria-label="Rate ${esc(name)}">
  <div class="rate-head">Played it: rate ${esc(name)}</div>
  <div class="chips">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button class="chip${n === on ? " on" : ""}">${n}</button>`).join("")}<button class="chip half">+½</button></div>
  <div class="rate-status"><button class="st on">Played</button><button class="st">Playing</button><button class="st">Dropped</button></div>
</div>`;

const top = (on) => `<div class="top">
  <div class="mark">backlog<b>ged</b></div>
  <nav class="menu">${["Discover", "Shelf", "Recall"].map((t) => `<button${t === on ? ' class="on"' : ""}>${t}</button>`).join("")}</nav>
  <label class="find"><span>Add or find a game…</span><kbd>/</kbd></label>
  <div class="stats">${on === "Shelf" ? `<span><strong>546</strong>played</span><span><strong>38</strong>waiting</span><span><strong>131</strong>never</span>` : `<span><strong>${slice.played.length}</strong>played</span><span><strong>12</strong>waiting</span><span><strong>${slice.skipped.length}</strong>never</span>`}</div>
</div>`;
const tabbar = (on) => `<nav class="tabbar">${["Discover", "Shelf", "Recall"].map((t) => `<button${t === on ? ' class="on"' : ""}>${t}</button>`).join("")}</nav>`;

const page = (title, on, body, note) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>backlogged · ${title}</title>
<link rel="stylesheet" href="tokens.css"><link rel="stylesheet" href="comp.css">
</head><body>
${top(on)}
${body}
${tabbar(on)}
${note ? `<footer class="fixture-note"><b>Design comp.</b> ${note}</footer>` : ""}
</body></html>`;

// ---------------- discover ----------------
const pick = (name, why, { lead = false, tag = null, played = false, gone = false } = {}) => {
  const g = C(name);
  return `<article class="pk${lead ? " lead" : ""}${gone ? " gone" : ""}">
    ${cover(g, { score: false, caption: false })}
    <div>
      ${tag ? `<span class="tape ${tag === "wildcard" ? "wtag" : ""}">${esc(tag)}</span>` : ""}
      <h3>${esc(g.name)} <small>${g.year ?? ""}</small></h3>
      <div class="meta">${esc(g.genres.slice(0, 2).join(" · "))}${g.platforms.length ? ` · ${esc(g.platforms.slice(0, 3).join(", "))}` : ""}</div>
      <p>${reason(why)}</p>
      <div class="acts"><button class="btn ink">Want it</button><button class="btn">Not for me</button><button class="btn ghost">Played it</button></div>
    </div>
    ${played ? rateBox(g.name) : ""}
  </article>`;
};

const dLane = (cls, num, sub, count, picks) => `<section class="lane ${cls}">
  <header class="hang"><span class="num">${num}</span><span class="sub">${sub}</span><span class="count">${count}</span></header>
  <div class="picks">${picks.join("")}</div>
</section>`;

const waiting = slice.waiting;
const discover = page(
  "discover",
  "Discover",
  `<header class="d-head">
    <h1>Discover</h1>
    <p>New games pulled from what you rated. Each one says which of your games it leans on. Want it puts it on the desk, Not for me buries it for good, Played it asks for a number.</p>
    <div class="waiting">${waiting.map((g) => `<img src="${esc(g.cover)}" alt="" title="${esc(g.name)}">`).join("")}<span><span class="dp">12</span> already waiting<br><u>open the desk</u></span></div>
  </header>
  ${dLane("t10", "10", "because of<br>your canon", "5 picks", [
    pick("Weird West", "Made by the director of Dishonored. You gave [[Dishonored]], [[Dishonored 2]] and [[Deus Ex: Human Revolution]] a 10 each: this is the same play-it-your-way systems sandbox, seen from above, in a cursed western that sits right next to [[Red Dead Redemption 2]].", { lead: true }),
    pick("Mafia: The Old Country", "[[Mafia II]] and [[Mafia: Definitive Edition]] both sit at 10. Same linear crime story, now 1900s Sicily, with the period feel of [[Kingdom Come: Deliverance II]]."),
    pick("Hitman: Blood Money", "Three 10s for [[Hitman]], [[Hitman 2]] and [[Hitman 3]], each with \"love the speedruns\". This is the one their levels grew out of, and it still has a speedrun scene.", { played: true }),
    pick("The Beginner's Guide", "From the writer of [[The Stanley Parable]]. Short, odd and about the person who made it, like [[Firewatch]]. One evening."),
    pick("Balatro", "[[Slay the Spire]] is your only roguelike at 10, and [[Vampire Survivors]] got an 8.5 for \"played early\". Balatro is the deckbuilder both of their crowds moved to."),
  ])}
  ${dLane("t9", "9", "because of<br>your replays", "4 picks", [
    pick("Assassin's Creed Shadows", "[[Assassin's Creed Odyssey]] and [[Assassin's Creed Unity]] are 9s, \"very beautiful\". Shorter than [[Assassin's Creed Valhalla]], which you found drawn out."),
    pick("Grow Up", "[[Grow Home]] is a 9: \"great series with red robot BUD\". This is the rest of the series. BUD again, on a bigger planet."),
    pick("Rogue Legacy 2", "[[Dead Cells]] at 9 beat [[Hades]] at 7.5 for you. This one leans the Dead Cells way: platforming first, and every run feeds the castle.", { gone: true }),
    pick("Road 96", "[[Life is Strange]] 9 and [[A Way Out]] 9.5. A road trip built on choices, told in short chapters, with no combat."),
  ])}
  ${dLane("wild", "?", "wildcard,<br>off your map", "2 picks", [
    pick("Pentiment", "Nothing on your shelf looks like this: a murder mystery in a 1500s Bavarian village, told in ink. The pull is place. Your note on [[Deus Ex: Mankind Divided]] is \"Prague setting\", and [[Kingdom Come: Deliverance II]] is a 10.", { tag: "wildcard" }),
    pick("Dredge", "You skip most horror, but [[The Last of Us]] got a 9 \"even tho scary at times\". This is a calm fishing game until it isn't, and it's ten hours long.", { tag: "wildcard" }),
    `<div class="pk roll"><span class="dp">Deal another wildcard</span><p>One a day by default. So far you wanted 3 and passed on 5. They stay off your map either way.</p><button class="btn">Deal one</button></div>`,
  ])}`,
  "Reasons name games from the published slice. The candidates and their reasons are invented fixture data, with covers and facts from IGDB. Hitman: Blood Money shows the Played it popover, Rogue Legacy 2 the Not for me state.",
);

// ---------------- recall ----------------
const queue = ["Red Dead Redemption", "Assassin's Creed II", "Assassin's Creed Brotherhood", "Hitman: Blood Money"].map(C);
const now = C("Red Dead Redemption");
const rated = [
  { ...C("Saints Row 2"), r: 8.5 },
  { ...C("Grand Theft Auto: San Andreas"), r: 9 },
  { ...C("Max Payne 2: The Fall of Max Payne"), r: 8 },
];
const recallLanes = [
  ["t10", "10", "the canon"],
  ["t9", "9", "would replay"],
  ["t8", "8", "really good"],
  ["t7", "7", "fine"],
  ["t6", "6", "and below"],
];
const landLane = ([cls, num, sub]) => {
  const mine = slice.played.filter((g) => g.tier === cls);
  const fresh = rated.filter((g) => tierOf(g.r) === cls);
  const show = mine;
  return `<section class="lane ${cls}">
    <header class="hang"><span class="num">${num}</span><span class="sub">${sub}</span><span class="count">${mine.length + fresh.length} games</span></header>
    <div class="covers">${fresh.map((g) => cover(g, { cls: "new", caption: false, note: false })).join("")}${show.map((g) => cover(g, { caption: false, note: false })).join("")}${mine.length > show.length ? `<span class="more">+${mine.length - show.length} more</span>` : ""}</div>
  </section>`;
};
const recall = page(
  "recall",
  "Recall",
  `<div class="r-wrap">
    <section class="r-deck">
      <div><h1>Recall</h1><p class="lede">Have you played these? Tap a number and the next one comes up. Your shelf on the right fills in as you go.</p></div>
      <div class="r-batches"><span class="tape">open-world crime, 2003 to 2011</span><span class="tape off">stealth</span><span class="tape off">roguelikes</span><span class="tape off">co-op with gf</span><span class="tape off">released 2015</span><span class="tape off">+ pick a batch</span></div>
      <div class="r-progress"><span><span class="dp">5</span> of <span class="dp">12</span></span><span class="bar"><i style="width:8.3%;background:var(--t8s)"></i><i style="width:8.3%;background:var(--t9s)"></i><i style="width:8.3%;background:var(--t8s)"></i><i style="width:8.3%;background:var(--muted)"></i></span><span>3 rated, 1 never</span></div>
      <div class="r-card">
        <div class="r-stack">${queue
          .slice(1, 3)
          .reverse()
          .map((g, i) => `<img class="q${2 - i}" src="${esc(g.cover)}" alt="">`)
          .join("")}<img class="now" src="${esc(now.cover)}" alt=""></div>
        <div class="r-q">
          <h2>${esc(now.name)}</h2>
          <div class="meta">${now.year} · ${esc(now.genres.slice(0, 2).join(", "))} · ${esc(now.platforms.slice(0, 2).join(", "))}</div>
          <span class="tape r">its sequel is one of your 10s</span>
          <div class="ask">Played it? How was it?</div>
        </div>
        <div class="r-thumb" style="grid-column:1/-1">
          <div class="bigchips">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button class="chip"><small>${n === 10 ? 0 : n}</small>${n}</button>`).join("")}</div>
          <div class="r-other"><button class="btn">Never played<kbd>N</kbd></button><button class="btn">Not for me<kbd>X</kbd></button><button class="btn">Want it<kbd>W</kbd></button><button class="btn">+½<kbd>.</kbd></button><button class="btn ghost">undo last</button></div>
        </div>
      </div>
      <div class="r-log"><h4>This batch so far</h4><ul>
        ${rated.map((g) => `<li><img src="${esc(g.cover)}" alt=""><span>${esc(g.name)}</span><b>${g.r}</b></li>`).join("")}
        <li><img src="${esc(C("L.A. Noire").cover)}" alt=""><span>L.A. Noire</span><b class="no">never played</b></li>
      </ul></div>
    </section>
    <section class="r-land">
      <div class="r-land-head"><h3>Where they land</h3><span>Your shelf, filling in as you rate. The ringed ones came from this batch.</span></div>
      ${recallLanes.map(landLane).join("")}
    </section>
  </div>`,
  "The shelf lanes are the published slice. The batch games and the three ratings in it are invented fixture data, with covers from IGDB.",
);

// ---------------- game ----------------
const dish = P("Dishonored");
const dishFacts = cand["Dishonored"];
const sim = (name, why) => {
  const g = C(name);
  return `<article class="pk">${cover(g, { score: false, caption: false })}<div>
    <h3>${esc(g.name)} <small>${g.year ?? ""}</small></h3>
    <p>${reason(why)}</p>
    <div class="acts"><button class="btn ink">Want it</button><button class="btn">Not for me</button><button class="btn ghost">Played it</button></div>
  </div></article>`;
};
const onShelf = ["Dishonored 2", "Dishonored: Death of the Outsider", "Deus Ex: Human Revolution", "Hitman 3", "Deus Ex: Mankind Divided", "Thief", "BioShock Infinite", "Half-Life 2"].map(P);
const saidNo = [
  ...slice.dropped.filter((g) => ["Prey"].includes(g.name)).map((g) => ({ ...g, tag: "dropped" })),
  ...slice.skipped.filter((g) => ["Black Mesa", "Wolfenstein II: The New Colossus", "Soma", "Spec Ops: The Line"].includes(g.name)).map((g) => ({ ...g, tag: "never" })),
];
const game = page(
  "game · Dishonored",
  "Shelf",
  `<section class="g-hero t10">
    <div class="g-num"><span class="num">10</span><span class="sub">the canon</span><span class="count">1 of 24 tens<br>rated 10 · played</span></div>
    <div class="g-cover"><img src="${esc(dish.cover)}" alt=""></div>
    <div class="g-main">
      <h1>Dishonored</h1>
      <div class="meta">2012 · Arkane Studios <span>· ${esc(dishFacts.platforms.join(", "))}</span></div>
      <div class="tags">${["Stealth", "Immersive sim", "Adventure", "Role-playing"].map((t) => `<span class="pill">${t}</span>`).join("")}</div>
      <span class="tape">${esc(dish.note)}</span>
      <p class="sum">${esc(dishFacts.summary)}</p>
    </div>
    <aside class="g-ctrl">
      <h4>Your rating</h4>
      <div class="chips">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button class="chip${n === 10 ? " on" : ""}">${n}</button>`).join("")}<button class="chip half">+½</button></div>
      <div class="rate-status"><button class="st on">Played</button><button class="st">Playing</button><button class="st">Dropped</button></div>
      <div class="notebox">${esc(dish.note)}</div>
      <div class="series"><h4>The rest of the series</h4><div>${["Dishonored 2", "Dishonored: Death of the Outsider"].map((n) => cover(P(n), { note: false, caption: true })).join("")}</div></div>
    </aside>
  </section>
  <header class="g-sim-head"><h2>Similar games</h2><p>From IGDB's similar list, split by where they already sit for you.</p></header>
  <div class="g-rows">
    <section class="lane" style="background:var(--paper)"><header class="hang"><span class="num" style="color:var(--ink)">✓</span><span class="sub">already on<br>your shelf</span><span class="count">${onShelf.length} games, your scores</span></header>
      <div class="covers">${onShelf.map((g) => cover(g, { note: false })).join("")}</div></section>
    <section class="lane" style="background:var(--card)"><header class="hang"><span class="num" style="color:var(--ink)">+</span><span class="sub">new to you</span><span class="count">4 games, never rated</span></header>
      <div class="g-new">
        ${sim("Thief II: The Metal Age", "The game Dishonored is quoted from. [[Thief]] got a 7, but your note says you liked watching it more than playing it, and this one plays better.")}
        ${sim("Deus Ex", "The original of [[Deus Ex: Human Revolution]] (10). Old and rough, but it's the one all of these come from.")}
        ${sim("Arx Fatalis", "Arkane's first game. Dungeon-bound, so less [[Dishonored 2]] and more [[The Elder Scrolls V: Skyrim]] underground.")}
        ${sim("Gloomwood", "A stealth game built around Thief, made after Dishonored. Short and moody, with [[Dishonored: Death of the Outsider]] pacing.")}
      </div></section>
    <section class="lane tg g-no"><header class="hang"><span class="num" style="color:var(--muted)">×</span><span class="sub">you said no</span><span class="count">5 games, won't come back</span></header>
      <div class="covers">${saidNo.map((g) => cover({ ...g, note: g.tag }, { score: false })).join("")}</div></section>
  </div>`,
  "Dishonored, its rating and its note, plus the shelf and dropped/never games, are from the published slice. The summary comes from IGDB. The new-to-you reasons are invented fixture data.",
);

// ---------------- shelf 500+ ----------------
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const A = ["Hollow", "Salt", "Neon", "Paper", "Iron", "Quiet", "Feral", "Velvet", "Static", "Copper", "Lantern", "Glass", "Wild", "Sunken", "Last", "Midnight", "Tin", "Brass", "Pale", "Crimson", "Orbit", "Little", "Northern", "Rust", "Silent", "Clockwork", "Hidden", "Broken", "Golden", "Frozen"];
const N = ["Meridian", "Harbor", "Saints", "Courier", "Engine", "Kingdom", "Atlas", "Hollow", "Signal", "Tide", "Circuit", "Garden", "Frontier", "Run", "Protocol", "Choir", "Outpost", "Heist", "Drift", "Crown", "Pilgrim", "Machine", "Caravan", "Arcade", "Valley", "Relay", "Lighthouse", "Rebellion", "Station", "Orchard"];
const SUF = ["", "", "", " II", " 3", ": Rebirth", " Zero", " Tactics", ": Origins", " Deluxe"];
const FXC = ["#ff9b8a", "#ffd27a", "#9fe3b8", "#9cc8ff", "#c7b3f5", "#f4f0fb", "#ffb3d1", "#b8ecec", "#ffe9c2", "#d0d6e0"];
const FXP = [
  (c) => `linear-gradient(180deg, ${c} 0 55%, #1d1530 55% 58%, ${c} 58%)`,
  (c) => `radial-gradient(circle at 70% 30%, #fff 0 18%, ${c} 19%)`,
  (c) => `repeating-linear-gradient(-45deg, ${c} 0 8px, rgba(255,255,255,.55) 8px 12px)`,
  (c) => `linear-gradient(135deg, ${c} 0 50%, #1d1530 50% 52%, #fff 52%)`,
  (c) => `conic-gradient(from 200deg at 30% 70%, ${c}, #fff, ${c})`,
];
const fxCover = (g) => `<div class="fx" style="--fxp:${g.fxp}"><b>${esc(g.name)}</b></div>`;
const used = new Set(slice.played.map((g) => g.name));
const inventGames = (n, lo, hi, step = 0.5) =>
  Array.from({ length: n }, () => {
    let name;
    do name = `${A[Math.floor(rnd() * A.length)]} ${N[Math.floor(rnd() * N.length)]}${SUF[Math.floor(rnd() * SUF.length)]}`;
    while (used.has(name));
    used.add(name);
    const c = FXC[Math.floor(rnd() * FXC.length)];
    const r = Math.min(hi, lo + Math.floor((rnd() * (hi - lo + step)) / step) * step);
    return { name, r, fx: true, fxp: FXP[Math.floor(rnd() * FXP.length)](c), note: rnd() < 0.08 ? "fixture note" : null };
  });
const shelfTiers = [
  { cls: "t10", num: "10", sub: "the canon", real: slice.played.filter((g) => g.tier === "t10"), fake: inventGames(14, 10, 10), cap: 0 },
  { cls: "t9", num: "9", sub: "would replay", real: slice.played.filter((g) => g.tier === "t9"), fake: inventGames(52, 9, 9.75, 0.25), cap: 0 },
  { cls: "t8", num: "8", sub: "really good", real: slice.played.filter((g) => g.tier === "t8"), fake: inventGames(112, 8, 8.5), cap: 2 },
  { cls: "t7", num: "7", sub: "fine, glad I played", real: slice.played.filter((g) => g.tier === "t7"), fake: inventGames(143, 7, 7.5), cap: 2 },
  { cls: "t6", num: "6", sub: "and below", real: slice.played.filter((g) => g.tier === "t6"), fake: inventGames(129, 2, 6.5), list: true },
];
const shelfLane = (t) => {
  const all = [...t.real, ...t.fake].sort((a, b) => (b.r ?? 0) - (a.r ?? 0) || a.name.localeCompare(b.name));
  if (t.list) {
    return `<section class="lane ${t.cls}" id="${t.cls}"><header class="hang"><span class="num">${t.num}</span><span class="sub">${t.sub}</span><span class="count">${all.length} games · as a list</span></header>
      <div class="s-list">${all.map((g) => `<div><b>${fmt(g.r)}</b><span>${esc(g.name)}${g.note && !g.fx ? ` <em>· ${esc(g.note)}</em>` : ""}</span></div>`).join("")}<p class="more-m">+${all.length - 30} more in this lane</p></div></section>`;
  }
  // capped lanes show a fixed slice and a "+N more" tile; the cap is tuned to fill two rows at 1600 and ~one and a half at 2560
  const show = t.cap ? all.slice(0, 46) : all;
  const more = all.length - show.length;
  return `<section class="lane ${t.cls}" id="${t.cls}"><header class="hang"><span class="num">${t.num}</span><span class="sub">${t.sub}</span><span class="count">${all.length} games</span></header>
    <div class="covers">${show.map((g) => cover(g, { caption: false, note: false, extra: g.note ? '<span class="pin" title="has a note"></span>' : "" })).join("")}${more ? `<span class="more d"><span><b>+${more}</b>more</span></span>` : ""}${all.length > 23 ? `<span class="more m"><span><b>+${all.length - 23}</b>more</span></span>` : ""}</div></section>`;
};
const counts = shelfTiers.map((t) => t.real.length + t.fake.length);
const total = counts.reduce((a, b) => a + b, 0);
const neverFake = inventGames(59, 0, 0).map((g) => ({ ...g, r: undefined }));
const shelf = page(
  "shelf · 500+",
  "Shelf",
  `<div class="s-wrap">
    <aside class="s-rail">
      <h2>Shelf</h2>
      <div class="seg"><button>Covers</button><button class="on">Compact</button><button>List</button></div>
      <nav class="idx">${shelfTiers.map((t, i) => `<a href="#${t.cls}" class="${t.cls}${i === 1 ? " on" : ""}" style="background:${i === 1 ? "" : "transparent"}"><span class="hn">${t.num}</span><span class="lbl">${t.sub}</span><small>${counts[i]}</small></a>`).join("")}
        <a href="#rest"><span class="hn" style="color:var(--muted)">×</span><span class="lbl">dropped, never</span><small>${slice.dropped.length + slice.skipped.length + neverFake.length}</small></a></nav>
      <label>Only show</label>
      <div class="flt"><span class="tape">has a note</span><span class="tape off">co-op</span><span class="tape off">open world</span><span class="tape off">roguelike</span><span class="tape off">2010s</span><span class="tape off">+ filter</span></div>
      <label>Sort inside a lane</label>
      <div class="flt"><span class="tape">score</span><span class="tape off">recent</span><span class="tape off">A to Z</span></div>
    </aside>
    <main class="s-main">
      ${shelfTiers.map(shelfLane).join("")}
      <div class="s-rest" id="rest">
        <section><h4>Dropped <span>${slice.dropped.length}</span></h4><div class="minis">${slice.dropped.map((g) => `<img src="${esc(g.cover)}" alt="">`).join("")}</div></section>
        <section><h4>Never for me <span>${slice.skipped.length + neverFake.length} · never recommended again</span></h4><div class="minis">${slice.skipped.map((g) => `<img src="${esc(g.cover)}" alt="">`).join("")}<span class="pill" style="align-self:center">+${neverFake.length} more</span></div></section>
      </div>
    </main>
  </div>`,
  `Fixture shelf of ${total} played games: the 96 with real covers are the published slice, and the drawn covers are invented games. Integer scores show on hover. A dark corner means the game has a note.`,
);

for (const [f, html] of Object.entries({ "discover.html": discover, "recall.html": recall, "game.html": game, "shelf.html": shelf })) {
  writeFileSync(here(`./${f}`), html.replace(/[ \t]+$/gm, ""));
  console.log("wrote", f);
}
console.log("shelf total", total, counts);
