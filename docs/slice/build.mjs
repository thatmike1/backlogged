// builds the static slice page for backlogged from a json dump of the library
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const [, , dataPath, outPath] = process.argv;
const rows = JSON.parse(readFileSync(dataPath, "utf8"));
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const year = (t) => (t ? new Date(t * 1000).getFullYear() : "");

const played = rows.filter((r) => r.status === "played");
const tiers = [
  { key: "t10", label: "10", sub: "the canon", test: (r) => r.r >= 10 },
  { key: "t9", label: "9", sub: "would replay", test: (r) => r.r >= 9 && r.r < 10 },
  { key: "t8", label: "8", sub: "really good", test: (r) => r.r >= 8 && r.r < 9 },
  { key: "t7", label: "7", sub: "fine, glad I played", test: (r) => r.r >= 7 && r.r < 8 },
  { key: "t6", label: "6", sub: "and below", test: (r) => r.r == null || r.r < 7 },
];

const fmt = (r) => (r == null ? "–" : Number.isInteger(r) ? String(r) : String(r));

function cover(g, { open = false } = {}) {
  const note = g.notes ? `<span class="tape">${esc(g.notes)}</span>` : "";
  const picker = open
    ? `<div class="rate" role="group" aria-label="Rate ${esc(g.name)}">
        <div class="rate-head">Rate ${esc(g.name)}</div>
        <div class="chips">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button class="chip${n === Math.floor(g.r) ? " on" : ""}">${n}</button>`).join("")}<button class="chip half${g.r % 1 ? " on" : ""}">+½</button></div>
        <div class="rate-status"><button class="st on">Played</button><button class="st">Playing</button><button class="st">Dropped</button></div>
      </div>`
    : "";
  return `<figure class="cv${open ? " open" : ""}" title="${esc(g.name)}">
    <img src="${esc(g.cover)}" alt="" loading="lazy" />
    <span class="score">${fmt(g.r)}</span>
    ${note}
    <figcaption>${esc(g.name)}</figcaption>
    ${picker}
  </figure>`;
}

const tierHtml = tiers
  .map((t) => {
    const games = played.filter(t.test).sort((a, b) => (b.r ?? 0) - (a.r ?? 0) || a.name.localeCompare(b.name));
    return `<section class="tier ${t.key}">
      <header class="hang"><span class="num">${t.label}</span><span class="sub">${t.sub}</span><span class="count">${games.length} games</span></header>
      <div class="covers">${games.map((g) => cover(g, { open: g.name === "Deathloop" })).join("")}</div>
    </section>`;
  })
  .join("");

const by = (name) => rows.find((r) => r.name === name);
const picks = [
  { g: by("Outer Wilds"), why: "Your 10s are full of worlds you poke at until they make sense: Firewatch, The Stanley Parable, Deus Ex. This is the purest version of that, and you already know you should." },
  { g: by("Sleeping Dogs"), why: "Open-world crime with real melee. GTA V and Mad Max-style brawling sit high on your shelf, and it's short enough to finish." },
  { g: by("The Last of Us Part II"), why: "There's a note on your desk. Story-first like Ghost of Tsushima and RDR2, the two you said go past 10." },
];
const pickHtml = picks
  .map(
    ({ g, why }, i) => `<article class="pick${i === 0 ? " first" : ""}">
      <img src="${esc(g.cover)}" alt="" />
      <div class="pick-body">
        <h3>${esc(g.name)} <small>${year(g.rel)}</small></h3>
        ${g.notes ? `<span class="tape">${esc(g.notes)}</span>` : ""}
        <p>${esc(why)}</p>
        <div class="acts"><button class="btn ink">Start it</button><button class="btn">Not for me</button><button class="btn ghost">Already played</button></div>
      </div>
    </article>`,
  )
  .join("");

const dropped = rows.filter((r) => r.status === "dropped");
const skipped = rows.filter((r) => r.status === "skipped");
const backlogN = rows.filter((r) => r.status === "backlog").length;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>backlogged · slice</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400;12..96,600;12..96,800&family=DynaPuff:wght@500;700&display=swap" rel="stylesheet" />
<style>
:root{
  --ink:#1d1530; --paper:#f4f0fb; --muted:#6b6180;
  --t10:#ffc2b8; --t10s:#e2412f; --t9:#ffe0a3; --t9s:#c97f00; --t8:#c4f0d3; --t8s:#1f8f55;
  --t7:#c9e3ff; --t7s:#2a6fd1; --t6:#e2d8f7; --t6s:#7a4fd6; --grey:#e4e1ea;
}
*{box-sizing:border-box;margin:0}
body{font-family:"Bricolage Grotesque",system-ui,sans-serif;color:var(--ink);background:var(--paper);font-size:15px}
button{font:inherit;color:inherit;cursor:pointer}
.top{display:flex;align-items:center;gap:28px;padding:18px 28px;border-bottom:2px solid var(--ink);background:#fff;position:sticky;top:0;z-index:5}
.mark{font-family:DynaPuff;font-weight:700;font-size:30px;letter-spacing:-.5px}
.mark b{color:var(--t10s)}
.menu{display:flex;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);border-radius:10px;overflow:hidden;background:#fff}
.menu button{border:0;background:none;padding:9px 18px;font-weight:600}
.menu button+button{border-left:2px solid var(--ink)}
.menu button.on{background:var(--ink);color:#fff}
.menu button:hover:not(.on){background:var(--t6)}
.find{flex:1;max-width:560px;display:flex;align-items:center;gap:10px;border:2px solid var(--ink);border-radius:10px;padding:9px 14px;background:#fff}
.find span{color:var(--muted)}
.find kbd{margin-left:auto;font:600 12px "Bricolage Grotesque";border:1.5px solid var(--ink);border-radius:5px;padding:1px 6px}
.stats{margin-left:auto;display:flex;gap:22px;color:var(--muted)}
.stats strong{font-family:DynaPuff;font-size:22px;color:var(--ink);margin-right:4px}
.wrap{display:grid;grid-template-columns:minmax(360px,26%) 1fr;min-height:calc(100vh - 74px)}
aside{border-right:2px solid var(--ink);padding:26px 26px 40px;background:#fff}
aside h2{font-family:DynaPuff;font-weight:700;font-size:34px;line-height:1}
aside .lede{color:var(--muted);margin:8px 0 22px;line-height:1.45}
.pick{display:grid;grid-template-columns:96px 1fr;gap:14px;padding:16px 0;border-top:2px dashed #d6cfe3}
.pick.first{grid-template-columns:132px 1fr;border-top:0;padding-top:0}
.pick img{width:100%;border-radius:8px;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink)}
.pick h3{font-size:20px;font-weight:800;line-height:1.15}
.pick h3 small{font-weight:400;color:var(--muted);font-size:14px}
.pick p{margin:8px 0 12px;line-height:1.45}
.acts{display:flex;flex-wrap:wrap;gap:8px}
.btn{border:2px solid var(--ink);background:#fff;border-radius:8px;padding:6px 12px;font-weight:600;font-size:14px;box-shadow:3px 3px 0 var(--ink);transition:transform .08s,box-shadow .08s}
.btn:hover{transform:translate(-1px,-1px);box-shadow:4px 4px 0 var(--ink)}
.btn:active{transform:translate(2px,2px);box-shadow:1px 1px 0 var(--ink)}
.btn.ink{background:var(--ink);color:#fff}
.btn.ghost{box-shadow:none;border-color:transparent;text-decoration:underline;text-underline-offset:3px}
.tape{display:inline-block;background:#1d1530;color:#fff;font-size:12.5px;font-weight:600;padding:3px 8px;border-radius:3px;transform:rotate(-1.2deg);margin:6px 0 2px;letter-spacing:.2px}
main{min-width:0}
.tier{display:grid;grid-template-columns:150px 1fr;border-bottom:2px solid var(--ink)}
.hang{padding:18px 0 18px 26px;display:flex;flex-direction:column}
.num{font-family:DynaPuff;font-weight:700;font-size:96px;line-height:.85}
.sub{font-weight:600;margin-top:10px}
.count{color:var(--ink);opacity:.6;font-size:13.5px;margin-top:2px}
.covers{display:flex;flex-wrap:wrap;gap:14px;padding:18px 26px 22px 6px;align-content:flex-start}
.t10{background:var(--t10)} .t10 .num{color:var(--t10s)}
.t9{background:var(--t9)} .t9 .num{color:var(--t9s)}
.t8{background:var(--t8)} .t8 .num{color:var(--t8s)}
.t7{background:var(--t7)} .t7 .num{color:var(--t7s)}
.t6{background:var(--t6)} .t6 .num{color:var(--t6s)}
.cv{position:relative;width:104px}
.cv img{display:block;width:104px;height:139px;object-fit:cover;border-radius:7px;border:2px solid var(--ink);background:#fff;transition:transform .12s,box-shadow .12s}
.cv:hover img{transform:translate(-2px,-2px);box-shadow:5px 5px 0 var(--ink)}
.cv figcaption{font-size:12.5px;font-weight:600;line-height:1.2;margin-top:6px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.cv .score{position:absolute;top:-8px;right:-8px;font-family:DynaPuff;font-weight:700;font-size:15px;background:#fff;border:2px solid var(--ink);border-radius:999px;min-width:32px;height:32px;display:grid;place-items:center;padding:0 5px}
.cv .tape{position:absolute;left:-4px;top:104px;max-width:118px;font-size:11px;padding:2px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cv.open img{transform:translate(-2px,-2px);box-shadow:5px 5px 0 var(--ink)}
.rate{position:absolute;left:-10px;top:150px;z-index:4;width:276px;background:#fff;border:2px solid var(--ink);border-radius:12px;box-shadow:6px 6px 0 var(--ink);padding:12px}
.rate-head{font-weight:800;margin-bottom:8px}
.chips{display:grid;grid-template-columns:repeat(6,1fr);gap:6px}
.chip{font-family:DynaPuff;font-weight:700;border:2px solid var(--ink);background:#fff;border-radius:8px;height:34px}
.chip:hover{background:var(--t9)}
.chip.on{background:var(--ink);color:#fff}
.chip.half{font-size:13px}
.rate-status{display:flex;gap:6px;margin-top:10px}
.st{flex:1;border:2px solid var(--ink);border-radius:999px;background:#fff;padding:4px 0;font-weight:600;font-size:13px}
.st.on{background:var(--t8)}
.rest{display:grid;grid-template-columns:1fr 2fr}
.lane{background:var(--grey);padding:16px 26px 22px}
.lane+.lane{border-left:2px solid var(--ink)}
.lane h4{font-weight:800;font-size:17px}
.lane h4 span{font-weight:400;color:var(--muted)}
.minis{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
.minis img{width:46px;height:61px;object-fit:cover;border-radius:4px;border:1.5px solid var(--ink);filter:grayscale(1) contrast(.9);opacity:.75}
.minis img:hover{filter:none;opacity:1}
.note{position:fixed;right:16px;bottom:16px;background:var(--ink);color:#fff;padding:10px 14px;border-radius:10px;font-size:13px;max-width:320px;line-height:1.4}
</style></head>
<body>
<div class="top">
  <div class="mark">backlog<b>ged</b></div>
  <nav class="menu"><button class="on">Shelf</button><button>Up next</button><button>Recall</button></nav>
  <label class="find"><span>Add or find a game…</span><kbd>/</kbd></label>
  <div class="stats"><span><strong>${played.length}</strong>played</span><span><strong>${backlogN}</strong>waiting</span><span><strong>${skipped.length}</strong>never</span></div>
</div>
<div class="wrap">
  <aside>
    <h2>Up next</h2>
    <p class="lede">Picked from your ${backlogN} waiting games against what you rated 9 and up. Tap one away and the next slides in.</p>
    ${pickHtml}
  </aside>
  <main>
    ${tierHtml}
    <div class="rest">
      <section class="lane"><h4>Dropped <span>${dropped.length}</span></h4><div class="minis">${dropped.map((g) => `<img src="${esc(g.cover)}" title="${esc(g.name)}" alt="">`).join("")}</div></section>
      <section class="lane"><h4>Never for me <span>${skipped.length} · never recommended again</span></h4><div class="minis">${skipped.map((g) => `<img src="${esc(g.cover)}" title="${esc(g.name)}" alt="">`).join("")}</div></section>
    </div>
  </main>
</div>
<div class="note">Slice: static, your real library. Deathloop shows the rate popover you'd get on click. Up-next reasons are hand-written here, the app would generate them.</div>
</body></html>`;

mkdirSync(outPath.replace(/\/[^/]+$/, ""), { recursive: true });
writeFileSync(outPath, html);
console.log("wrote", outPath);
