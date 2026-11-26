export type Client = {
  json: <T>(path: string, options?: RequestInit) => Promise<T>;
  revalidate: <T>(path: string, etag: string, signal: AbortSignal) => Promise<{ data: T; etag: string } | null>;
  blob: (path: string, options?: RequestInit) => Promise<Blob>;
  download: (path: string, filename: string) => Promise<void>;
};

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function createClient(token?: string, onUnauthorized?: () => void): Client {
  async function request(path: string, init?: RequestInit) {
    const headers = new Headers(init?.headers);
    if (token) headers.set('Authorization', 'Bearer ' + token);
    const url = new URL('api' + path, window.location.href);
    const response = await fetch(url, { ...init, headers });
    if (response.status === 304 && headers.has('If-None-Match')) return response;
    if (!response.ok) {
      if (response.status === 401) onUnauthorized?.();
      const body = await response.json().catch(() => null);
      const reason = body?.error;
      throw new ApiError(typeof reason === 'string' && !reason.includes('_') ? reason : '请求失败，请重试', response.status);
    }
    return response;
  }

  return {
    async json<T>(path: string, options?: RequestInit) {
      return (await request(path, options)).json() as Promise<T>;
    },
    async revalidate<T>(path: string, etag: string, signal: AbortSignal) {
      const response = await request(path, { signal, headers: etag ? { 'If-None-Match': etag } : undefined });
      if (response.status === 304) return null;
      return { data: await response.json() as T, etag: response.headers.get('ETag') ?? '' };
    },
    async blob(path, options) {
      return (await request(path, options)).blob();
    },
    async download(path, filename) {
      downloadBlob(await (await request(path)).blob(), filename);
    },
  };
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function postJSON(value: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试';
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
});

export function displayTime(value: string) {
  return timeFormat.format(new Date(value));
}

export function defaultPerformanceMonth(today = new Date()) {
  const previous = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  return previous.getFullYear() + '-' + String(previous.getMonth() + 1).padStart(2, '0');
}

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
export const money = (cents: number) => currency.format(cents / 100);
