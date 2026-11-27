import { useEffect, useState, type FormEvent } from 'react';
import { History, UserRoundPlus } from 'lucide-react';
import { ApiError, errorText, postJSON, type Client } from '../../api';
import { departmentName } from '../../directory-data';
import { Empty, Modal, Notice, SearchInput } from '../../ui';
import AdminPaging from './paging';
import { roleDelta, roleName, type AccountState, type Page, type Role } from './roles';

type AccountPermission = { id: string; label: string; source: string; scope: string; state: string };
type Account = AccountState & {
  permissions?: AccountPermission[];
  code: string; name: string; department: string; job: string; login?: string; needsCredentials?: boolean; revision: number; systemAdmin: boolean; auditReader: boolean; editable: boolean; crossDepartmentChat: boolean; canSetCrossDepartmentChat: boolean;
};

export default function AdminAccounts({ client, department, role, setRole, roles, openHistory }: {
  client: Client; department: string; role: string; setRole: (id: string) => void; roles?: Role[]; openHistory?: (code: string) => void;
}) {
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [data, setData] = useState<Page<Account>>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selection, setSelection] = useState<{ account: Account; edit: boolean }>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    setData(undefined);
    setError('');
    const controller = new AbortController();
    const params = new URLSearchParams({ q: keyword, status, role, page: String(page), size: String(size) });
    const timer = window.setTimeout(() => {
      client.json<Page<Account>>('/admin/users?' + params, { signal: controller.signal })
        .then(value => { if (!controller.signal.aborted) setData(value); })
        .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    }, keyword ? 180 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [client, keyword, status, role, page, size, revision]);

  function reloadAccounts() {
    setSelection(undefined);
    refresh(value => value + 1);
  }
  return <>
    <div className="toolbar pane-inset admin-filters admin-account-filters">
      <SearchInput label="搜索账号" value={keyword} onChange={value => { setKeyword(value); setPage(1); }} placeholder="搜索姓名、工号或登录账号" />
      <select aria-label="筛选账号状态" value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}>
        <option value="">全部状态</option><option value="enabled">启用</option><option value="pending">待开通</option>
        <option value="disabled">停用与待开通</option>
      </select>
      <select aria-label="筛选账号角色" value={role} onChange={event => { setRole(event.target.value); setPage(1); }}>
        <option value="">全部角色</option>{roles?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      {(keyword || status || role) && <button className="text-button" onClick={() => {
        setKeyword(''); setStatus(''); setRole(''); setPage(1);
      }}>清空筛选</button>}
      <button className="button primary push-end" onClick={() => {
        setKeyword(''); setStatus('pending'); setRole(''); setPage(1);
      }}><UserRoundPlus size={15} />开通账号</button>
    </div>
    {notice && <div className="pane-inset"><Notice tone="success">{notice}</Notice></div>}
    {error && <div className="pane-inset"><Notice>{error} <button className="text-button" onClick={() => refresh(value => value + 1)}>重试</button></Notice></div>}
    {!data && !error && <Empty loading>正在读取账号…</Empty>}
    {data && <div className="table-scroll"><table className="admin-account-table" aria-label="系统账号">
      <thead><tr><th scope="col">工号</th><th scope="col">姓名</th><th scope="col">部门</th><th scope="col">岗位</th><th scope="col">账号状态</th>
        <th scope="col">角色</th><th scope="col">操作</th></tr></thead>
      <tbody>{data.items.map(account => <tr key={account.code}>
        <td>{account.code}</td>
        <td><span className="admin-account-name" title={account.name}>{account.name}</span>
          {account.login && account.login !== account.name && <span className="muted admin-account-login" title={account.login}>{account.login}</span>}</td>
        <td title={departmentName(account.department)}>{departmentName(account.department)}</td><td title={account.job}>{account.job || '—'}</td>
        <td><span className={'pill ' + (account.enabled ? 'green' : account.needsCredentials ? 'amber' : '')}>{accountStatus(account)}</span></td>
        <td><AccountRoles account={account} roles={roles ?? []}
          open={roles ? () => setSelection({ account, edit: false }) : undefined} /></td>
        <td><div className="admin-row-actions">
          <button className="text-button" aria-label={'查看权限 ' + account.code} disabled={!roles}
            onClick={() => setSelection({ account, edit: false })}>查看权限</button>
          {account.editable && <button className="text-button" aria-label={(account.needsCredentials ? '开通 ' : '编辑 ') + account.code} disabled={!roles}
            onClick={() => { setNotice(''); setSelection({ account, edit: true }); }}>{account.needsCredentials ? '开通' : '编辑'}</button>}
        </div></td>
      </tr>)}</tbody>
    </table></div>}
    {data?.items.length === 0 && <Empty>{status === 'pending' ? '暂无待开通账号' : '暂无匹配账号'}</Empty>}
    {data && <AdminPaging page={page} size={size} count={data.items.length} canNext={data.hasNext} setPage={setPage}
      setSize={value => { setSize(value); setPage(1); }} />}
    {selection && roles && <AccountDetails key={selection.account.code + String(selection.edit)} client={client}
      account={selection.account} department={department} roles={roles} edit={selection.edit}
      close={() => setSelection(undefined)}
      startEdit={() => setSelection({ account: selection.account, edit: true })}
      openHistory={openHistory ? () => openHistory(selection.account.code) : undefined} reload={reloadAccounts}
      saved={() => { setNotice('账号设置已保存'); setPage(1); reloadAccounts(); }} />}
  </>;
}

function accountRoleIDs(account: Account) {
  return [...(account.systemAdmin ? ['system'] : []), ...(account.auditReader ? ['audit'] : []), ...account.roles];
}

function accountStatus(account: Account) {
  return account.enabled ? '启用' : account.needsCredentials ? '待开通' : '停用';
}

function AccountRoles({ account, roles, open }: { account: Account; roles: Role[]; open?: () => void }) {
  const ids = accountRoleIDs(account);
  return <div className="admin-role-badges">
    {ids.length ? ids.slice(0, 2).map(id => <span key={id} className="pill blue">{roleName(roles, id)}</span>) : <span>普通员工</span>}
    {ids.length > 2 && <button className="text-button" disabled={!open} onClick={open}
      aria-label={'查看 ' + account.code + ' 的全部 ' + ids.length + ' 项角色'}>+{ids.length - 2}</button>}
  </div>;
}

function AccountDetails({ client, account, department, roles, edit, close, startEdit, openHistory, saved, reload }: {
  client: Client; account: Account; department: string; roles: Role[]; edit: boolean; close: () => void;
  startEdit: () => void; openHistory?: () => void; saved: () => void; reload: () => void;
}) {
  const [enabled, setEnabled] = useState(account.enabled || (edit && Boolean(account.needsCredentials)));
  const [crossDepartment, setCrossDepartment] = useState(account.crossDepartmentChat);
  const [selectedRoles, setRoles] = useState(account.roles);
  const [reason, setReason] = useState('');
  const [name, setName] = useState(account.name);
  const [activationDepartment, setActivationDepartment] = useState(account.department === '待确认部门' ? '' : account.department);
  const [username, setUsername] = useState(account.login ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState<{ text: string; conflict: boolean }>();
  const delta = roleDelta(account.roles, selectedRoles);
  const changed = enabled !== account.enabled || delta.added.length + delta.removed.length > 0;
  const activating = enabled && account.needsCredentials;
  const title = edit ? (account.needsCredentials ? '开通员工账号' : '编辑账号设置') : '账号权限详情';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !changed || fault?.conflict) return;
    setBusy(true);
    setFault(undefined);
    try {
      await client.json('/admin/users/' + encodeURIComponent(account.code), {
        ...postJSON({
          enabled, roles: selectedRoles, reason: reason.trim(), revision: account.revision,
          ...(activating ? { activation: { name: name.trim(), department: activationDepartment.trim(), username: username.trim(), password } } : {}),
        }), method: 'PUT',
      });
      saved();
    } catch (cause) {
      setFault({ text: errorText(cause), conflict: cause instanceof ApiError && cause.status === 409 });
    } finally {
      setBusy(false);
    }
  }

  async function saveCrossDepartment() {
    if (busy || crossDepartment === account.crossDepartmentChat) return;
    setBusy(true);
    setFault(undefined);
    try {
      await client.json('/admin/users/' + encodeURIComponent(account.code) + '/cross-department-chat', {
        ...postJSON({ allowed: crossDepartment }), method: 'PUT',
      });
      saved();
    } catch (cause) {
      setFault({ text: errorText(cause), conflict: false });
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={title} variant="side" close={() => { if (!busy) close(); }}>
    <div className="pane-inset admin-details">
      <div className="admin-subject">
        <div><strong>{account.name}</strong><p className="muted">{account.code} · {departmentName(account.department || department)}{account.job && ' · ' + account.job}</p></div>
        <span className={'pill ' + (account.enabled ? 'green' : 'amber')}>{accountStatus(account)}</span>
      </div>
      {edit ? <form className="admin-form" onSubmit={submit}>
        <label className="field">账号状态<select aria-label="设置账号状态" value={enabled ? 'enabled' : 'disabled'}
          disabled={busy} onChange={event => setEnabled(event.target.value === 'enabled')}>
          <option value="enabled">启用</option><option value="disabled">停用</option>
        </select></label>
        {activating && <fieldset disabled={busy} className="admin-form">
          <legend>首次开通</legend>
          <label className="field">核实姓名<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
          <label className="field">核实部门<input required maxLength={100} value={activationDepartment}
            onChange={event => setActivationDepartment(event.target.value)} /></label>
          <label className="field">登录账号<input required maxLength={64} autoComplete="off" value={username}
            onChange={event => setUsername(event.target.value)} /></label>
          <label className="field">初始密码<input required type="password" minLength={8} maxLength={128}
            autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
          <p className="muted">至少 8 个字符，包含大写字母、小写字母、数字、符号中的至少三类。员工可直接使用此密码登录。</p>
        </fieldset>}
        <fieldset disabled={busy}>
          <legend>可分配的业务角色</legend>
          {roles.filter(role => role.assignable).map(role => <label key={role.id} className="admin-role-choice">
            <input type="checkbox" checked={selectedRoles.includes(role.id)} onChange={event => {
              setRoles(value => event.target.checked ? [...value, role.id] : value.filter(id => id !== role.id));
            }} />
            <span>{role.name}<small>{role.permissions.join('；')}</small></span>
          </label>)}
        </fieldset>
        <label className="field">变更说明<input maxLength={200} value={reason} disabled={busy}
          onChange={event => setReason(event.target.value)} placeholder="例如岗位调整或交接" /></label>
        {changed && <section className="admin-change" aria-label="本次变更">
          <h3>本次变更</h3>
          <p className="muted">{account.code} · {departmentName(account.department || department)}</p>
          {enabled !== account.enabled && <p>{account.enabled ? '启用 → 停用 · 立即撤销已有登录会话'
            : accountStatus(account) + ' → 启用 · ' + (activating ? '可用初始密码登录' : '允许重新登录')}</p>}
          {activating && <dl className="facts">
            <div><dt>姓名</dt><dd>{account.name} → {name.trim() || '待填写'}</dd></div>
            <div><dt>部门</dt><dd>{departmentName(account.department)} → {departmentName(activationDepartment.trim()) || '待填写'}</dd></div>
            <div><dt>登录账号</dt><dd>{account.login || '未设置'} → {username.trim() || '待填写'}</dd></div>
          </dl>}
          <RoleDelta roles={roles} delta={delta} />
        </section>}
        {fault && <Notice>{fault.text}{fault.conflict && <button className="text-button" type="button" onClick={reload}>刷新账号列表</button>}</Notice>}
        <div className="toolbar"><button className="button push-end" type="button" disabled={busy} onClick={close}>取消</button>
          <button className="button primary" type="submit" disabled={busy || !changed || fault?.conflict}>{busy ? '正在保存…' : activating ? '确认开通' : '保存设置'}</button></div>
      </form> : <>
        <section className="admin-grants" aria-label="群聊权限">
          <h3>群聊权限</h3>
          {account.canSetCrossDepartmentChat ? <div className="toolbar">
            <label className="inline-field"><input type="checkbox" checked={crossDepartment} disabled={busy}
              onChange={event => setCrossDepartment(event.target.checked)} />允许跨部门拉群</label>
            <button className="button" disabled={busy || crossDepartment === account.crossDepartmentChat}
              onClick={() => void saveCrossDepartment()}>保存群聊权限</button>
          </div> : <p>跨部门拉群 · {account.crossDepartmentChat ? '已授权' : '未授权'}</p>}
          {crossDepartment !== account.crossDepartmentChat && <p className="muted">跨部门拉群 {account.crossDepartmentChat ? '已授权 → 未授权' : '未授权 → 已授权'}</p>}
          {fault && <Notice>{fault.text}</Notice>}
        </section>
        <section className="admin-grants">
          <h3>授权来源与生效范围</h3>
          {account.permissions && <div className="table-scroll"><table aria-label="授权来源与生效范围">
            <thead><tr><th scope="col">权限</th><th scope="col">来源</th><th scope="col">适用范围</th><th scope="col">状态</th></tr></thead>
            <tbody>{account.permissions.map(item => <tr key={item.id}>
              <td>{item.label}</td><td>{item.source}</td><td>{item.scope}</td><td>{item.state}</td>
            </tr>)}</tbody>
          </table></div>}
          <p className="muted">案件、文件和会话的具体访问范围还会根据对象所属部门、文件授权或群成员身份判断。</p>
          <h3>已分配角色</h3>
          {!account.enabled && <Notice tone="info">账号停用期间，以下授权暂停生效。</Notice>}
          {roles.filter(role => accountRoleIDs(account).includes(role.id)).map(role => <details key={role.id} className="admin-grant">
            <summary><strong>{role.name}</strong><span className="pill blue">{role.assignable ? '部门分配' : '单独授权'}</span></summary>
            <ul className="admin-capabilities">{role.permissions.map(item => <li key={item}>{item}</li>)}</ul>
          </details>)}
          {!accountRoleIDs(account).length && <p className="muted">普通员工。业务记录的可见范围由各模块的部门与对象权限决定。</p>}
        </section>
        <div className="toolbar">
          {openHistory && <button className="button" onClick={openHistory}><History size={16} />查看授权历史</button>}
          {account.editable && <button className="button primary push-end" onClick={startEdit}>编辑权限</button>}
        </div>
      </>}
    </div>
  </Modal>;
}

export function RoleDelta({ roles, delta }: { roles: Role[]; delta: ReturnType<typeof roleDelta> }) {
  return <div className="admin-role-badges">
    {delta.added.map(id => <span className="pill green" key={id}>新增 {roleName(roles, id)}</span>)}
    {delta.removed.map(id => <span className="pill amber" key={id}>移除 {roleName(roles, id)}</span>)}
  </div>;
}
