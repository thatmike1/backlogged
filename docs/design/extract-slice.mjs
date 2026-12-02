// pulls the already-published slice content (docs/slice/index.html) into a fixture json
import { readFileSync, writeFileSync } from "node:fs";
const html = readFileSync(new URL("../slice/index.html", import.meta.url), "utf8");
const un = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"');
const played = [];
for (const sec of html.matchAll(/<section class="tier (t\d+)">([\s\S]*?)<\/section>/g)) {
  for (const f of sec[2].matchAll(/<figure class="cv[^"]*" title="([^"]*)">\s*<img src="([^"]*)"[\s\S]*?<span class="score">([^<]*)<\/span>\s*(?:<span class="tape">([^<]*)<\/span>)?/g)) {
    played.push({ name: un(f[1]), cover: f[2], r: f[3] === "–" ? null : Number(f[3]), note: f[4] ? un(f[4]) : null, tier: sec[1] });
  }
}
const lane = (label) => {
  const m = html.match(new RegExp(`<h4>${label}[\\s\\S]*?<div class="minis">([\\s\\S]*?)</div>`));
  return [...m[1].matchAll(/<img src="([^"]*)" title="([^"]*)"/g)].map((x) => ({ name: un(x[2]), cover: x[1] }));
};
const picks = [...html.matchAll(/<article class="pick[^"]*">\s*<img src="([^"]*)"[\s\S]*?<h3>([^<]*)<small>([^<]*)<\/small><\/h3>\s*(?:<span class="tape">([^<]*)<\/span>)?/g)].map((m) => ({ name: un(m[2].trim()), cover: m[1], year: m[3], note: m[4] ? un(m[4]) : null }));
const out = { source: "docs/slice/index.html (published on origin/night-1)", played, dropped: lane("Dropped"), skipped: lane("Never for me"), waiting: picks };
writeFileSync(new URL("./fixtures/slice.json", import.meta.url), JSON.stringify(out, null, 1));
console.log(played.length, out.dropped.length, out.skipped.length, picks.length);
