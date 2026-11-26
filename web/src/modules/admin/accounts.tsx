import { useEffect, useState, type FormEvent } from 'react';
import { History } from 'lucide-react';
import { ApiError, errorText, postJSON, type Client } from '../../api';
import { departmentName } from '../../directory-data';
import { Empty, Modal, Notice, PageControls, SearchInput } from '../../ui';
import { roleDelta, roleName, type AccountState, type Page, type Role } from './roles';

type Account = AccountState & {
  code: string; name: string; department: string; job: string; login?: string; needsCredentials?: boolean; revision: number; systemAdmin: boolean; auditReader: boolean; editable: boolean; crossDepartmentChat: boolean; canSetCrossDepartmentChat: boolean;
};

export default function AdminAccounts({ client, department, role, setRole, roles, openHistory }: {
  client: Client; department: string; role: string; setRole: (id: string) => void; roles?: Role[]; openHistory?: (code: string) => void;
}) {
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<Account>>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selection, setSelection] = useState<{ account: Account; edit: boolean }>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    setData(undefined);
    setError('');
    const controller = new AbortController();
    const params = new URLSearchParams({ q: keyword, status, role, page: String(page) });
    const timer = window.setTimeout(() => {
      client.json<Page<Account>>('/admin/users?' + params, { signal: controller.signal })
        .then(value => { if (!controller.signal.aborted) setData(value); })
        .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    }, keyword ? 180 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [client, keyword, status, role, page, revision]);

  function reloadAccounts() {
    setSelection(undefined);
    refresh(value => value + 1);
  }
  return <>
    <div className="toolbar pane-inset admin-filters">
      <SearchInput label="搜索账号" value={keyword} onChange={value => { setKeyword(value); setPage(1); }} placeholder="输入姓名、工号或登录账号" />
      <label className="inline-field">账号状态<select aria-label="筛选账号状态" value={status} onChange={event => {
        setStatus(event.target.value); setPage(1);
      }}>
        <option value="">全部状态</option><option value="enabled">启用</option><option value="disabled">停用</option>
      </select></label>
      <label className="inline-field">角色<select aria-label="筛选账号角色" value={role} onChange={event => { setRole(event.target.value); setPage(1); }}>
        <option value="">全部角色</option>{roles?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      {(keyword || status || role) && <button className="text-button" onClick={() => {
        setKeyword(''); setStatus(''); setRole(''); setPage(1);
      }}>清空筛选</button>}
    </div>
    {notice && <div className="pane-inset"><Notice tone="success">{notice}</Notice></div>}
    {error && <div className="pane-inset"><Notice>{error} <button className="text-button" onClick={() => refresh(value => value + 1)}>重试</button></Notice></div>}
    {!data && !error && <Empty loading>正在读取账号…</Empty>}
    {data?.items.length === 0 && <Empty>暂无匹配账号</Empty>}
    {!!data?.items.length && <div className="table-scroll"><table aria-label="系统账号">
      <thead><tr><th scope="col">工号</th><th scope="col">姓名</th><th scope="col">部门</th><th scope="col">岗位</th><th scope="col">账号状态</th>
        <th scope="col">角色</th><th scope="col">操作</th></tr></thead>
      <tbody>{data.items.map(account => <tr key={account.code}>
        <td>{account.code}</td>
        <td>{account.name}{account.login && <div className="muted">{account.login}</div>}</td>
        <td>{departmentName(account.department)}</td><td>{account.job || '—'}</td>
        <td><span className={'pill ' + (account.enabled ? 'green' : 'amber')}>{account.enabled ? '启用' : '停用'}</span></td>
        <td><AccountRoles account={account} roles={roles ?? []} /></td>
        <td><div className="admin-row-actions">
          <button className="text-button" aria-label={'查看权限 ' + account.code} disabled={!roles}
            onClick={() => setSelection({ account, edit: false })}>查看权限</button>
          {account.editable && <button className="text-button" aria-label={'编辑 ' + account.code} disabled={!roles}
            onClick={() => { setNotice(''); setSelection({ account, edit: true }); }}>编辑</button>}
        </div></td>
      </tr>)}</tbody>
    </table></div>}
    {data && (page > 1 || data.hasNext) && <PageControls page={page} canNext={data.hasNext} onPage={setPage} />}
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

function AccountRoles({ account, roles }: { account: Account; roles: Role[] }) {
  const ids = accountRoleIDs(account);
  return <div className="admin-role-badges">
    {ids.length ? ids.map(id => <span key={id} className="pill blue">{roleName(roles, id)}</span>) : <span>普通员工</span>}
  </div>;
}

function AccountDetails({ client, account, department, roles, edit, close, startEdit, openHistory, saved, reload }: {
  client: Client; account: Account; department: string; roles: Role[]; edit: boolean; close: () => void;
  startEdit: () => void; openHistory?: () => void; saved: () => void; reload: () => void;
}) {
  const [enabled, setEnabled] = useState(account.enabled);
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
  const title = edit ? (account.login ? '编辑导入账号' : '编辑试运行账号') : '账号权限详情';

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
        <span className={'pill ' + (account.enabled ? 'green' : 'amber')}>{account.enabled ? '启用' : '停用'}</span>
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
          <p className="muted">至少 8 个字符，包含大写字母、小写字母、数字、符号中的至少三类。员工首次登录时须改密。</p>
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
          {enabled !== account.enabled && <p>{account.enabled ? '启用 → 停用 · 立即撤销已有登录会话' : '停用 → 启用 · 允许重新登录'}</p>}
          <RoleDelta roles={roles} delta={delta} />
        </section>}
        {fault && <Notice>{fault.text}{fault.conflict && <button className="text-button" type="button" onClick={reload}>刷新账号列表</button>}</Notice>}
        <div className="toolbar"><button className="button push-end" type="button" disabled={busy} onClick={close}>取消</button>
          <button className="button primary" type="submit" disabled={busy || !changed || fault?.conflict}>{busy ? '正在保存…' : '保存设置'}</button></div>
      </form> : <>
        <section className="admin-grants" aria-label="群聊权限">
          <h3>群聊权限</h3>
          {account.canSetCrossDepartmentChat ? <div className="toolbar">
            <label className="inline-field"><input type="checkbox" checked={crossDepartment} disabled={busy}
              onChange={event => setCrossDepartment(event.target.checked)} />允许跨部门拉群</label>
            <button className="button" disabled={busy || crossDepartment === account.crossDepartmentChat}
              onClick={() => void saveCrossDepartment()}>保存群聊权限</button>
          </div> : <p>跨部门拉群 · {account.crossDepartmentChat ? '已授权' : '未授权'}</p>}
          {fault && <Notice>{fault.text}</Notice>}
        </section>
        <section className="admin-grants">
          <h3>已分配的角色和权限</h3>
          {!account.enabled && <Notice tone="info">账号停用期间，以下授权暂停生效。</Notice>}
          {roles.filter(role => accountRoleIDs(account).includes(role.id)).map(role => <div key={role.id} className="admin-grant">
            <strong>{role.name}</strong><span className="pill blue">{role.assignable ? '部门分配' : '单独授权'}</span>
            <ul className="admin-capabilities">{role.permissions.map(item => <li key={item}>{item}</li>)}</ul>
          </div>)}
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
