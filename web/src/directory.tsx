import { useRef, useState } from 'react';
import { ArrowLeftRight, Ban, Building2, ChevronDown, ChevronRight, Folder, MessageSquare, MoreHorizontal, MoreVertical,
  Phone, Plus, Search, Shield, UserRound, Wifi } from 'lucide-react';
import { type Client, errorText } from './api';
import { departmentName, put, useDirectory, type DirectoryState, type Employee } from './directory-data';
import { Matrix, PolicyDialog, Presets, maskLabel } from './communication-permissions';
import { Empty, Modal, Notice, SearchInput, useWideDetail } from './ui';
import { ChatAccessEditor } from './chat-access';
import './directory.css';

export function ContactDirectory({ client, onChat, onManageContacts }: {
  client: Client; onChat: (key: string) => void; onManageContacts?: () => void;
}) {
  return <Directory client={client} {...useDirectory(client)} onChat={onChat} onManageContacts={onManageContacts} />;
}

export default function Directory({ client, data, error, reload: refresh, permissions = false, onChat, onManageContacts }: {
  client: Client; data?: DirectoryState; error: string; reload: () => void; permissions?: boolean; onChat?: (key: string) => void;
  onManageContacts?: () => void;
}) {
  const wideDetails = useWideDetail();
  const [detailOpen, setDetailOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [department, setDepartment] = useState('');
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [job, setJob] = useState('');
  const [status, setStatus] = useState('');
  const [picked, setPicked] = useState<string>();
  const [checked, setChecked] = useState<string[]>([]);
  const staffTable = useRef<HTMLTableElement>(null);
  const orgOptions = useRef<HTMLDetailsElement>(null);
  const [saved, setSaved] = useState('');
  const [batch, setBatch] = useState(false);
  const [contactActions, setContactActions] = useState<string>();
  const canEdit = permissions && data?.canManage;
  const detailTitle = permissions ? '人员权限详情' : '联系人资料';

  const people = data?.people ?? [];
  const units = [...new Set(people.map(person => person.department))].sort();
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = people.filter(person => (!department || person.department === department) && (!job || person.job === job) &&
    (!status || person.online === (status === 'online')) &&
    terms.every(term => [person.name, person.code, departmentName(person.department), '分机' + person.extension]
      .some(value => value.toLowerCase().replaceAll(' ', '').includes(term))));
  const selected = visible.find(person => person.code === picked) ?? (wideDetails
    ? visible.find(person => person.code !== data?.self) ?? visible[0] : undefined);
  const editable = visible.filter(person => person.code !== data?.self);
  const allChecked = editable.length > 0 && editable.every(person => checked.includes(person.code));
  const jobs = [...new Set(people.filter(person => (!department || person.department === department) && person.job).map(person => person.job))];
  const actionContact = people.find(person => person.code === contactActions);

  function reload(message: string) {
    setSaved(message);
    refresh();
  }

  function changeDepartment(value: string, nextJob = '') {
    setDepartment(value);
    setJob(nextJob);
    setPicked(undefined);
    setDetailOpen(false);
    setChecked([]);
  }

  function selectContact(person: Employee, inOrganization = false) {
    if (inOrganization) {
      setDepartment(person.department);
      setQuery('');
      setJob('');
      setStatus('');
    }
    setPicked(person.code);
    setDetailOpen(!wideDetails);
  }

  if (!data) return error ? <Notice>{error}</Notice> : <Empty loading>正在读取企业通讯录…</Empty>;

  const contactDetails = selected && permissions ? <PersonDetail key={selected.code + ':' + selected.mask + ':' + selected.policySource}
    client={client} employee={selected} editable={Boolean(canEdit && selected.code !== data.self)} manageChatAccess={Boolean(canEdit)} reload={reload} />
    : selected ? <ContactDetail employee={selected} onChat={onChat} /> : <Empty>暂无可查看的人员</Empty>;

  return <>
    {(error || saved) && <div className="directory-feedback">{error ? <Notice>{error}</Notice> : <Notice tone="success">{saved}</Notice>}</div>}
    <div className={'directory-workspace' + (!permissions ? ' contact-directory' : '') + (wideDetails ? ' with-inline-detail' : '')}>
      <aside className="surface directory-tree" aria-labelledby="org-title">
        <header className="section-header"><h2 id="org-title">组织架构</h2>
          {!permissions && <details ref={orgOptions} className="directory-org-options push-end" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }} onKeyDown={event => {
            if (event.key === 'Escape') {
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}>
            <summary className="icon-button" aria-label="组织架构操作"><MoreVertical size={17} aria-hidden="true" /></summary>
            <div className="directory-org-menu">
              {[{ text: '展开全部部门', next: [] }, { text: '收起全部部门', next: units }].map(option =>
                <button key={option.text} type="button" className="text-button" onClick={() => {
                  setCollapsed(option.next);
                  if (orgOptions.current) orgOptions.current.open = false;
                }}>{option.text}</button>)}
            </div>
          </details>}
        </header>
        <div className="directory-org" role="group" aria-label="组织筛选">
          <button className="org-company" aria-current={!department ? 'true' : undefined} onClick={() => changeDepartment('')}>
            <Building2 size={17} /><span className="org-label">企业总公司</span> <span>{people.length}</span>
          </button>
          {units.map((id, index) => {
            const unit = { id, name: departmentName(id) };
            const members = people.filter(person => person.department === unit.id);
            const roles = [...new Set(members.map(person => person.job).filter(Boolean))];
            const open = !collapsed.includes(unit.id);
            const treeId = 'directory-jobs-' + index;
            return <div className="org-department" key={unit.id}>
              <div className="org-unit">
                <button className="org-expand" aria-label={(open ? '收起 ' : '展开 ') + unit.name}
                  aria-expanded={open} aria-controls={treeId} onClick={() => setCollapsed(current =>
                    open ? [...current, unit.id] : current.filter(id => id !== unit.id))}>
                  {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                <button aria-current={department === unit.id && !job ? 'true' : undefined} onClick={() => changeDepartment(unit.id)}>
                  <Folder size={16} /><span className="org-label" title={unit.name}>{unit.name}</span><span>{members.length}</span>
                </button>
              </div>
              <div id={treeId} hidden={!open}>
                {permissions ? roles.map(role => <button className="org-position" key={role} aria-current={department === unit.id && job === role ? 'true' : undefined}
                  onClick={() => changeDepartment(unit.id, role)}>
                  <UserRound size={14} /><span className="org-label" title={role}>{role}</span><span>{members.filter(person => person.job === role).length}</span>
                </button>) : members.map(person => <button className="org-person" key={person.code}
                  aria-current={department === unit.id && selected?.code === person.code ? 'true' : undefined}
                  onClick={() => selectContact(person, true)}>
                  <UserRound size={15} aria-hidden="true" /><span className="org-label" title={person.name}>{person.name}</span>
                </button>)}
              </div>
            </div>;
          })}
        </div>
      </aside>
      <div className="directory-columns">
        <section className="surface directory-staff" aria-labelledby="staff-title">
          <header className="section-header"><h2 id="staff-title">人员列表</h2><span className="muted">（{visible.length}）</span>
            {!permissions && onManageContacts && <button type="button" className="button primary push-end" onClick={onManageContacts}>
              <Plus size={16} aria-hidden="true" />开通人员
            </button>}
          </header>
          <div className="toolbar pane-inset directory-toolbar">
            <SearchInput label="搜索联系人" value={query} onChange={value => { setQuery(value); setChecked([]); }}
              placeholder="姓名、工号、部门或分机号" />
            <select aria-label="岗位筛选" value={job} onChange={event => { setJob(event.target.value); setChecked([]); }}>
              <option value="">全部岗位</option>{jobs.map(role => <option key={role}>{role}</option>)}
            </select>
            <select aria-label="在线状态筛选" value={status} onChange={event => { setStatus(event.target.value); setChecked([]); }}>
              <option value="">全部状态</option><option value="online">在线</option><option value="offline">离线</option>
            </select>
          </div>
          {canEdit && checked.length > 0 && <div className="toolbar pane-inset selection-bar" role="region" aria-label="人员批量操作">
            <strong role="status">已选 {checked.length} 人</strong>
            <button className="button" onClick={() => setBatch(true)}>批量设置权限</button>
            <button className="text-button push-end" onClick={() => {
              const focus = staffTable.current?.querySelector<HTMLInputElement>('tbody input:checked');
              setChecked([]);
              focus?.focus({ preventScroll: true });
            }}>取消选择</button>
          </div>}
          <div className="table-scroll"><table ref={staffTable} className="directory-table" aria-label="人员列表">
            <thead><tr>{canEdit && <th><input type="checkbox" aria-label="全选可管理员工" checked={allChecked} disabled={!editable.length}
              onChange={() => setChecked(allChecked ? [] : editable.map(person => person.code))} /></th>}
              <th scope="col">姓名</th><th scope="col">工号</th><th scope="col" className="directory-job-col">岗位</th>
              <th scope="col" className="directory-extension-col">分机号</th><th scope="col" className="directory-status-col">在线状态</th>
              {permissions ? <th scope="col">通信权限</th> : <th scope="col" className="directory-action-col">操作</th>}
            </tr></thead>
            <tbody>{visible.map(person => <tr key={person.code} className={selected?.code === person.code ? 'selected-row' : undefined}>
              {canEdit && <td><input type="checkbox" aria-label={'选择 ' + person.name} disabled={person.code === data.self}
                checked={checked.includes(person.code)} onChange={() => setChecked(list => list.includes(person.code)
                  ? list.filter(code => code !== person.code) : [...list, person.code])} /></td>}
              <td><button className="text-button directory-name" aria-label={person.name} aria-current={selected?.code === person.code ? 'true' : undefined}
                aria-haspopup={wideDetails ? undefined : 'dialog'} title={person.name + ' · ' + person.code + ' · ' + departmentName(person.department)}
                onClick={() => selectContact(person)}>
                <span className="avatar message-avatar" aria-hidden="true">{person.name.slice(-2)}</span>
                <span className="directory-name-copy"><strong>{person.name}</strong><small>{departmentName(person.department)}</small></span>
              </button></td>
              <td className="directory-code">{person.code}</td><td className="directory-job-col"><span className="directory-job" title={person.job}>{person.job || '—'}</span></td>
              <td className="directory-extension directory-extension-col">{person.extension ? '分机 ' + person.extension : '—'}</td>
              <td className="directory-status-col"><span className={'presence-dot' + (person.online ? ' online' : '')} />{person.online ? '在线' : '离线'}</td>
              {permissions ? <td><span className={'pill ' + (person.mask ? 'blue' : 'amber')}>{person.code === data.self ? '本人' : maskLabel(person.mask)}</span></td>
                : <td className="directory-action-col"><div className="directory-row-actions">
                  {person.chatKey && <button type="button" className="icon-button" aria-label={'打开与' + person.name + '的会话'}
                    title={person.mask ? '打开会话' : '当前规则禁止通信'} disabled={!person.mask} onClick={() => onChat?.(person.chatKey)}>
                    <MessageSquare size={17} aria-hidden="true" />
                  </button>}
                  <button type="button" className="icon-button" aria-label={person.name + '的更多操作'} title="更多操作"
                    aria-haspopup="dialog" onClick={() => setContactActions(person.code)}><MoreHorizontal size={18} aria-hidden="true" /></button>
                </div></td>}
            </tr>)}</tbody>
          </table></div>
          {!visible.length && <Empty><Search size={16} />未找到人员，试试姓名、工号或分机号</Empty>}
        </section>
      </div>
      {wideDetails && <aside className="surface directory-detail" aria-labelledby="permission-title">
        <header className="section-header"><h2 id="permission-title">{detailTitle}</h2></header>
        {contactDetails}
      </aside>}
    </div>
    {!wideDetails && detailOpen && <Modal title={detailTitle} variant="side" close={() => setDetailOpen(false)}>{contactDetails}</Modal>}
    {actionContact && <Modal title={actionContact.name + '的联系人操作'} close={() => setContactActions(undefined)}>
      <div className="pane-inset detail-actions">
        <button type="button" className="button" onClick={() => {
          setContactActions(undefined);
          selectContact(actionContact);
        }}>查看资料</button>
        {actionContact.chatKey && <button type="button" className="button primary" disabled={!actionContact.mask} onClick={() => {
          setContactActions(undefined);
          onChat?.(actionContact.chatKey);
        }}><MessageSquare size={15} aria-hidden="true" />打开会话</button>}
      </div>
    </Modal>}
    {batch && <PolicyDialog title="批量设置通信权限" people={checked.length} close={() => setBatch(false)}
      save={async mask => {
        await client.json('/directory/people/permissions', put({ targets: checked, mask }));
        setBatch(false); setChecked([]); reload('批量权限已保存。');
      }} />}
  </>;
}

function PersonDetail({ client, employee, editable, manageChatAccess, reload }: {
  client: Client; employee: Employee; editable: boolean; manageChatAccess: boolean; reload: (message: string) => void;
}) {
  const [mask, setMask] = useState(employee.mask);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(inherit: boolean) {
    setBusy(true);
    setError('');
    try {
      await client.json('/directory/people/permissions', put({
        targets: [employee.code], mask: inherit ? null : mask, inherit,
      }));
      reload(inherit ? '已恢复按规则计算。' : '人员权限已保存。');
    } catch (cause) {
      setError(errorText(cause));
    } finally { setBusy(false); }
  }

  return <div className="pane-inset directory-person">
    <ContactIdentity employee={employee} />
    {employee.chatKey ? <>
      <p className="muted">{employee.policySource} · {maskLabel(employee.mask)}</p>
      {editable && <><h3>权限预设</h3><Presets mask={mask} change={setMask} /></>}
      <h3><ArrowLeftRight size={15} />独立权限设置</h3>
      <Matrix mask={mask} change={editable ? setMask : undefined} left={'我 → ' + employee.code} right={employee.code + ' → 我'} />
      <p className="muted">回复须引用该会话中对方已有的消息。</p>
      {error && <Notice>{error}</Notice>}
      {editable && <div className="detail-actions">
        {employee.policySource === '人员设置' && <button className="button" disabled={busy} onClick={() => void save(true)}>恢复规则</button>}
        <button className="button primary" disabled={busy || mask === employee.mask} onClick={() => void save(false)}>保存权限</button>
      </div>}
    </> : <p className="muted">当前账号 <Ban size={12} /></p>}
    {employee.chatAccess && <ChatAccessEditor key={JSON.stringify(employee.chatAccess)} client={client}
      code={employee.code} access={employee.chatAccess} editable={manageChatAccess} reload={reload} />}
  </div>;
}

function ContactIdentity({ employee }: { employee: Employee }) {
  return <div className="directory-person-header"><span className="avatar profile-avatar">{employee.name.slice(-2)}</span>
      <div><h3>{employee.name}</h3><small>{[employee.code, departmentName(employee.department), employee.job].filter(Boolean).join(' · ')}</small></div>
  </div>;
}

function ContactDetail({ employee, onChat }: { employee: Employee; onChat?: (key: string) => void }) {
  return <div className="pane-inset directory-person contact-profile">
    <ContactIdentity employee={employee} />
    <dl className="contact-facts">
      <div><dt><Phone size={16} aria-hidden="true" />联系方式</dt><dd>{employee.extension ? '分机 ' + employee.extension : '—'}</dd></div>
      <div><dt><Wifi size={16} aria-hidden="true" />在线状态</dt><dd><span className={'presence-dot' + (employee.online ? ' online' : '')} />{employee.online ? '在线' : '离线'}</dd></div>
      {employee.chatKey && <div><dt><Shield size={16} aria-hidden="true" />通信权限</dt><dd>{maskLabel(employee.mask)}</dd></div>}
    </dl>
    {employee.chatKey && <button className="button primary" disabled={!employee.mask} onClick={() => onChat?.(employee.chatKey)}>
      <MessageSquare size={15} />打开会话
    </button>}
    {employee.chatKey && !employee.mask && <p className="muted">暂不可发起会话</p>}
  </div>;
}
