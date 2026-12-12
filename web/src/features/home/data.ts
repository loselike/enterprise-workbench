import { useEffect, useState } from 'react';
import { errorText, type Client } from '../../api';
type Read<T> = { data?: T; error?: string; retry: () => void };
export function useHomeData<T>(client: Client, path: string | null): Read<T> {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ path: string; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    client.json<T>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ path, revision, data });
    }).catch(cause => {
      if (!controller.signal.aborted) setResult({ path, revision, error: errorText(cause) });
    });
    return () => controller.abort();
  }, [client, path, revision]);

  const current = result?.path === path && result?.revision === revision ? result : undefined;
  return { data: current?.data, error: current?.error, retry: () => setRevision(value => value + 1) };
}
