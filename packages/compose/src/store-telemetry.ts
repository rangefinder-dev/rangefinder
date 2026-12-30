import type { Telemetry } from '@rangefinder-dev/ports';

/**
 * Wraps a store (or the platform store) so that each operation on it is counted and timed: how long
 * it took and whether it threw. Only the operation's name is recorded (a method of the store, a fixed
 * identifier in the code): never an argument, a key, a name or a result. The object looks as before;
 * a method that returns a promise is timed until it settles.
 */
export function measuredStore<T extends object>(
  store: T,
  telemetry: Telemetry,
  which: 'tenant' | 'platform',
): T {
  if (!telemetry.enabled) return store;
  const wrap = (target: object, path: string, depth: number): object =>
    new Proxy(target, {
      get(inner, property) {
        const value = Reflect.get(inner, property);
        if (typeof property !== 'string') return value;
        const name = path === '' ? property : `${path}.${property}`;
        if (typeof value === 'function') {
          if (property === 'close' || property === 'constructor') return value.bind(inner);
          return (...args: unknown[]) => time(name, () => value.apply(inner, args));
        }
        // One level of sub-objects (settings, vault, audit, journal, jobs): their methods are operations too.
        if (
          value !== null &&
          typeof value === 'object' &&
          depth < 1 &&
          !(value instanceof Map) &&
          !(value instanceof Buffer)
        ) {
          return wrap(value, name, depth + 1);
        }
        return value;
      },
    });

  const time = (name: string, run: () => unknown): unknown => {
    // "settings.all" is recorded as "settingsAll": the shape of an identifier, never more.
    const operation = name.replace(/\.([a-z])/g, (_all, letter: string) => letter.toUpperCase()).slice(0, 40);
    const started = performance.now();
    const done = (outcome: 'ok' | 'error') => {
      const attrs = { 'rangefinder.store': which, 'rangefinder.store.operation': operation };
      telemetry.record('rangefinder.store.duration', (performance.now() - started) / 1000, {
        ...attrs,
        'rangefinder.outcome': outcome,
      });
      if (outcome === 'error') telemetry.count('rangefinder.store.errors', 1, attrs);
    };
    try {
      const result = run();
      if (
        result !== null &&
        typeof result === 'object' &&
        typeof (result as Promise<unknown>).then === 'function'
      ) {
        return (result as Promise<unknown>).then(
          (value) => {
            done('ok');
            return value;
          },
          (error: unknown) => {
            done('error');
            throw error;
          },
        );
      }
      done('ok');
      return result;
    } catch (error) {
      done('error');
      throw error;
    }
  };
  return wrap(store, '', 0) as T;
}
