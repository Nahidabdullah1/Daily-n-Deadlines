// Standalone stand-in for the @hatch/space-sdk/fields macro.
//
// In the Space, actionFields() bakes each server schema's input limits
// (maxLength etc.) into the inputs at build time. The native shells have
// no server schema; the same limits are still enforced where data is
// saved/merged, so inputs simply spread nothing here. A deep proxy makes
// FIELDS.upsertTodo.todo.subtasks.title resolve to {} at any depth.

const deepEmpty: unknown = new Proxy(
  {},
  {
    get: () => deepEmpty,
    ownKeys: () => [],
    getOwnPropertyDescriptor: () => undefined,
  },
);

type FieldTree<T> = T extends (...args: infer P) => unknown
  ? { [K in keyof P[0]]: FieldTree<P[0][K]> }
  : T extends readonly (infer U)[]
    ? FieldTree<U>
    : T extends object
      ? { [K in keyof T]: FieldTree<T[K]> }
      : Record<string, never>;

export function actionFields<T>(): { [K in keyof T]: FieldTree<T[K]> } {
  return deepEmpty as { [K in keyof T]: FieldTree<T[K]> };
}
