import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export default function build() {
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const data = join(cwd, "data");
  mkdirSync(data, { recursive: true });
  const webRoot = mkdtempSync(join(data, "e2e-build-"));
  const cleanup = () => rmSync(webRoot, { recursive: true, force: true });
  try {
    // keep the Playwright bundle separate from rebuilds of the running app.
    execFileSync("npm", ["-w", "web", "run", "build", "--", "--outDir", webRoot], { cwd, stdio: "inherit" });
    process.env.BACKLOGGED_E2E_WEB_ROOT = webRoot;
  } catch (error) {
    cleanup();
    throw error;
  }
  return cleanup;
}
