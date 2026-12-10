import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';

/** Loads data once, and again on reload(). A failed load keeps the previous data and exposes the error. */
export function useResource<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(async (background = false) => {
    const mine = ++seq.current;
    if (!background) setLoading(true);
    try {
      const r = await loadRef.current();
      if (mine === seq.current) {
        setData(r);
        setError(null);
      }
    } catch (e) {
      if (mine === seq.current) setError(e);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, loading, reload, setData };
}

/** One action at a time: a double click must not repeat a create, rotate or delete. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const lock = useRef(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (lock.current) return undefined;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e);
      return undefined;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

/** Application id → name, best effort (empty when the list cannot be loaded). */
export function useAppNames(enabled = true): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    api<{ applications: { id: string; name: string }[] }>('GET', '/applications', undefined, { background: true })
      .then((r) => alive && setNames(Object.fromEntries(r.applications.map((a) => [a.id, a.name]))))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [enabled]);
  return names;
}
