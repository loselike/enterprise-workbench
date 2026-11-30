import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, MessageSquare, UsersRound, ZoomIn, ZoomOut } from 'lucide-react';
import { type Client, errorText, postJSON } from './api';
import { departmentName, useDirectory } from './directory-data';
import { ContactProfile } from './contact-profile';
import { Empty, Modal, Notice, SearchInput, collator } from './ui';

export type Candidate = { code: string; name: string; department: string; job: string };
export const matchesPerson = (keyword: string, ...parts: string[]) =>
  keyword.trim().toLowerCase().split(/\s+/).every(term => parts.some(part => part.toLowerCase().includes(term)));

export function ChatContactProfile({ client, sender, close, open }: {
  client: Client; sender: string; close: () => void; open: (key: string) => void;
}) {
  const { data, error, reload } = useDirectory(client);
  const employee = data?.people.find(person => person.name === sender);
  return <Modal title="联系人资料" close={close} id="chat-contact-profile">
    {error ? <div className="pane-inset">
      <Notice>{error}</Notice>
      <button type="button" className="text-button" onClick={reload}>重试</button>
    </div> : employee ? <ContactProfile employee={employee} onChat={open} startPrivate />
      : data ? <Empty>通讯录中暂无可查看的资料</Empty> : <Empty loading>正在读取联系人资料…</Empty>}
  </Modal>;
}

export function StartPrivateChat({ client, close, open }: {
  client: Client; close: () => void; open: (thread: string) => void;
}) {
  const { data, error, reload } = useDirectory(client);
  const [keyword, setKeyword] = useState('');
  const contacts = data?.people.filter(person => person.chatKey &&
    matchesPerson(keyword, person.name, person.code, departmentName(person.department), person.extension))
    .sort((a, b) => Number(Boolean(b.mask & 1)) - Number(Boolean(a.mask & 1)) || collator.compare(a.name, b.name));
  return <Modal title="发起私聊" close={close}>
    <div className="modal-form chat-picker">
      <SearchInput label="搜索私聊联系人" placeholder="搜索姓名、工号、部门或分机" value={keyword} onChange={setKeyword} autoFocus />
      {error && <Notice>{error} <button className="text-button" type="button" onClick={reload}>重试</button></Notice>}
      {!contacts && !error && <Empty loading>正在读取联系人…</Empty>}
      {contacts?.length === 0 && <Empty>{keyword.trim() ? '没有找到匹配的联系人' : '暂无可选联系人'}</Empty>}
      {contacts && contacts.length > 0 && <ul className="chat-picker-list" aria-label="私聊联系人">
        {contacts.map(person => {
          const canStart = Boolean(person.mask & 1);
          const communication = canStart ? '发消息' : (person.mask & 2) ? '仅可回复' : person.mask ? '仅可接收' : '通信受限';
          return <li key={person.code}>
            <button type="button" className="chat-picker-person" disabled={!person.mask} onClick={() => open(person.chatKey)}>
              <span className="avatar message-avatar" aria-hidden="true">{person.name.slice(-2)}</span>
              <span className="chat-picker-identity"><strong>{person.name}</strong><small>
                {[departmentName(person.department), person.code, person.extension && '分机 ' + person.extension].filter(Boolean).join(' · ')}
              </small></span>
              <span className={canStart ? 'chat-picker-action' : 'muted'}>{canStart && <MessageSquare size={15} />}{communication}</span>
            </button>
          </li>;
        })}
      </ul>}
    </div>
  </Modal>;
}

export function ChatMemberPicker({ candidates, crossDepartment, members, change, limit, busy, hideLoading }: {
  candidates?: Candidate[]; crossDepartment: boolean; members: string[]; change: (codes: string[]) => void;
  limit: number; busy: boolean; hideLoading?: boolean;
}) {
  const [keyword, setKeyword] = useState('');
  const visible = candidates?.filter(person => matchesPerson(keyword, person.name, person.code, departmentName(person.department), person.job));
  return <>
    <SearchInput label={crossDepartment ? '搜索员工' : '搜索同部门成员'} placeholder="搜索姓名、工号、部门或岗位"
      value={keyword} onChange={setKeyword} />
    <fieldset className="chat-group-members" disabled={busy}>
      <legend>{crossDepartment ? '选择员工' : '选择同部门成员'}</legend>
      {!candidates && !hideLoading && <Empty loading>正在读取可选员工…</Empty>}
      {candidates?.length === 0 && <Empty>暂无可邀请的员工</Empty>}
      {candidates && candidates.length > 0 && visible?.length === 0 && <Empty>没有找到匹配的员工</Empty>}
      {visible?.map(person => <label key={person.code}><input type="checkbox" checked={members.includes(person.code)}
        disabled={members.length >= limit && !members.includes(person.code)}
        onChange={event => change(event.target.checked ? [...members, person.code] : members.filter(code => code !== person.code))} />
        <span className="avatar message-avatar" aria-hidden="true">{person.name.slice(-2)}</span>
        <span className="chat-picker-identity"><strong>{person.name}</strong><small>
          {[departmentName(person.department), person.code, person.job].filter(Boolean).join(' · ')}
        </small></span>
      </label>)}
    </fieldset>
  </>;
}

export function CreateChatGroup({ client, crossDepartment, close, created }: {
  client: Client; crossDepartment: boolean; close: () => void; created: (thread: string) => void;
}) {
  const [candidates, setCandidates] = useState<Candidate[]>();
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const request = new AbortController();
    void client.json<Candidate[]>('/chat/group-candidates', { signal: request.signal }).then(rows => { if (!request.signal.aborted) setCandidates(rows ?? []); }).catch(cause => {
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

  return <Modal title={crossDepartment ? "创建群聊" : "创建同部门群聊"} close={() => { if (!busy) close(); }}>
    <form className="modal-form chat-picker" onSubmit={submit}>
      <label className="field">群名称<input maxLength={60} required value={title} disabled={busy}
        onChange={event => setTitle(event.target.value)} /></label>
      <ChatMemberPicker candidates={candidates} crossDepartment={crossDepartment} members={members}
        change={setMembers} limit={49} busy={busy} hideLoading={Boolean(error)} />
      {error && <Notice>{error}</Notice>}
      <div className="chat-group-footer">
        <p className="muted" role="status">已选 {members.length} / 49 人</p>
        <div className="detail-actions"><button className="button" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" disabled={busy || !title.trim() || !members.length}>
          <UsersRound size={16} />{busy ? '创建中…' : '创建群聊'}
        </button></div>
      </div>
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
