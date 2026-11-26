import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { errorText, postJSON, type Client } from '../../api';
import { Empty, Modal, Notice, PageControls, SearchInput, Tabs } from '../../ui';
import AdminLogs from './logs';
import { businessRoles, roleName, type AccountState, type Page } from './roles';
import './admin.css';

type Account = AccountState & {
  code: string; name: string; job: string; revision: number; systemAdmin: boolean; auditReader: boolean; editable: boolean;
};
const accountTabs = [{ id: 'accounts', text: '用户管理' }, { id: 'roles', text: '角色与权限' }] as const;
const auditTabs = [{ id: 'operations', text: '操作日志' }, { id: 'logins', text: '登录日志' }] as const;
type Tab = typeof accountTabs[number]['id'] | typeof auditTabs[number]['id'];

export default function Administration({ client, department, systemAdmin, auditReader }: {
  client: Client; department: string; systemAdmin: boolean; auditReader: boolean;
}) {
  const [tab, setTab] = useState<Tab>(systemAdmin ? 'accounts' : 'operations');
  const tabs = [...(systemAdmin ? accountTabs : []), ...(auditReader ? auditTabs : [])];
  return <section className="surface admin-workspace" aria-label="系统管理工作区">
    <div className="module-tabs"><Tabs label="系统管理视图" items={tabs} value={tab} onChange={setTab} /></div>
    <header className="section-header">
      <h2>{tabs.find(item => item.id === tab)?.text}</h2>
      <span className="pill blue">{department}</span>
    </header>
    {tab === 'accounts' && <AdminAccounts client={client} />}
    {tab === 'roles' && <RoleMatrix openAccounts={() => setTab('accounts')} />}
    {(tab === 'operations' || tab === 'logins') && <AdminLogs client={client} mode={tab} key={tab} />}
  </section>;
}

function AdminAccounts({ client }: { client: Client }) {
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<Account>>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<Account>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    setData(undefined);
    setError('');
    const controller = new AbortController();
    const params = new URLSearchParams({ q: keyword, status, page: String(page) });
    const timer = window.setTimeout(() => {
      client.json<Page<Account>>('/admin/users?' + params, { signal: controller.signal })
        .then(value => { if (!controller.signal.aborted) setData(value); })
        .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    }, keyword ? 180 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [client, keyword, status, page, revision]);

  return <>
    <div className="toolbar pane-inset">
      <SearchInput label="搜索账号" value={keyword} onChange={value => { setKeyword(value); setPage(1); }}
        placeholder="输入姓名或工号" />
      <label className="inline-field">账号状态<select aria-label="筛选账号状态" value={status} onChange={event => {
        setStatus(event.target.value); setPage(1);
      }}>
        <option value="">全部状态</option><option value="enabled">启用</option><option value="disabled">停用</option>
      </select></label>
    </div>
    <p className="admin-note muted">试运行访问码由部署配置提供。此处管理已有账号的访问状态和业务角色。</p>
    {notice && <div className="pane-inset"><Notice tone="success">{notice}</Notice></div>}
    {error && <div className="pane-inset"><Notice>{error} <button className="text-button" onClick={() => refresh(value => value + 1)}>重试</button></Notice></div>}
    {!data && !error && <Empty loading>正在读取账号…</Empty>}
    {data?.items.length === 0 && <Empty>暂无匹配账号</Empty>}
    {!!data?.items.length && <div className="table-scroll"><table aria-label="系统账号">
      <thead><tr><th scope="col">工号</th><th scope="col">姓名</th><th scope="col">岗位</th><th scope="col">账号状态</th>
        <th scope="col">角色</th><th scope="col">操作</th></tr></thead>
      <tbody>{data.items.map(account => <tr key={account.code}>
        <td>{account.code}</td><td>{account.name}</td><td>{account.job}</td>
        <td><span className={'pill ' + (account.enabled ? 'green' : 'amber')}>{account.enabled ? '启用' : '停用'}</span></td>
        <td><div className="admin-role-badges">
          {account.systemAdmin && <span className="pill blue">系统管理员</span>}
          {account.auditReader && <span className="pill blue">审计查看员</span>}
          {account.roles.map(role => <span className="pill blue" key={role}>{roleName(role)}</span>)}
          {!account.systemAdmin && !account.auditReader && !account.roles.length && <span>普通员工</span>}
        </div></td>
        <td>{account.editable ? <button className="text-button" aria-label={'编辑 ' + account.code}
          onClick={() => { setNotice(''); setSelected(account); }}>编辑</button> : <span className="muted">单独授权</span>}</td>
      </tr>)}</tbody>
    </table></div>}
    {data && (page > 1 || data.hasNext) && <PageControls page={page} canNext={data.hasNext} onPage={setPage} />}
    {selected && <AccountEditor client={client} account={selected} close={() => setSelected(undefined)}
      saved={() => { setSelected(undefined); setNotice('账号设置已保存'); refresh(value => value + 1); }} />}
  </>;
}

function AccountEditor({ client, account, close, saved }: { client: Client; account: Account; close: () => void; saved: () => void }) {
  const [enabled, setEnabled] = useState(account.enabled);
  const [roles, setRoles] = useState(account.roles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = account.enabled !== enabled || roles.length !== account.roles.length || roles.some(role => !account.roles.includes(role));
  return <Modal title="编辑试运行账号" close={() => { if (!busy) close(); }}>
    <form className="admin-form pane-inset" onSubmit={async event => {
      event.preventDefault();
      if (busy || !changed) return;
      setBusy(true); setError('');
      try {
        await client.json('/admin/users/' + encodeURIComponent(account.code), {
          ...postJSON({ enabled, roles, revision: account.revision }), method: 'PUT',
        });
        saved();
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setBusy(false);
      }
    }}>
      <strong>{account.name} · {account.code}</strong>
      <label className="field">账号状态<select aria-label="设置账号状态" value={enabled ? 'enabled' : 'disabled'}
        disabled={busy} onChange={event => setEnabled(event.target.value === 'enabled')}>
        <option value="enabled">启用</option><option value="disabled">停用</option>
      </select></label>
      {!enabled && <Notice tone="info">停用后，该账号的后续登录和工作台请求都会被拒绝。</Notice>}
      <fieldset disabled={busy}>
        <legend>可分配的业务角色</legend>
        {businessRoles.map(role => <label key={role.id} className="admin-role-choice">
          <input type="checkbox" checked={roles.includes(role.id)} onChange={event => {
            setRoles(value => event.target.checked ? [...value, role.id] : value.filter(id => id !== role.id));
          }} />
          <span>{role.name}<small>{role.capability}</small></span>
        </label>)}
      </fieldset>
      {error && <Notice>{error}</Notice>}
      <div className="toolbar"><button className="button push-end" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" type="submit" disabled={busy || !changed}>保存设置</button></div>
    </form>
  </Modal>;
}

function RoleMatrix({ openAccounts }: { openAccounts: () => void }) {
  const columns = ['通信管理', '业绩规则', '佣金结算', '账号管理', '日志查看'];
  const roles = [
    ...businessRoles.map((role, index) => ({ ...role, position: index, method: '在用户管理中分配' })),
    { id: 'system', name: '系统管理员', capability: '管理本部门账号状态和业务角色', position: 3, method: '单独授权' },
    { id: 'audit', name: '审计查看员', capability: '只读查看操作和登录记录', position: 4, method: '单独授权' },
  ];
  return <>
    <div className="toolbar pane-inset"><span className="muted">以下权限均由后端校验，授权范围为本部门。</span>
      <button className="button push-end" onClick={openAccounts}><ShieldCheck size={16} />管理账号角色</button></div>
    <div className="table-scroll"><table aria-label="系统权限矩阵">
      <thead><tr><th scope="col">角色</th><th scope="col">权限说明</th>
        {columns.map(label => <th scope="col" key={label}>{label}</th>)}<th scope="col">授权方式</th></tr></thead>
      <tbody>{roles.map(role => <tr key={role.id}><th scope="row">{role.name}</th><td>{role.capability}</td>
        {columns.map((label, index) => <td key={label}>{index === role.position ? <span className="pill green">允许</span> : '—'}</td>)}
        <td>{role.method}</td></tr>)}</tbody>
    </table></div>
  </>;
}
