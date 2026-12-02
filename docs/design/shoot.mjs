// renders the comps to png with local headless chromium from file:// (no server).
// headless chromium will not size a window under 500px, so narrow widths render inside an iframe of the exact width
// and get cropped; pass 1 dumps the dom to read the page height (and catch horizontal overflow), pass 2 screenshots.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "bl-shoot-"));
const bin = process.env.CHROMIUM ?? "chromium";
const pages = (process.argv[2] ?? "discover,recall,game,shelf").split(",");
const widths = (process.argv[3] ?? "2560,1600,390").split(",").map(Number);
const base = ["--headless=new", "--hide-scrollbars", "--disable-gpu", "--no-first-run", "--allow-file-access-from-files", "--virtual-time-budget=15000", `--user-data-dir=${join(tmp, "profile")}`];
const run = (args) => execFileSync(bin, [...base, ...args], { encoding: "utf8", maxBuffer: 64e6, stdio: ["ignore", "pipe", "ignore"] });
mkdirSync(join(dir, "png"), { recursive: true });

for (const p of pages) {
  const url = `file://${join(dir, `${p}.html`)}`;
  for (const w of widths) {
    const dpr = w < 700 ? 2 : 1;
    const win = Math.max(w, 500);
    // host page: an iframe of exactly w css px, grown to its content height
    const host = join(tmp, `${p}-${w}.html`);
    writeFileSync(host, `<!doctype html><html><body style="margin:0;background:#fff"><iframe id="f" src="${url}" style="display:block;border:0;width:${w}px;height:1000px"></iframe>
<script>const f=document.getElementById("f");f.onload=()=>setTimeout(()=>{const d=f.contentDocument.documentElement;f.style.height=d.scrollHeight+"px";
setTimeout(()=>{document.body.dataset.h=d.scrollHeight;document.body.dataset.w=d.scrollWidth;document.body.dataset.vw=f.contentWindow.innerWidth},200)},400)</script></body></html>`);
    const dom = run([`--window-size=${win},1000`, `--force-device-scale-factor=${dpr}`, "--dump-dom", `file://${host}`]);
    const num = (k) => Number(dom.match(new RegExp(`data-${k}="(\\d+)"`))?.[1]);
    const h = num("h"), sw = num("w"), vw = num("vw");
    if (!h) throw new Error(`could not measure ${p} at ${w}`);
    if (vw !== w) console.warn(`VIEWPORT ${p}: wanted ${w}, got ${vw}`);
    if (sw > w) console.warn(`OVERFLOW ${p} at ${w}: content is ${sw}px wide`);
    const out = join(dir, "png", `${p}-${w}.png`);
    run([`--window-size=${win},${h}`, `--force-device-scale-factor=${dpr}`, `--screenshot=${out}`, `file://${host}`]);
    if (win !== w) execFileSync("magick", [out, "-crop", `${w * dpr}x${h * dpr}+0+0`, "+repage", out]);
    console.log(out, `${w}x${h}@${dpr}x`);
  }
}
