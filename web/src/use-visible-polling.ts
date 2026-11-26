import { useEffect } from 'react';

export function useVisiblePolling(load: (signal: AbortSignal) => Promise<void>, interval: number,
  { enabled = true, refresh = 0, eventURL }: { enabled?: boolean; refresh?: number; eventURL?: string } = {},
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
        events = new EventSource(eventURL);
        events.addEventListener('ready', update);
        events.addEventListener('update', update);
      }
      void poll();
    }

    document.addEventListener('visibilitychange', syncVisibility);
    syncVisibility();
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      stop();
    };
  }, [load, interval, enabled, refresh, eventURL]);
}
