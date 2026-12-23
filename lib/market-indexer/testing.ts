/** In-memory Store for the tests and the scripts. */
import type { Store } from "./engine.ts";

export function memoryStore(data = new Map<string, string>()): Store & { data: Map<string, string> } {
  return {
    data,
    get: (key) => data.get(key),
    range: (from, to, limit = Infinity) =>
      [...data].filter(([k]) => k >= from && k < to).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, limit),
    commit(changes) {
      for (const [key, value] of changes) {
        if (value === null) data.delete(key);
        else data.set(key, value);
      }
    },
  };
}
