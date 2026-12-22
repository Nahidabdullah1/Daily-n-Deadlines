// Standalone (APK/EXE) stand-in for @hatch/space-sdk/client.
//
// In the Muse Space these come from the SDK. In the native shells there is
// no Muse backend: the on-device store is the truth (see
// client/src/lib/storage/index.ts, isStandaloneNative), so the action
// client is never called — if it ever is, it fails loudly instead of
// pretending. prepare-web.mjs copies this file into the web bundle source
// and rewrites the two SDK imports to point here.

import { QueryClient } from "@tanstack/react-query";

export const spaceQueryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

export function createActionClient<T>(): T {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        return () => {
          throw new Error(
            `Muse action "${String(prop)}" called in the standalone app — this is a bug; standalone data lives on-device.`,
          );
        };
      },
    },
  ) as T;
}

export type ApiRequest<T, A extends keyof T> =
  T[A] extends (...args: infer P) => unknown ? P[0] : never;
export type ApiResponse<T, A extends keyof T> =
  T[A] extends (...args: never[]) => infer R ? Awaited<R> : never;
