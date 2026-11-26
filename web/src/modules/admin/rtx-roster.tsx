import { useEffect, useState } from 'react';
import { errorText, type Client } from '../../api';
import { Empty, Notice, SearchInput } from '../../ui';

type Person = { id: string; login: string; displayName: string; department: string; jobTitle: string; pending: boolean };
type Group = { id: string; title: string; members: string[] };
type Roster = { people: Person[]; groups: Group[] };

export default function RTXRegistrationReview({ client }: { client: Client }) {
  const [data, setData] = useState<Roster>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState('');
  const [department, setDepartment] = useState('');
  const [groupID, setGroupID] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    client.json<Roster>('/admin/rtx-roster', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, retry]);

  if (!data) return error ? <div className="pane-inset"><Notice>
    {error} <button className="text-button" onClick={() => { setError(''); setRetry(value => value + 1); }}>重试</button>
  </Notice></div> : <Empty loading>正在读取腾讯通登记名单…</Empty>;

  const selectedGroup = data.groups.find(group => group.id === groupID);
  const groupParticipants = selectedGroup ? new Set(selectedGroup.members) : null;
  const pending = data.people.filter(person => person.pending);
  const pool = groupParticipants ? data.people.filter(person => groupParticipants.has(person.id)) : pending;
  const departments = [...new Set(pool.map(person => person.department).filter(Boolean))].sort();
  const groupNamesByMember = new Map(data.people.map(person => [person.id, [] as string[]]));
  for (const group of data.groups) {
    for (const member of group.members) groupNamesByMember.get(member)?.push(group.title);
  }
  const term = query.trim().toLowerCase();
  const visible = pool.filter(person => {
    const fields = [person.id, person.login, person.displayName, person.department, person.jobTitle, ...(groupNamesByMember.get(person.id) ?? [])];
    return (!department || (department === 'unconfirmed' ? !person.department : department === 'dept:' + person.department)) &&
      fields.some(field => field.toLowerCase().includes(term));
  });

  return <>
    <div className="toolbar pane-inset admin-filters">
      <SearchInput label="搜索腾讯通登记名单" value={query} onChange={setQuery} placeholder="搜索账号、姓名、部门或群名" />
      <div className="inline-field"><label htmlFor="rtx-roster-department">部门</label>
        <select id="rtx-roster-department" value={department} onChange={event => setDepartment(event.target.value)}>
          <option value="">全部部门</option>
          <option value="unconfirmed">部门待确认</option>
          {departments.map(name => <option key={name} value={'dept:' + name}>{name}</option>)}
        </select>
      </div>
      <div className="inline-field"><label htmlFor="rtx-roster-group">群聊</label>
        <select id="rtx-roster-group" value={groupID} onChange={event => { setGroupID(event.target.value); setDepartment(''); }}>
          <option value="">全部待开通人员</option>
          {data.groups.map(group => <option key={group.id} value={group.id}>{group.title}（{group.members.length} 人）</option>)}
        </select>
      </div>
    </div>
    <div className="pane-inset muted" aria-live="polite">
      {pending.length} 个待开通账号 · {data.groups.length} 个群 · {data.groups.reduce((total, group) => total + group.members.length, 0)} 条群成员关系
      {selectedGroup ? ` · 当前群 ${selectedGroup.members.length} 人` : ''} · 筛选结果 {visible.length} 人
    </div>
    {visible.length > 0 ? <div className="table-scroll"><table aria-label="腾讯通人员及群组">
      <thead><tr><th scope="col">源账号 ID</th><th scope="col">腾讯通账号</th><th scope="col">源显示姓名</th>
        <th scope="col">部门</th><th scope="col">岗位</th><th scope="col">所属群</th><th scope="col">状态</th></tr></thead>
      <tbody>{visible.map(person => <tr key={person.id}>
        <td>{person.id}</td><td>{person.login}</td><td>{person.displayName || '待补姓名'}</td>
        <td>{person.department || '待确认'}</td><td>{person.jobTitle || '—'}</td>
        <td className="admin-rtx-groups">{groupNamesByMember.get(person.id)?.join('、') || '—'}</td>
        <td><span className={'pill ' + (person.pending ? 'amber' : 'blue')}>{person.pending ? '待开通' : '已开通'}</span></td>
      </tr>)}</tbody>
    </table></div> : <Empty>{pending.length ? '暂无符合条件的人员' : '暂无待开通人员'}</Empty>}
  </>;
}
