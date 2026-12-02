import { useEffect, useState, type FormEvent } from 'react';
import { Megaphone, Pencil, Settings2, UserPlus } from 'lucide-react';
import { errorText, postJSON, type Client } from './api';
import { ChatMemberPicker, matchesPerson, type Candidate } from './chat-dialogs';
import { departmentName } from './directory-data';
import { Empty, Modal, Notice, SearchInput } from './ui';

type GroupMember = Omit<Candidate, 'job'> & {
  role: 'owner' | 'admin' | 'member'; active: boolean; canAssign: boolean; canRemove: boolean;
};
type Management = {
  title: string; announcement: string; announcementAuthor: string; announcementAt: string | null;
  membersInvite: boolean; role: 'owner' | 'admin' | 'member' | 'steward'; canEdit: boolean; canSetPolicy: boolean;
  canInvite: boolean; crossInvite: boolean; inviteLimit: number; members: GroupMember[] | null;
};
type Dialog = 'announcement' | 'settings' | 'invite' | 'members';
type MemberAction = 'invite' | 'remove' | 'promote' | 'demote';
const roles = { owner: '群主', admin: '管理员', member: '成员', steward: '登记管理员' };
const actionLabels = { remove: '移出群聊', promote: '设为管理员', demote: '取消管理员' };
const localTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });

export function ChatGroupDetails({ client, path, refreshThreads }: {
  client: Client; path: string; refreshThreads: () => void;
}) {
  const route = path + '/group-management';
  const [group, setGroup] = useState<Management>();
  const [error, setError] = useState('');
  const [revision, reload] = useState(0);
  const [dialog, setDialog] = useState<Dialog>();
  const [announcementExpanded, setAnnouncementExpanded] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    void client.json<Management>(route, { signal: request.signal }).then(value => {
      if (!request.signal.aborted) { setGroup(value); setError(''); }
    }).catch(cause => { if (!request.signal.aborted) setError(errorText(cause)); });
    return () => request.abort();
  }, [client, route, revision]);

  if (!group) return error
    ? <Notice>{error} <button className="text-button" onClick={() => reload(value => value + 1)}>重试</button></Notice>
    : <Empty loading>正在读取群资料…</Empty>;

  const members = group.members ?? [];
  const announcementSummary = Array.from(group.announcement.trim().replace(/\s+/g, ' '));
  const longAnnouncement = announcementSummary.length > 54 || group.announcement.includes('\n');
  const activeManagement = members.some(member => member.canAssign || member.canRemove);
  function updated(close: boolean) {
    if (close) setDialog(undefined);
    reload(value => value + 1);
    refreshThreads();
  }

  return <>
    <div className="group-tools">
      <small>我的群内身份 · {roles[group.role]}</small>
      {group.canEdit && <button className="text-button" onClick={() => setDialog('settings')}><Settings2 size={15} />群设置</button>}
    </div>
    {error && <Notice>{error} <button className="text-button" onClick={() => reload(value => value + 1)}>重试</button></Notice>}
    <section className="chat-context-section">
      <div className="group-section-heading"><h3><Megaphone size={15} />群公告</h3>
        {group.canEdit && <button className="text-button" onClick={() => setDialog('announcement')}><Pencil size={14} />编辑</button>}
      </div>
      {group.announcement ? <div className="group-announcement">
        <p>{longAnnouncement && !announcementExpanded
          ? announcementSummary.slice(0, 54).join('') + (announcementSummary.length > 54 ? '…' : '')
          : group.announcement}</p>
        {group.announcementAt && <small>{group.announcementAuthor} · {localTime.format(new Date(group.announcementAt))}</small>}
        {longAnnouncement && <button type="button" className="text-button" aria-expanded={announcementExpanded}
          onClick={() => setAnnouncementExpanded(value => !value)}>{announcementExpanded ? '收起公告' : '展开公告'}</button>}
      </div> : <p className="muted">暂无群公告</p>}
    </section>
    <section className="chat-context-section">
      <div className="group-section-heading"><h3>群成员（{members.length}）</h3>
        {group.canInvite && <button className="text-button" onClick={() => setDialog('invite')}><UserPlus size={15} />邀请成员</button>}
      </div>
      <div className="group-tools">
        <small>{group.membersInvite ? '群成员可邀请' : '群主和管理员可邀请'}</small>
        {activeManagement && <button className="text-button" onClick={() => setDialog('members')}>管理成员</button>}
      </div>
      <ul className="chat-people">{members.map(member => <li key={member.code}>
        <span className="avatar message-avatar" aria-hidden="true">{member.name.slice(-2)}</span>
        <span className="chat-person-name" title={member.name}>{member.name}</span>
        <MemberStatus member={member} />
        <small className="chat-member-detail" title={departmentName(member.department)}>{departmentName(member.department)}</small>
      </li>)}</ul>
    </section>
    {(dialog === 'settings' || dialog === 'announcement') && <GroupProfileDialog client={client} route={route} view={dialog}
      group={group} close={() => setDialog(undefined)} saved={() => updated(true)} />}
    {dialog === 'invite' && <GroupInviteDialog client={client} route={route} crossDepartment={group.crossInvite} limit={group.inviteLimit}
      close={() => setDialog(undefined)} saved={() => updated(true)} />}
    {dialog === 'members' && <ManageMembers client={client} route={route} members={members}
      close={() => setDialog(undefined)} saved={() => updated(false)} />}
  </>;
}

function MemberStatus({ member }: { member: GroupMember }) {
  return <>
    {member.role !== 'member' && <span className={'pill ' + (member.role === 'owner' ? 'amber' : 'blue')}>{roles[member.role]}</span>}
    {!member.active && <span className="pill amber">未启用</span>}
  </>;
}

function GroupProfileDialog({ client, route, view, group, close, saved }: {
  client: Client; route: string; view: 'settings' | 'announcement'; group: Management; close: () => void; saved: () => void;
}) {
  const [title, setTitle] = useState(group.title);
  const [announcement, setAnnouncement] = useState(group.announcement);
  const [membersInvite, setMembersInvite] = useState(group.membersInvite);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changes = view === 'announcement'
    ? { ...(announcement.trim() !== group.announcement ? { announcement } : {}) }
    : { ...(title.trim() !== group.title ? { title } : {}), ...(membersInvite !== group.membersInvite ? { membersInvite } : {}) };
  const canSave = Object.keys(changes).length > 0 && (view === 'announcement' || Boolean(title.trim()));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSave || busy) return;
    setBusy(true);
    setError('');
    try {
      await client.json(route, { ...postJSON(changes), method: 'PUT' });
      saved();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={view === 'announcement' ? '编辑群公告' : '群设置'} close={() => { if (!busy) close(); }}>
    <form className="modal-form" onSubmit={submit}>
      {view === 'announcement' ? <label className="field">群公告<textarea rows={6} maxLength={1000} value={announcement}
        disabled={busy} onChange={event => setAnnouncement(event.target.value)} placeholder="填写群成员需要了解的信息" /></label> : <>
        <label className="field">群名称<input maxLength={60} required value={title} disabled={busy} onChange={event => setTitle(event.target.value)} /></label>
        {group.canSetPolicy && <label className="field">邀请权限<select disabled={busy} value={membersInvite ? 'members' : 'managers'}
          onChange={event => setMembersInvite(event.target.value === 'members')}>
          <option value="managers">仅群主和管理员</option><option value="members">所有群成员</option>
        </select></label>}
      </>}
      {error && <Notice>{error}</Notice>}
      <div className="detail-actions">
        <button className="button" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" disabled={busy || !canSave}>{busy ? '保存中…' : '保存'}</button>
      </div>
    </form>
  </Modal>;
}

function GroupInviteDialog({ client, route, crossDepartment, limit, close, saved }: {
  client: Client; route: string; crossDepartment: boolean; limit: number; close: () => void; saved: () => void;
}) {
  const [candidates, setCandidates] = useState<Candidate[]>();
  const [members, setMembers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const request = new AbortController();
    void client.json<Candidate[]>(route + '/candidates', { signal: request.signal }).then(value => {
      if (!request.signal.aborted) setCandidates(value ?? []);
    }).catch(cause => { if (!request.signal.aborted) setError(errorText(cause)); });
    return () => request.abort();
  }, [client, route]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || members.length === 0) return;
    setBusy(true);
    setError('');
    try {
      await client.json(route + '/members', postJSON({ action: 'invite', members }));
      saved();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="邀请群成员" close={() => { if (!busy) close(); }}>
    <form className="modal-form" onSubmit={submit}>
      <p className="muted">受邀员工从入群后的第一条消息开始查看群消息和文件。</p>
      {limit > 0 ? <ChatMemberPicker candidates={candidates} crossDepartment={crossDepartment}
        busy={busy} members={members} change={setMembers} limit={limit} hideLoading={Boolean(error)} /> : <Empty>群成员已满</Empty>}
      {error && <Notice>{error}</Notice>}
      <div className="chat-group-footer">
        <small>已选 {members.length} / {limit} 人</small>
        <div className="detail-actions">
          <button className="button" type="button" onClick={close} disabled={busy}>取消</button>
          <button className="button primary" disabled={busy || members.length === 0}>{busy ? '邀请中…' : '确认邀请'}</button>
        </div>
      </div>
    </form>
  </Modal>;
}

function ManageMembers({ client, route, members, close, saved }: {
  client: Client; route: string; members: GroupMember[]; close: () => void; saved: () => void;
}) {
  const [keyword, setKeyword] = useState('');
  const [pending, setPending] = useState<GroupMember>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const visible = members.filter(member => matchesPerson(keyword, member.name, member.code, departmentName(member.department)));

  async function change(member: GroupMember, action: Exclude<MemberAction, 'invite'>) {
    setBusy(true);
    setError('');
    try {
      await client.json(route + '/members', postJSON({ action, members: [member.code] }));
      setPending(undefined);
      saved();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="管理群成员" close={() => { if (!busy) close(); }}>
    <div className="modal-form">
      <SearchInput label="搜索群成员" value={keyword} onChange={setKeyword} placeholder="搜索姓名、工号或部门" />
      {visible.length === 0 ? <Empty>没有找到匹配的成员</Empty> : <ul className="chat-picker-list group-member-list">
        {visible.map(member => <li key={member.code}>
          <span className="chat-picker-identity"><strong>{member.name}</strong><small>{departmentName(member.department)} · {member.code}</small></span>
          <MemberStatus member={member} />
          {member.canAssign && <button className="text-button" disabled={busy}
            onClick={() => void change(member, member.role === 'admin' ? 'demote' : 'promote')}>
            {actionLabels[member.role === 'admin' ? 'demote' : 'promote']}
          </button>}
          {member.canRemove && <button className="text-button group-remove" disabled={busy}
            onClick={() => { setError(''); setPending(member); }}>移出群聊</button>}
        </li>)}
      </ul>}
      {pending && <div className="group-confirm" role="group" aria-label="确认移出群成员">
        <span>将 {pending.name} 移出群聊？</span>
        <button className="button" disabled={busy} onClick={() => setPending(undefined)}>取消</button>
        <button className="button primary" disabled={busy} onClick={() => void change(pending, 'remove')}>确认移出</button>
      </div>}
      {error && <Notice>{error}</Notice>}
    </div>
  </Modal>;
}
