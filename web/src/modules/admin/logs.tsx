import { useEffect, useState } from 'react';
import { displayTime, errorText, type Client } from '../../api';
import { Empty, Modal, Notice, PageControls, SearchInput } from '../../ui';
import { accountStateText, type AccountState, type Page } from './roles';

type Event = {
  id: number; actor: string; outcome: string; ip: string; createdAt: string;
  action?: string; target?: string; details?: { before: AccountState; after: AccountState };
};

const labels: Record<string, string> = {
  admin_account_changed: '修改账号设置',
  case_import: '导入案件',
  case_assign: '分配案件',
  performance_rule_created: '新建业绩规则',
  performance_rule_saved: '编辑业绩规则草稿',
  performance_rule_published: '发布业绩规则',
  performance_settlement_created: '新建结算批次',
  performance_settlement_adjusted: '登记结算调整',
  performance_settlement_locked: '锁定结算批次',
  performance_payroll_exported: '导出工资表',
  file_permissions: '变更文件权限',
  upload: '上传文件',
  download: '下载文件',
};

const resultLabel = (outcome: string) => outcome === 'success' ? '成功' : outcome === 'denied' ? '被拒绝' : '失败';

export default function AdminLogs({ client, mode }: { client: Client; mode: 'operations' | 'logins' }) {
  const login = mode === 'logins';
  const [keyword, setKeyword] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [result, setResult] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<Event>>();
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const [detail, setDetail] = useState<Event>();
  useEffect(() => {
    setData(undefined);
    setError('');
    const controller = new AbortController();
    const params = new URLSearchParams({ q: keyword, from, to, result, page: String(page) });
    const timer = window.setTimeout(() => {
      const route = login ? '/admin/login-logs' : '/admin/operation-logs';
      client.json<Page<Event>>(route + '?' + params, { signal: controller.signal })
        .then(value => { if (!controller.signal.aborted) setData(value); })
        .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    }, keyword ? 180 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [client, login, keyword, from, to, result, page, revision]);

  return <>
    <div className="toolbar pane-inset">
      <SearchInput label="搜索日志" value={keyword} onChange={value => { setKeyword(value); setPage(1); }}
        placeholder={login ? '按账号名称搜索' : '按操作人、对象或操作码搜索'} />
      <label className="inline-field">起始日期<input type="date" value={from} onChange={event => {
        setFrom(event.target.value); setPage(1);
      }} /></label>
      <label className="inline-field">结束日期<input type="date" value={to} onChange={event => {
        setTo(event.target.value); setPage(1);
      }} /></label>
      <label className="inline-field">结果<select aria-label="日志结果" value={result} onChange={event => {
        setResult(event.target.value); setPage(1);
      }}>
        <option value="">全部结果</option><option value="success">成功</option><option value="failure">失败或拒绝</option>
      </select></label>
    </div>
    {login && <p className="admin-note muted">未识别的访问码失败按分钟合并，仅记录时间。</p>}
    {error && <div className="pane-inset"><Notice>{error} <button className="text-button" onClick={() => refresh(value => value + 1)}>重试</button></Notice></div>}
    {!data && !error && <Empty loading>正在读取日志…</Empty>}
    {data?.items.length === 0 && <Empty>暂无匹配日志</Empty>}
    {!!data?.items.length && <div className="table-scroll"><table aria-label={login ? '登录审计记录' : '操作审计记录'}>
      <thead><tr><th scope="col">时间</th><th scope="col">{login ? '账号' : '操作人'}</th>
        {login ? <th scope="col">说明</th> : <><th scope="col">操作</th><th scope="col">对象</th></>}
        <th scope="col">来源 IP</th><th scope="col">结果</th>{!login && <th scope="col">详情</th>}</tr></thead>
      <tbody>{data.items.map(item => <tr key={item.id}>
        <td><time dateTime={item.createdAt}>{displayTime(item.createdAt)}</time></td><td>{item.actor || '未识别账号'}</td>
        {login ? <td>{item.outcome === 'unknown' ? '访问码校验失败' : item.outcome === 'disabled' ? '账号已停用' : '试运行访问码登录'}</td>
          : <><td>{labels[item.action ?? ''] ?? item.action}</td><td className="admin-target">{item.target || '—'}</td></>}
        <td>{item.ip || '—'}</td>
        <td><span className={'pill ' + (item.outcome === 'success' ? 'green' : 'red')}>{resultLabel(item.outcome)}</span></td>
        {!login && <td>{item.details ? <button className="text-button" onClick={() => setDetail(item)}>变更详情</button> : '—'}</td>}
      </tr>)}</tbody>
    </table></div>}
    {data && (page > 1 || data.hasNext) && <PageControls page={page} canNext={data.hasNext} onPage={setPage} />}
    {detail?.details && <Modal title="账号变更详情" close={() => setDetail(undefined)}>
      <dl className="facts pane-inset">
        <div><dt>账号</dt><dd>{detail.target}</dd></div>
        <div><dt>操作人</dt><dd>{detail.actor}</dd></div>
        <div><dt>变更前</dt><dd>{accountStateText(detail.details.before)}</dd></div>
        <div><dt>变更后</dt><dd>{accountStateText(detail.details.after)}</dd></div>
        <div><dt>时间</dt><dd>{displayTime(detail.createdAt)}</dd></div>
      </dl>
    </Modal>}
  </>;
}
