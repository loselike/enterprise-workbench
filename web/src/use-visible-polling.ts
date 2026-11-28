import { useEffect, useRef } from 'react';

export type LiveStatus = 'connecting' | 'live' | 'polling';

export function useVisiblePolling(load: (signal: AbortSignal) => Promise<void>, interval: number,
  { enabled = true, refresh = 0, eventURL, liveInterval = interval, onLiveStatus, onEvent }: {
    enabled?: boolean; refresh?: number; eventURL?: string; liveInterval?: number;
    onLiveStatus?: (status: LiveStatus) => void; onEvent?: () => void;
  } = {},
) {
  const updateRef = useRef<() => void>(undefined);
  const previousRefresh = useRef(refresh);
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    let request: AbortController | undefined;
    let events: EventSource | undefined;
    let pendingUpdate = false;
    let live = false;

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
            timer = window.setTimeout(poll, live ? liveInterval : interval);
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
      live = false;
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
        const changed = () => { update(); onEvent?.(); };
        events.addEventListener('ready', () => { live = true; onLiveStatus?.('live'); changed(); });
        events.addEventListener('update', changed);
        events.addEventListener('error', () => { live = false; onLiveStatus?.('polling'); changed(); });
      }
      void poll();
    }

    document.addEventListener('visibilitychange', syncVisibility);
    updateRef.current = update;
    syncVisibility();
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      updateRef.current = undefined;
      stop();
    };
  }, [load, interval, enabled, eventURL, liveInterval, onLiveStatus, onEvent]);
  useEffect(() => {
    if (previousRefresh.current !== refresh) updateRef.current?.();
    previousRefresh.current = refresh;
  }, [refresh]);
}
