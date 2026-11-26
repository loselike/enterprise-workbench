import { useEffect } from 'react';

export function useVisiblePolling(load: (signal: AbortSignal) => Promise<void>, interval: number,
  { enabled = true, refresh = 0 }: { enabled?: boolean; refresh?: number } = {},
) {
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    let request: AbortController | undefined;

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
          timer = window.setTimeout(poll, interval);
        }
      }
    }

    function stop() {
      window.clearTimeout(timer);
      request?.abort();
      request = undefined;
    }

    function syncVisibility() {
      if (document.hidden) stop();
      else void poll();
    }

    document.addEventListener('visibilitychange', syncVisibility);
    syncVisibility();
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      stop();
    };
  }, [load, interval, enabled, refresh]);
}
