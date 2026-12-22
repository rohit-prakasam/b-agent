import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";

/** Uses Playwright's headless browser. Set BROWSER_PATH to choose another one. */
export function launch(): Promise<Browser> {
  const fromEnv = process.env["BROWSER_PATH"];
  if (fromEnv) return chromium.launch({ executablePath: fromEnv });
  if (existsSync(chromium.executablePath())) return chromium.launch();
  // Fall back to an older headless build that is already installed.
  const root = join(process.env["LOCALAPPDATA"] ?? "", "ms-playwright");
  const dir = existsSync(root) ? readdirSync(root).filter((d) => d.startsWith("chromium_headless_shell-")).sort().at(-1) : undefined;
  const exe = dir ? readdirSync(join(root, dir), { recursive: true, encoding: "utf8" }).find((f) => /headless[-_]shell(\.exe)?$/.test(f)) : undefined;
  return dir && exe ? chromium.launch({ executablePath: join(root, dir, exe) }) : chromium.launch();
}
