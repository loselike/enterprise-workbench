import { useEffect, useState, type FormEvent } from 'react';
import { ChevronRight, FileText, MessageSquare, BriefcaseBusiness } from 'lucide-react';
import { displayTime, errorText, type Client } from './api';
import { Empty, Modal, Notice, SearchInput } from './ui';
import type { Destination } from './main';

export type Message = { id: number; sender: string; body: string; createdAt: string };
export type SharedFile = { id: string; name: string; uploader: string; size: number; createdAt: string };
export type CaseRow = { id: string; sourceId: string; serial: string; batch: string; assignee: string | null };

type Result = { title: string; description: string; target: Destination & { module: Exclude<Destination['module'], 'home'> } };
const icons = { messages: MessageSquare, files: FileText, cases: BriefcaseBusiness, performance: BriefcaseBusiness };
const groups = { cases: '案件', files: '文件', messages: '近期消息', performance: '业绩' };

function Results({ results, navigate }: { results: Result[]; navigate: (target: Destination) => void }) {
  return <ul className="search-results">
    {results.map(({ title, description, target }) => {
      const Icon = icons[target.module];
      return <li key={target.module + ':' + target.item}>
        <button onClick={() => navigate(target)}>
          <span className="result-icon"><Icon size={17} aria-hidden="true" /></span>
          <span className="result-copy"><strong>{title}</strong><small>{description}</small></span>
          <span className="result-type">{groups[target.module]}</span><ChevronRight size={16} aria-hidden="true" />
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
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const needle = request.query.toLowerCase();
    const { signal } = controller;
    void Promise.allSettled([
      client.json<CaseRow[]>('/cases?q=' + encodeURIComponent(request.query), { signal }),
      client.json<SharedFile[]>('/files', { signal }),
      client.json<Message[]>('/messages', { signal }),
    ] as const).then(([cases, files, messages]) => {
      if (signal.aborted) return;
      const issueNames = [cases.status === 'rejected' ? '案件' : '', files.status === 'rejected' ? '文件' : '',
        messages.status === 'rejected' ? '消息' : ''].filter(Boolean);
      setErrors(issueNames);
      setResults([
        ...(cases.status === 'fulfilled' ? cases.value.slice(0, 10).map(row => ({
          title: row.sourceId, description: row.serial + ' · ' + row.batch, target: { module: 'cases' as const, item: row.id },
        })) : []),
        ...(files.status === 'fulfilled' ? files.value.filter(row => row.name.toLowerCase().includes(needle)).slice(0, 10).map(row => ({
          title: row.name, description: row.uploader + ' · ' + displayTime(row.createdAt), target: { module: 'files' as const, item: row.id },
        })) : []),
        ...(messages.status === 'fulfilled' ? [...messages.value].reverse().filter(row =>
          row.body.toLowerCase().includes(needle) || row.sender.toLowerCase().includes(needle)).slice(0, 10).map(row => ({
          title: row.body, description: row.sender + ' · ' + displayTime(row.createdAt), target: { module: 'messages' as const, item: String(row.id) },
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

  return <Modal title="全局搜索" close={close}>
    <form className="toolbar modal-toolbar" onSubmit={submit}>
      <SearchInput label="全局搜索关键词" value={query} onChange={setQuery} placeholder="案件 ID、批次、文件名或消息" autoFocus />
      <button className="button primary" disabled={!query.trim()}>搜索</button>
    </form>
    {errors.length > 0 && <Notice>{errors.join('、')}搜索暂不可用。</Notice>}
    {request && results === null && <Empty loading>正在搜索…</Empty>}
    {results?.length === 0 && errors.length < 3 && <Empty>当前部门未找到相关记录</Empty>}
    {results && results.length > 0 && <Results results={results} navigate={navigate} />}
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
