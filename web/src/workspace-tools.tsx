import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ChevronRight, FileText, MessageSquare, BriefcaseBusiness } from 'lucide-react';
import { displayTime, errorText, type Client } from './api';
import { Empty, Modal, Notice, SearchInput } from './ui';
import type { Destination } from './main';
import { fileMatchPath, type FileMatch } from './modules/files/file-search';

export type Message = { id: number; sender: string; body: string; createdAt: string };
type ConversationMatch = { id: number; thread: string; title: string; sender: string; snippet: string; createdAt: string };
export type SharedFile = { id: string; name: string; uploader: string; size: number; createdAt: string };
export type CaseRow = { id: string; sourceId: string; serial: string; batch: string; assignee: string | null };

const groups = ['cases', 'files', 'messages'] as const;
type SearchGroup = typeof groups[number];
type Result = { title: string; description: string; target: Destination & { module: SearchGroup } };
const icons = { messages: MessageSquare, files: FileText, cases: BriefcaseBusiness };
const groupNames = { cases: '案件', files: '文件', messages: '会话消息' };

function Results({ results, navigate, grouped = false }: {
  results: Result[]; navigate: (target: Destination) => void; grouped?: boolean;
}) {
  return <ul className="search-results">
    {results.map(({ title, description, target }) => {
      const Icon = icons[target.module];
      return <li key={target.module + ':' + target.item}>
        <button onClick={() => navigate(target)}>
          <span className="result-icon"><Icon size={17} aria-hidden="true" /></span>
          <span className="result-copy"><strong>{title}</strong><small>{description}</small></span>
          {!grouped && <span className="result-type">{groupNames[target.module]}</span>}<ChevronRight size={16} aria-hidden="true" />
        </button>
      </li>;
    })}
  </ul>;
}

export function WorkspaceSearch({ client, close, navigate }: {
  client: Client; close: () => void; navigate: (target: Destination) => void;
}) {
  const [query, setQuery] = useState('');
  const [request, setRequest] = useState<{ query: string } | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const resultsArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ q: request.query, limit: '10' });
    const { signal } = controller;
    void Promise.allSettled([
      client.json<CaseRow[]>('/cases?' + params, { signal }),
      client.json<FileMatch[]>('/file-center/search?' + params, { signal }),
      client.json<ConversationMatch[]>('/chat/search?' + params, { signal }),
    ] as const).then(([cases, files, messages]) => {
      if (signal.aborted) return;
      const issueNames = [cases.status === 'rejected' ? '案件' : '', files.status === 'rejected' ? '文件' : '',
        messages.status === 'rejected' ? '消息' : ''].filter(Boolean);
      setErrors(issueNames);
      setResults([
        ...(cases.status === 'fulfilled' ? cases.value.map(row => ({
          title: row.sourceId, description: row.serial + ' · ' + row.batch, target: { module: 'cases' as const, item: row.id },
        })) : []),
        ...(files.status === 'fulfilled' ? files.value.map(row => ({
          title: row.name, description: fileMatchPath(row) + (row.matchedName ? '' : ' · 正文匹配'), target: { module: 'files' as const, item: row.id },
        })) : []),
        ...(messages.status === 'fulfilled' ? messages.value.map(row => ({
          title: row.snippet, description: row.title + ' · ' + row.sender + ' · ' + displayTime(row.createdAt),
          target: { module: 'messages' as const, item: String(row.id), chatThread: row.thread },
        })) : []),
      ]);
    });
    return () => controller.abort();
  }, [client, request]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!query.trim()) return;
    setErrors([]);
    setResults(null);
    setRequest({ query: query.trim() });
  }

  function moveResult(event: KeyboardEvent<HTMLDivElement>) {
    if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const buttons = Array.from(resultsArea.current?.querySelectorAll<HTMLButtonElement>('.search-results button') ?? []);
    const from = buttons.indexOf(event.target as HTMLButtonElement);
    if (!buttons.length || (from < 0 && !(event.target instanceof HTMLInputElement))) return;
    event.preventDefault();
    const next = from < 0 ? (event.key === 'ArrowDown' ? 0 : buttons.length - 1)
      : (from + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  }

  return <Modal title="全局搜索" close={close} initialFocus='input[type="search"]'>
    <div className="operator-search" onKeyDown={moveResult}>
      <form className="toolbar modal-toolbar" onSubmit={submit}>
        <SearchInput label="全局搜索关键词" value={query} onChange={setQuery} placeholder="案件 ID、批次、文件名、文件正文或消息" />
        <button className="button primary" disabled={!query.trim()}>搜索</button>
      </form>
      {!request && <p className="search-instructions">搜索当前可访问的案件、文件和会话历史。</p>}
      {errors.length > 0 && <Notice>{errors.join('、')}搜索暂不可用。</Notice>}
      {request && results === null && <Empty loading>正在搜索…</Empty>}
      {results?.length === 0 && errors.length < 3 && <Empty>未找到匹配结果，试试更短的关键词。</Empty>}
      {results && results.length > 0 && <div ref={resultsArea}>
        <p className="search-instructions" role="status">找到 {results.length} 项 · ↑ ↓ 选择 · Enter 打开</p>
        {groups.map(group => {
          const items = results.filter(result => result.target.module === group);
          return items.length > 0 && <section className="search-group" key={group} aria-label={groupNames[group]}>
            <h3>{groupNames[group]} <span className="muted">{items.length}</span></h3>
            <Results results={items} navigate={navigate} grouped />
          </section>;
        })}
      </div>}
    </div>
  </Modal>;
}

export function WorkspaceUpdates({ client, close, navigate }: {
  client: Client; close: () => void; navigate: (target: Destination) => void;
}) {
  const [rows, setRows] = useState<Message[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    client.json<Message[]>('/messages', { signal: controller.signal })
      .then(rows => { if (!controller.signal.aborted) setRows(rows.slice(-8).reverse()); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client]);
  return <Modal title="最近部门消息" close={close}>
    {error && <Notice>{error}</Notice>}
    {!error && !rows && <Empty loading>正在读取部门消息…</Empty>}
    {rows?.length === 0 && <Empty>暂无部门消息</Empty>}
    {rows && rows.length > 0 && <Results navigate={navigate} results={rows.map(row => ({
      title: row.body, description: row.sender + ' · ' + displayTime(row.createdAt),
      target: { module: 'messages', item: String(row.id) },
    }))} />}
  </Modal>;
}
