// Prepare the standalone web bundle source (packaging/web-src) from the
// Space client (../client) — same UI, same math, same storage code.
//
// Only three mechanical rewrites, all verified below (the script fails
// loudly if a pattern stops matching, so a silent drift is impossible):
//   1. @hatch/space-sdk/client  -> ./stubs/sdk-client (no Muse backend)
//   2. @hatch/space-sdk/fields macro -> ./stubs/fields
//   3. main.tsx gains the Google Sign-In plugin registration import
//      (native shell only; harmless in a browser, it just registers).
//
// Run via `npm run build:web` (this + vite build -> packaging/dist-web).

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const packaging = join(here, "..");
const client = join(packaging, "..", "client");
const out = join(packaging, "web-src");

if (!existsSync(join(client, "src", "App.tsx"))) {
  console.error("prepare-web: ../client/src/App.tsx not found — run from the artifact folder layout (packaging/ beside client/).");
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "src", "stubs"), { recursive: true });
mkdirSync(join(out, "public"), { recursive: true });

cpSync(join(client, "src"), join(out, "src"), { recursive: true });
cpSync(join(client, "index.html"), join(out, "index.html"));
cpSync(join(client, "manifest.json"), join(out, "public", "manifest.json"));
cpSync(join(client, "icon.svg"), join(out, "public", "icon.svg"));
cpSync(join(packaging, "stubs", "sdk-client.ts"), join(out, "src", "stubs", "sdk-client.ts"));
cpSync(join(packaging, "stubs", "fields.ts"), join(out, "src", "stubs", "fields.ts"));
// Type-only backend contract, copied so the standalone bundle typechecks
// from a fresh clone (its lib import is re-pointed at the copied client).
{
  const contract = readFileSync(join(packaging, "..", "server", "src", "actions.ts"), "utf8");
  writeFileSync(join(out, "src", "stubs", "actions.ts"), contract);
}

let rewrites = 0;
function rewrite(file, pairs) {
  const path = join(out, "src", file);
  let text = readFileSync(path, "utf8");
  for (const [from, to] of pairs) {
    if (!text.includes(from)) {
      console.error(`prepare-web: pattern not found in ${file}:\n  ${from}\nThe client source changed — update packaging/scripts/prepare-web.mjs.`);
      process.exit(1);
    }
    text = text.split(from).join(to);
    rewrites++;
  }
  writeFileSync(path, text);
}

rewrite("main.tsx", [
  ['from "@hatch/space-sdk/client"', 'from "./stubs/sdk-client"'],
  [
    'import { App } from "./App";',
    'import { App } from "./App";\n// Native shell: registers the Google Sign-In plugin (no-op on web).\nimport "@capawesome/capacitor-google-sign-in";',
  ],
]);
rewrite("api.ts", [
  ['from "@hatch/space-sdk/client"', 'from "./stubs/sdk-client"'],
  ['from "../../server/src/actions"', 'from "./stubs/actions"'],
]);
rewrite("ui.tsx", [['from "../../server/src/actions"', 'from "./stubs/actions"']]);
rewrite("ui.tsx", [
  [
    'import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };',
    'import { actionFields } from "./stubs/fields";',
  ],
]);

// Standalone identity: real favicon + app name (the Space shell keeps
// its own empty-icon trick, which standalone builds do not need).
{
  const indexPath = join(out, "index.html");
  let html = readFileSync(indexPath, "utf8");
  for (const [from, to] of [
    ['<link rel="icon" href="data:," />', '<link rel="icon" type="image/svg+xml" href="./icon.svg" />'],
    ["<title>Focus — Today & Deadlines</title>", "<title>Daily &amp; Deadlines</title>"],
  ]) {
    if (!html.includes(from)) {
      console.error(`prepare-web: pattern not found in index.html:\n  ${from}`);
      process.exit(1);
    }
    html = html.split(from).join(to);
    rewrites++;
  }
  writeFileSync(indexPath, html);
}

// No other file may reference the Muse SDK at runtime.
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(ts|tsx)$/.test(name)) {
      const text = readFileSync(path, "utf8");
      const runtime = text.split("\n").filter(
        (line) => line.includes("@hatch/space-sdk")
          && !line.trimStart().startsWith("import type")
          && !line.trimStart().startsWith("//"),
      );
      if (runtime.length) {
        console.error(`prepare-web: runtime SDK import left in ${path}:\n  ${runtime.join("\n  ")}`);
        process.exit(1);
      }
    }
  }
}
walk(join(out, "src"));

console.log(`prepare-web: web-src ready (${rewrites} rewrites verified).`);
