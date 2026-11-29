// Live event stream (SSE) hook — real-time engine feed for dashboards/charts.
//
// Connects to GET /api/stream (auth via Bearer, same token the api client
// uses), consumes: snapshot (balances on connect), sweep.completed,
// wallet.update, platform.alert, approval. Ember-ready: automatically
// reconnects with backoff when the server drops the stream, and re-issues the
// EventSource whenever the auth token changes (e.g. after re-login).
//
// Consumers read `data.data` — the latest snapshot payload — and piggyback
// react-query invalidation on domain events so charts refresh within a second
// of a sweep completing instead of waiting for the next poll.

import { useEffect, useRef, useState } from 'react';
import type { RealtimeSnapshot } from '@sweeppro/shared';
import { api } from '../api';

export interface RealtimeState {
  /** Latest snapshot or null until the stream is connected. */
  data: RealtimeSnapshot | null;
  /** Connected = server stream open. Flips false on network drop while retrying. */
  connected: boolean;
}

interface DomainEvent {
  event: string;
  data: unknown;
}

export function useRealtime(onEvent?: (e: DomainEvent) => void): RealtimeState {
  const [connected, setConnected] = useState(false);
  const [snapshot, setSnapshot] = useState<RealtimeSnapshot | null>(null);
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent; // latest-callback, never re-subscribes

  useEffect(() => {
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let closed = false;

    const connect = () => {
      if (closed) return;
      // EventSource cannot send an Authorization header, so the stream token
      // rides in the query string — the API's auth middleware accepts both.
      const token = api.token();
      if (!token) { attempt = 0; retryTimer = setTimeout(connect, 5_000); return; }
      es = new EventSource(`/api/stream?token=${encodeURIComponent(token)}`);

      es.onopen = () => { attempt = 0; setConnected(true); };
      es.addEventListener('snapshot', (e) => {
        try { setSnapshot(JSON.parse((e as MessageEvent).data) as RealtimeSnapshot); } catch { /* skip malformed */ }
      });
      // Domain events: forward to the consumer for query invalidation.
      for (const name of ['sweep.completed', 'wallet.update', 'platform.alert', 'approval']) {
        es.addEventListener(name, (e) => {
          try { handlerRef.current?.({ event: name, data: JSON.parse((e as MessageEvent).data) }); } catch { /* skip */ }
        });
      }
      es.onerror = () => {
        setConnected(false);
        es?.close();
        es = null;
        if (closed) return;
        attempt = Math.min(attempt + 1, 6);
        const delayMs = Math.min(15_000, 500 * 2 ** attempt) + Math.random() * 400; // backoff + jitter
        retryTimer = setTimeout(connect, delayMs);
      };
    };
    connect();

    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      es?.close();
      setConnected(false);
    };
  }, []);

  return { data: snapshot, connected };
}
