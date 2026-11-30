import { useEffect, useState, type FormEvent } from 'react';
import { File, Folder, FolderOpen, Search } from 'lucide-react';
import { errorText, type Client } from '../../api';
import { Empty, Modal, Notice, SearchInput } from '../../ui';

export type FileMatch = { id: string; name: string; kind: 'file' | 'folder'; space: 'personal' | 'department';
  location: string[]; locationIds?: string[]; canLocate?: boolean; matchedName: boolean };

export function fileMatchPath(file: FileMatch) {
  return [file.space === 'department' ? '企业共享目录' : '个人文件', ...file.location].join(' / ');
}

export function FileSearch({ client, contentSearch, close, open, locate }: {
  client: Client; contentSearch: boolean; close: () => void; open: (file: FileMatch) => void; locate: (file: FileMatch) => void;
}) {
  const [input, setInput] = useState('');
  const [request, setRequest] = useState<{ query: string }>();
  const [rows, setRows] = useState<FileMatch[]>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ q: request.query });
    void client.json<FileMatch[]>('/file-center/search?' + params, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setRows(result);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(errorText(cause));
    });
    return () => controller.abort();
  }, [client, request]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!input.trim()) return;
    setRows(undefined);
    setError('');
    setRequest({ query: input.trim() });
  }

  return <Modal title="跨目录搜索" close={close} initialFocus='input[type="search"]'>
    <div className="operator-search">
      <form className="toolbar modal-toolbar" onSubmit={submit}>
        <SearchInput label="文件搜索关键词" value={input} onChange={setInput} placeholder={contentSearch ? '文件名、文件夹名或文档正文' : '文件名或文件夹名'} />
        <button className="button primary" disabled={!input.trim()}><Search size={16} />搜索</button>
      </form>
      {error && <Notice>{error}</Notice>}
      {request && !rows && !error && <Empty loading>正在搜索…</Empty>}
      {rows?.length === 0 && <Empty>未找到匹配的文件或文件夹</Empty>}
      {rows && rows.length > 0 && <ul className="search-results file-search-results">
        {rows.map(row => <li key={row.id}><button type="button" onClick={() => open(row)}>
          <span>{row.kind === 'folder' ? <Folder size={16} /> : <File size={16} />}</span>
          <span><strong>{row.name}</strong><small>{fileMatchPath(row)}{!row.matchedName && ' · 正文匹配'}</small></span>
        </button>{row.canLocate && row.locationIds?.length === row.location.length &&
          <button type="button" className="file-search-location" aria-label={'打开所在目录：' + row.name}
            onClick={() => locate(row)}><FolderOpen size={16} />所在目录</button>}</li>)}
      </ul>}
    </div>
  </Modal>;
}
