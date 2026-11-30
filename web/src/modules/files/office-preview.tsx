import { useEffect, useId, useState } from 'react';
import { errorText, type Client } from '../../api';
import { Empty, Modal, Notice } from '../../ui';

type Editor = { destroyEditor: () => void };
type DocsAPI = { DocEditor: new (id: string, config: Record<string, unknown>) => Editor };
type Preview = {
  script: string;
  config: Record<string, unknown> & { documentType: string };
  firstPageTicket?: string;
};
const scripts = new Map<string, Promise<DocsAPI>>();
const warmEditors = new Set<string>();

function officeAPI(src: string) {
  const cached = scripts.get(src);
  if (cached) return cached;

  const loaded = new Promise<DocsAPI>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.referrerPolicy = 'no-referrer';
    script.onload = () => {
      const docs = (window as Window & { DocsAPI?: DocsAPI }).DocsAPI;
      if (docs?.DocEditor) resolve(docs);
      else {
        script.remove();
        reject(new Error('文档预览服务响应异常'));
      }
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('文档预览服务暂不可用'));
    };
    document.head.append(script);
  }).catch(error => {
    scripts.delete(src);
    throw error;
  });
  scripts.set(src, loaded);
  return loaded;
}

export default function OfficePreview({ client, id, name, close }: { client: Client; id: string; name: string; close: () => void }) {
  const mountId = useId();
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [firstPage, setFirstPage] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const firstPageRequest = new AbortController();
    let editor: Editor | undefined;
    let firstPageURL = '';
    const { signal } = controller;
    const endpoint = '/file-center/' + id + '/office';
    void client.json<Preview>(endpoint, { method: 'POST', signal }).then(async preview => {
      if (signal.aborted) return;
      const editorType = preview.script + ':' + preview.config.documentType;
      if (preview.firstPageTicket && !warmEditors.has(editorType)) {
        void client.blob(endpoint + '/first-page', {
          method: 'POST', signal: firstPageRequest.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket: preview.firstPageTicket }),
        }).then(blob => {
          if (firstPageRequest.signal.aborted || blob.type !== 'image/jpeg' || !blob.size) return;
          firstPageURL = URL.createObjectURL(blob);
          setFirstPage(firstPageURL);
        }).catch(() => { /* Keep loading the full viewer when the first page is unavailable. */ });
      }
      const docs = await officeAPI(preview.script);
      if (signal.aborted) return;
      editor = new docs.DocEditor(mountId, {
        ...preview.config,
        events: {
          onDocumentReady: () => {
            if (signal.aborted) return;
            warmEditors.add(editorType);
            firstPageRequest.abort();
            if (firstPageURL) URL.revokeObjectURL(firstPageURL);
            setFirstPage('');
            setReady(true);
          },
          onError: () => { if (!signal.aborted) setError('无法打开此文档，请关闭后重试。'); },
        },
      });
    }).catch(cause => { if (!signal.aborted) setError(errorText(cause)); });
    return () => {
      controller.abort();
      firstPageRequest.abort();
      if (firstPageURL) URL.revokeObjectURL(firstPageURL);
      editor?.destroyEditor();
    };
  }, [client, id, mountId]);

  return <Modal title={name + ' · 只读预览'} close={close}>
    <div className="office-preview">
      {!ready && firstPage && <div className="office-first-page" role="region" aria-label="第一页预览">
        <img src={firstPage} alt={name + ' · 第 1 页'} draggable={false} onContextMenu={event => event.preventDefault()} />
      </div>}
      {error ? <Notice>{error}</Notice> : !ready && <div className={firstPage ? 'office-loading office-loading-with-page' : 'office-loading'}>
        <Empty loading>正在打开文档…</Empty>
      </div>}
      <div className="office-preview-frame" aria-label="文档预览" inert={!ready}><div id={mountId} /></div>
    </div>
  </Modal>;
}
