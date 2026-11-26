import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, UsersRound, ZoomIn, ZoomOut } from 'lucide-react';
import { type Client, errorText, postJSON } from './api';
import { Empty, Modal, Notice } from './ui';

type Candidate = { code: string; name: string; job: string };

export function CreateChatGroup({ client, close, created }: {
  client: Client; close: () => void; created: (thread: string) => void;
}) {
  const [candidates, setCandidates] = useState<Candidate[]>();
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const request = new AbortController();
    void client.json<Candidate[]>('/chat/group-candidates', { signal: request.signal }).then(setCandidates).catch(cause => {
      if (!request.signal.aborted) setError(errorText(cause));
    });
    return () => request.abort();
  }, [client]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || !members.length || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await client.json<{ key: string }>('/chat/groups', postJSON({ title: title.trim(), members }));
      created(result.key);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="创建同部门群聊" close={() => { if (!busy) close(); }}>
    <form className="modal-form" onSubmit={submit}>
      <label className="field">群名称<input maxLength={60} required value={title} disabled={busy}
        onChange={event => setTitle(event.target.value)} /></label>
      <fieldset className="chat-group-members" disabled={busy}>
        <legend>选择同部门成员</legend>
        {!candidates && !error && <Empty loading>正在读取同部门员工…</Empty>}
        {candidates?.length === 0 && <Empty>暂无可邀请的同部门员工</Empty>}
        {candidates?.map(person => <label key={person.code}><input type="checkbox" checked={members.includes(person.code)}
          disabled={members.length >= 49 && !members.includes(person.code)}
          onChange={event => setMembers(current => event.target.checked ? [...current, person.code] : current.filter(code => code !== person.code))} />
          <span>{person.name}</span><small>{person.code} · {person.job}</small>
        </label>)}
      </fieldset>
      {error && <Notice>{error}</Notice>}
      <div className="detail-actions"><button className="button" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" disabled={busy || !title.trim() || !members.length}>
          <UsersRound size={16} />{busy ? '创建中…' : '创建群聊'}
        </button></div>
    </form>
  </Modal>;
}

export function ChatAttachmentPreview({ client, route, name, close }: {
  client: Client; route: string; name: string; close: () => void;
}) {
  const [page, setPage] = useState(1);
  const [info, setInfo] = useState<{ pages: number; watermark: boolean }>();
  const [rendered, setRendered] = useState<{ page: number; url: string }>();
  const [infoError, setInfoError] = useState('');
  const [pageError, setPageError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const ready = Boolean(info);

  useEffect(() => {
    const request = new AbortController();
    void client.json<{ pages: number; watermark: boolean }>(route + '/preview', { signal: request.signal }).then(setInfo).catch(cause => {
      if (!request.signal.aborted) setInfoError(errorText(cause));
    });
    return () => request.abort();
  }, [client, route]);

  useEffect(() => {
    if (!ready) return;
    const request = new AbortController();
    let url = '';
    void client.blob(route + '/preview?page=' + page, { signal: request.signal }).then(blob => {
      if (request.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setRendered({ page, url });
    }).catch(cause => {
      if (!request.signal.aborted) setPageError(errorText(cause));
    });
    return () => {
      request.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, route, page, ready]);

  function goTo(next: number) {
    if (viewport.current) viewport.current.scrollTop = 0;
    setRendered(undefined);
    setPageError('');
    setPage(next);
  }

  return <Modal title="聊天附件在线预览" close={close}>
    <div className="chat-attachment-preview pane-inset">
      <header><strong>{name}</strong>{info?.watermark && <span className="pill blue">已加水印</span>}</header>
      {info && <div className="detail-actions chat-preview-pages">
        {info.pages > 1 && <>
          <button className="icon-button" aria-label="上一页" disabled={page <= 1} onClick={() => goTo(page - 1)}><ChevronLeft size={18} /></button>
          <span>第 {page} / {info.pages} 页</span>
          <button className="icon-button" aria-label="下一页" disabled={page >= info.pages} onClick={() => goTo(page + 1)}><ChevronRight size={18} /></button>
        </>}
        <button className="icon-button push-end" aria-label={expanded ? '适合页面' : '按宽度放大'} title={expanded ? '适合页面' : '按宽度放大'}
          aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? <ZoomOut size={18} /> : <ZoomIn size={18} />}</button>
      </div>}
      {(infoError || pageError) ? <Notice>{infoError || pageError}</Notice>
        : rendered?.page === page ? <div className="chat-preview-viewport" data-expanded={expanded} ref={viewport}>
          <img src={rendered.url} alt={name} />
        </div>
        : <Empty loading>正在生成预览…</Empty>}
    </div>
  </Modal>;
}
