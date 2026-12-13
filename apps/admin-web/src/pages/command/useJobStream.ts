import { useEffect, useRef, useState } from 'react';
import { api, ApiFailure, type Job } from '../../api';
import type { StreamLine } from './types';

export type StreamMode = 'connecting' | 'live' | 'polling' | 'done';

/**
 * Follows one job. Uses the server-sent event stream (GET /jobs/:id/events) when the browser has
 * EventSource and the stream works; otherwise, or when it breaks, falls back to polling GET /jobs/:id
 * (the behaviour before 0.8.0), so a proxy that buffers or drops streams never blinds the owner.
 */
export function useJobStream(id: string, onFinished?: (j: Job) => void) {
  const [job, setJob] = useState<Job | null>(null);
  const [lines, setLines] = useState<StreamLine[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [mode, setMode] = useState<StreamMode>('connecting');
  const finished = useRef(onFinished);
  finished.current = onFinished;

  useEffect(() => {
    let stop = false;
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polled = false;
    const bySeq = new Map<number, StreamLine>();

    const isDone = (j: Job) => j.status === 'succeeded' || j.status === 'failed';
    const finish = (j: Job) => {
      setMode('done');
      finished.current?.(j);
    };

    const poll = async (failures: number) => {
      polled = true;
      try {
        const j = await api<Job>('GET', `/jobs/${id}`, undefined, { background: true });
        if (stop) return;
        setJob(j);
        setLines(null);
        setError(null);
        if (isDone(j)) return finish(j);
        failures = 0;
      } catch (e) {
        if (stop) return;
        setError(e);
        // A vanished job or a refused request will not fix itself: stop instead of hammering the API.
        if (e instanceof ApiFailure && e.status >= 400 && e.status < 500 && e.status !== 429) return;
        failures++;
      }
      timer = setTimeout(() => void poll(failures), Math.min(15_000, 1000 * 2 ** Math.min(failures, 4)));
    };

    const startPolling = () => {
      if (polled || stop) return;
      es?.close();
      es = null;
      setMode('polling');
      void poll(0);
    };

    const refreshJob = async () => {
      try {
        const j = await api<Job>('GET', `/jobs/${id}`, undefined, { background: true });
        if (stop) return null;
        setJob(j);
        return j;
      } catch (e) {
        if (!stop) setError(e);
        return null;
      }
    };

    void (async () => {
      const first = await refreshJob();
      if (stop) return;
      if (!first) return startPolling();
      if (isDone(first)) {
        setMode('done');
        finished.current?.(first);
        return;
      }
      if (typeof EventSource === 'undefined') return startPolling();
      const source = new EventSource(`/admin/v1/jobs/${id}/events`, { withCredentials: true });
      es = source;
      let opened = false;
      source.onopen = () => {
        opened = true;
        setMode('live');
      };
      source.addEventListener('line', (ev) => {
        const l = JSON.parse((ev as MessageEvent<string>).data) as StreamLine;
        bySeq.set(l.seq, l);
        setLines([...bySeq.values()].sort((a, b) => a.seq - b.seq));
      });
      source.addEventListener('status', (ev) => {
        const d = JSON.parse((ev as MessageEvent<string>).data) as { status: Job['status'] };
        setJob((prev) => (prev ? { ...prev, status: d.status } : prev));
      });
      source.addEventListener('end', () => {
        source.close();
        es = null;
        void refreshJob().then((j) => {
          if (stop) return;
          // `end` also comes when the session behind the stream was replaced (step-up) or ended: the job may still be running.
          if (j && isDone(j)) finish(j);
          else startPolling();
        });
      });
      // EventSource reconnects by itself; only a stream that never opened, or that the browser gave up on, falls back.
      source.onerror = () => {
        if (source.readyState === EventSource.CLOSED || !opened) startPolling();
      };
    })();

    return () => {
      stop = true;
      es?.close();
      clearTimeout(timer);
    };
  }, [id]);

  return { job, lines, error, mode };
}
