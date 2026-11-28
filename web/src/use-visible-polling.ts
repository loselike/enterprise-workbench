import { useEffect } from 'react';

export type LiveStatus = 'connecting' | 'live' | 'polling';

export function useVisiblePolling(load: (signal: AbortSignal) => Promise<void>, interval: number,
  { enabled = true, refresh = 0, eventURL, onLiveStatus }: {
    enabled?: boolean; refresh?: number; eventURL?: string; onLiveStatus?: (status: LiveStatus) => void;
  } = {},
) {
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    let request: AbortController | undefined;
    let events: EventSource | undefined;
    let pendingUpdate = false;

    async function poll() {
      if (document.hidden || request) return;
      window.clearTimeout(timer);
      const current = new AbortController();
      request = current;
      try {
        await load(current.signal);
      } finally {
        if (request === current) {
          request = undefined;
          if (pendingUpdate) {
            pendingUpdate = false;
            void poll();
          } else {
            timer = window.setTimeout(poll, interval);
          }
        }
      }
    }

    function update() {
      if (request) pendingUpdate = true;
      else void poll();
    }

    function stop() {
      events?.close();
      events = undefined;
      pendingUpdate = false;
      window.clearTimeout(timer);
      request?.abort();
      request = undefined;
    }

    function syncVisibility() {
      if (document.hidden) {
        stop();
        return;
      }
      if (eventURL && !events) {
        onLiveStatus?.('connecting');
        events = new EventSource(eventURL);
        events.addEventListener('ready', () => { onLiveStatus?.('live'); update(); });
        events.addEventListener('update', update);
        events.addEventListener('error', () => { onLiveStatus?.('polling'); update(); });
      }
      void poll();
    }

    document.addEventListener('visibilitychange', syncVisibility);
    syncVisibility();
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      stop();
    };
  }, [load, interval, enabled, refresh, eventURL, onLiveStatus]);
}
