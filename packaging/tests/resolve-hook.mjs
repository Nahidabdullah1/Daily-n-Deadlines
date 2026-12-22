// Test-only module resolution, so plain Node can import the client source
// exactly as it ships (production code is never edited for tests):
//   * extensionless relative imports ("../../api") -> the .ts file, or
//     the folder's index.ts, mirroring the bundler's resolution;
//   * the Muse SDK specifiers -> the standalone stubs in ../stubs,
//     the same mapping tsconfig "paths" and prepare-web.mjs already use.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const STUBS = {
  "@hatch/space-sdk/client": new URL("../stubs/sdk-client.ts", import.meta.url).href,
  "@hatch/space-sdk/fields": new URL("../stubs/fields.ts", import.meta.url).href,
};

export async function resolve(specifier, context, nextResolve) {
  if (Object.hasOwn(STUBS, specifier)) {
    return { url: STUBS[specifier], shortCircuit: true };
  }
  const isRelative = specifier.startsWith("./") || specifier.startsWith("../");
  if (isRelative && !/\.[a-z0-9]+$/i.test(specifier) && context.parentURL) {
    for (const candidate of [`${specifier}.ts`, `${specifier}/index.ts`]) {
      const url = new URL(candidate, context.parentURL);
      if (existsSync(fileURLToPath(url))) return nextResolve(url.href, context);
    }
  }
  return nextResolve(specifier, context);
}
