export type Client = {
  json: <T>(path: string, options?: RequestInit) => Promise<T>;
  revalidate: <T>(path: string, etag: string, signal: AbortSignal) => Promise<{ data: T; etag: string } | null>;
  blob: (path: string, options?: RequestInit) => Promise<Blob>;
  download: (path: string, filename: string) => Promise<void>;
  upload: (path: string, file: File, signal: AbortSignal, progress: (percent: number) => void, headers?: Record<string, string>) => Promise<void>;
};

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function createClient(token?: string, onUnauthorized?: () => void): Client {
  function responseError(status: number, body: { error?: unknown } | null) {
    if (status === 401) onUnauthorized?.();
    const reason = body?.error;
    return new ApiError(typeof reason === 'string' && !reason.includes('_') ? reason : '请求失败，请重试', status);
  }

  async function request(path: string, init?: RequestInit) {
    const headers = new Headers(init?.headers);
    if (token) headers.set('Authorization', 'Bearer ' + token);
    const url = new URL('api' + path, window.location.href);
    const response = await fetch(url, { ...init, headers });
    if (response.status === 304 && headers.has('If-None-Match')) return response;
    if (!response.ok) {
      throw responseError(response.status, await response.json().catch(() => null));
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
    upload(path, file, signal, progress, headers) {
      return new Promise<void>((resolve, reject) => {
        if (signal.aborted) { reject(signal.reason); return; }
        const xhr = new XMLHttpRequest();
        const abort = () => xhr.abort();
        xhr.open('POST', new URL('api' + path, window.location.href));
        xhr.responseType = 'json';
        for (const [name, value] of Object.entries(headers ?? {})) xhr.setRequestHeader(name, value);
        if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
        xhr.upload.onprogress = event => progress(Math.min(99, Math.floor(event.loaded * 100 / file.size)));
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) resolve();
          else reject(responseError(xhr.status, xhr.response));
        };
        xhr.onerror = () => reject(new Error('网络连接中断，请重试。'));
        xhr.onabort = () => reject(signal.reason);
        xhr.onloadend = () => signal.removeEventListener('abort', abort);
        signal.addEventListener('abort', abort, { once: true });
        xhr.send(file);
      });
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

export function requestID() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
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
  const local = new Date(today.getTime() + 8 * 3600000);
  const previous = new Date(local.getUTCFullYear(), local.getUTCMonth() - 1, 1);
  return previous.getFullYear() + '-' + String(previous.getMonth() + 1).padStart(2, '0');
}

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
export const money = (cents: number) => currency.format(cents / 100);
