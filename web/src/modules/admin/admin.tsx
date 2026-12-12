import { useEffect, useState } from 'react';
import { ShieldCheck, UserRoundCog } from 'lucide-react';
import { errorText, type Client } from '../../api';
import { Empty, Modal, Notice, SearchInput, Tabs } from '../../ui';
import AdminAccounts from './accounts';
import AdminLogs from './logs';
import AdminConfiguration from './configuration';
import type { Role } from './roles';
import './admin.css';

const accountTabs = [{ id: 'accounts', text: '用户管理' }, { id: 'roles', text: '角色与权限' }, { id: 'configuration', text: '配置状态' }] as const;
const auditTabs = [{ id: 'operations', text: '操作日志' }, { id: 'logins', text: '登录日志' }] as const;
type Tab = typeof accountTabs[number]['id'] | typeof auditTabs[number]['id'];

export default function Administration({ initialTab, client, department, systemAdmin, auditReader }: {
  initialTab?: Tab; client: Client; department: string; systemAdmin: boolean; auditReader: boolean;
}) {
  const [tab, setTab] = useState<Tab>(initialTab ?? (systemAdmin ? 'accounts' : 'operations'));
  const [accountRole, setAccountRole] = useState('');
  const [target, setTarget] = useState('');
  const [roles, setRoles] = useState<Role[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const includeCounts = systemAdmin && tab === 'roles';
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    client.json<Role[]>('/admin/roles' + (includeCounts ? '?members=1' : ''), { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setRoles(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, includeCounts, retry]);

  const tabs = [...(systemAdmin ? accountTabs : []), ...(auditReader ? auditTabs : [])];
  const active = tabs.find(item => item.id === tab) ?? tabs[0];
  if (!active) return null;
  function openAccounts(role: string) {
    setAccountRole(role);
    setTab('accounts');
  }
  function openHistory(code: string) {
    setTarget(code);
    setTab('operations');
  }
  return <section className="admin-workspace" aria-label="系统管理工作区">
    <div className="admin-tabs"><Tabs label="系统管理视图" items={tabs} value={active.id} onChange={value => {
      setTarget('');
      setTab(value);
    }} /></div>
    <div className="surface admin-panel">
      <h2 className="sr-only">{active.text}</h2>
      {error && <div className="pane-inset"><Notice>{error} <button className="text-button" onClick={() => setRetry(value => value + 1)}>重试角色目录</button></Notice></div>}
      {active.id === 'accounts' && <AdminAccounts client={client} department={department} roles={roles} role={accountRole}
        setRole={setAccountRole} openHistory={auditReader ? openHistory : undefined} />}
      {active.id === 'roles' && (roles ? <RoleMatrix roles={roles} openAccounts={openAccounts} /> : !error && <Empty loading>正在读取角色目录…</Empty>)}
      {active.id === 'configuration' && <AdminConfiguration client={client} />}
      {(active.id === 'operations' || active.id === 'logins') &&
        <AdminLogs client={client} mode={active.id} key={active.id + target} roles={roles ?? []} initialTarget={target} />}
    </div>
  </section>;
}

function RoleMatrix({ roles, openAccounts }: { roles: Role[]; openAccounts: (id: string) => void }) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Role>();
  const keyword = search.trim();
  const filtered = roles.filter(role => role.name.includes(keyword) || role.permissions.some(permission => permission.includes(keyword)));
  return <>
    <div className="toolbar pane-inset admin-filters admin-role-filters">
      <SearchInput label="搜索角色" value={search} onChange={setSearch} placeholder="搜索角色名称或权限关键词" />
      <button className="button primary push-end" onClick={() => openAccounts('')}><ShieldCheck size={15} />分配角色</button>
    </div>
    <div className="table-scroll"><table className="admin-role-table" aria-label="系统权限矩阵">
      <thead><tr><th scope="col">角色名称</th><th scope="col">权限范围</th><th scope="col">授权方式</th><th scope="col" className="admin-member-count">成员数</th><th scope="col">操作</th></tr></thead>
      <tbody>{filtered.map(role => <tr key={role.id}>
        <th scope="row"><span className="admin-role-name"><span className="admin-role-icon"><UserRoundCog size={14} aria-hidden="true" /></span>{role.name}</span></th>
        <td className="admin-role-scope">{role.permissions.join('、')}</td>
        <td><span className={'pill ' + (role.assignable ? 'blue' : 'amber')}>{role.assignable ? '部门分配' : '单独授权'}</span></td>
        <td className="admin-member-count">{role.memberCount ?? '—'}</td>
        <td><div className="admin-row-actions">
          <button className="text-button" aria-label={'查看' + role.name + '成员'} onClick={() => openAccounts(role.id)}>查看成员</button>
          <button className="text-button" aria-label={'查看' + role.name + '权限'} onClick={() => setSelected(role)}>查看权限</button>
        </div></td>
      </tr>)}</tbody>
    </table></div>
    {filtered.length === 0 && <Empty>暂无匹配角色</Empty>}
    {selected && <Modal title={selected.name} variant="side" close={() => setSelected(undefined)}>
      <div className="pane-inset admin-details">
        <div className="admin-subject"><strong>权限范围</strong><span className={'pill ' + (selected.assignable ? 'blue' : 'amber')}>
          {selected.assignable ? '部门分配' : '单独授权'}</span></div>
        <ul className="admin-capabilities">{selected.permissions.map(item => <li key={item}>{item}</li>)}</ul>
        <div className="toolbar"><button className="button" onClick={() => openAccounts(selected.id)}>查看成员</button></div>
      </div>
    </Modal>}
  </>;
}
