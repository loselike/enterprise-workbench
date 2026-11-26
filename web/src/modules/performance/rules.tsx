import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { displayTime, errorText, postJSON, type Client } from '../../api';
import { Empty, Modal, Notice, PageControls, SearchInput, Tabs } from '../../ui';
import { RuleEditor, RuleValues, scopeLabel, type Draft, type Person, type RuleKind, type Scope, type Version } from './rule-editor';
import './rules.css';

const base = '/performance/rules';
const tabs = [{ id: 'weight', text: '权重配置' }, { id: 'commission', text: '佣金规则' }] as const;

type Rule = Scope & { id: string };
type Summary = Rule & { activeVersion: number; activeEnabled: boolean; activeOn?: string; draftVersion: number; nextOn?: string };
type List = { items: Summary[]; canManage: boolean; today: string; people: Person[]; hasNext: boolean };
type Detail = { rule: Rule; activeVersion: number; versions: Version[]; hasNext: boolean };
type Change = { id: string; version: number };
type Dialog = { kind: 'edit'; rule?: Rule; previous?: Version } | { kind: 'publish'; rule: Rule; version: Version };

export default function PerformanceRules({ client, department }: { client: Client; department: string }) {
  const [kind, setKind] = useState<RuleKind>('weight');
  const [asOf, setAsOf] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<List>();
  const [listError, setListError] = useState('');
  const [selected, setSelected] = useState('');
  const [detailPage, setDetailPage] = useState(1);
  const [detail, setDetail] = useState<Detail>();
  const [detailError, setDetailError] = useState('');
  const [version, showVersion] = useState<number>();
  const [generation, refresh] = useState(0);
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setList(undefined);
    setListError('');
    const params = new URLSearchParams({ kind, asOf, q: keyword, page: String(page) });
    const timer = window.setTimeout(() => {
      client.json<List>(base + '?' + params, { signal: controller.signal })
        .then(data => { if (!controller.signal.aborted) setList(data); })
        .catch(cause => { if (!controller.signal.aborted) setListError(errorText(cause)); });
    }, keyword ? 180 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [client, kind, asOf, keyword, page, generation]);

  useEffect(() => {
    setDetail(undefined);
    setDetailError('');
    if (!selected) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ asOf, page: String(detailPage) });
    client.json<Detail>(base + '/' + encodeURIComponent(selected) + '?' + params, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setDetail(data); })
      .catch(cause => { if (!controller.signal.aborted) setDetailError(errorText(cause)); });
    return () => controller.abort();
  }, [client, asOf, selected, detailPage, generation]);

  function select(id: string) {
    if (selected === id) return;
    setDetail(undefined);
    setSelected(id);
    setDetailPage(1);
    showVersion(undefined);
  }

  function open(next: Dialog) {
    setError('');
    setNotice('');
    setDialog(next);
  }

  function close() {
    if (!busy) setDialog(undefined);
  }

  async function mutate(path: string, input: unknown, method: 'POST' | 'PUT', nextNotice: string) {
    setBusy(true);
    setError('');
    try {
      const result = await client.json<Change>(path, { ...postJSON(input), method });
      setDialog(undefined);
      setNotice(nextNotice);
      setSelected(result.id);
      showVersion(result.version);
      setDetailPage(1);
      if (!dialog || (dialog.kind === 'edit' && !dialog.rule)) {
        setKeyword('');
        setPage(1);
      }
      refresh(value => value + 1);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function save(scope: Scope, draft: Draft) {
    if (dialog?.kind !== 'edit') return;
    if (!dialog.rule || !dialog.previous) {
      void mutate(base, { ...scope, draft }, 'POST', '已保存规则草稿');
      return;
    }
    const previous = dialog.previous;
    void mutate(base + '/' + encodeURIComponent(dialog.rule.id) + '/draft',
      { ...draft, version: previous.version, revision: previous.publishedAt ? 0 : previous.revision }, 'PUT', '已保存规则草稿');
  }

  const latest = detailPage === 1 ? detail?.versions[0] : undefined;
  const viewed = detail?.versions.find(item => item.version === version);
  const effectiveDate = asOf || list?.today || '';

  return <div className="rule-workspace">
    <div className="module-tabs"><Tabs label="规则类别" items={tabs} value={kind} onChange={next => {
      if (next === kind) return;
      setKind(next); setPage(1); setKeyword(''); setList(undefined); setNotice(''); select('');
    }} /></div>
    <header className="section-header">
      <h2>{kind === 'weight' ? '权重规则' : '佣金规则'}</h2>
      <span className="pill blue">{department}</span>
      {list?.canManage && <button className="button primary push-end" onClick={() => open({ kind: 'edit' })}>
        <Plus size={16} />新建规则</button>}
    </header>
    <div className="toolbar pane-inset">
      <SearchInput label="搜索规则" value={keyword} onChange={value => { setKeyword(value); setPage(1); }}
        placeholder="规则名称、委托方、业务类型或手别" />
      <label className="inline-field">查询日期<input type="date" value={effectiveDate} min="1900-01-01" max="9999-12-31"
        onChange={event => { setAsOf(event.target.value); setPage(1); }} /></label>
      {asOf && <button className="text-button" onClick={() => { setAsOf(''); setPage(1); }}>回到今天</button>}
    </div>
    <div className="rule-workspace-note muted">试运行规则配置。CPMS 计算及结算口径待核验。</div>
    {notice && <div className="pane-inset"><Notice tone="success">{notice}</Notice></div>}
    {listError && <div className="pane-inset"><Notice>{listError} <button className="text-button"
      onClick={() => refresh(value => value + 1)}>重试</button></Notice></div>}
    {!list && !listError && <Empty loading>正在读取规则…</Empty>}
    {list?.items.length === 0 && <Empty>{keyword ? '暂无匹配规则' : '该类型暂无规则'}</Empty>}
    {!!list?.items.length && <>
      <div className="table-scroll"><table aria-label="规则列表">
        <thead><tr><th scope="col">名称</th><th scope="col">适用范围</th><th scope="col">查询日版本</th>
          <th scope="col">下次生效</th>{list.canManage && <th scope="col">草稿</th>}</tr></thead>
        <tbody>{list.items.map(rule => <tr key={rule.id} className={selected === rule.id ? 'selected-row' : undefined}>
          <td><button className="text-button" aria-expanded={selected === rule.id}
            onClick={() => select(selected === rule.id ? '' : rule.id)}>{rule.name}</button></td>
          <td>{scopeLabel(rule)}</td>
          <td>{rule.activeVersion ? <><span className={'pill ' + (rule.activeEnabled ? 'green' : 'amber')}>
            v{rule.activeVersion} · {rule.activeEnabled ? '启用' : '停用'}</span> <time>{rule.activeOn}</time></> : '—'}</td>
          <td>{rule.nextOn ?? '—'}</td>
          {list.canManage && <td>{rule.draftVersion ? <span className="pill blue">v{rule.draftVersion} · 草稿</span> : '—'}</td>}
        </tr>)}</tbody>
      </table></div>
      <PageControls page={page} onPage={setPage} canNext={list.hasNext} />
    </>}
    {selected && <section className="rule-history" aria-label="规则版本历史">
      <header className="section-header">
        <h3>{detail?.rule.name ?? '版本历史'}</h3>
        {detail && <span className="muted">{scopeLabel(detail.rule)}</span>}
        <div className="toolbar push-end">
          {list?.canManage && detail && latest && <>
            <button className="button" onClick={() => open({ kind: 'edit', rule: detail.rule, previous: latest })}>
              {latest.publishedAt ? '新建版本' : '编辑草稿'}</button>
            {!latest.publishedAt && <button className="button primary"
              onClick={() => open({ kind: 'publish', rule: detail.rule, version: latest })}>发布版本</button>}
          </>}
          <button className="icon-button" aria-label="关闭规则历史" onClick={() => select('')}><X size={16} /></button>
        </div>
      </header>
      {detailError && <div className="pane-inset"><Notice>{detailError} <button className="text-button"
        onClick={() => refresh(value => value + 1)}>重试</button></Notice></div>}
      {!detail && !detailError && <Empty loading>正在读取版本历史…</Empty>}
      {detail && <>
        <div className="table-scroll"><table aria-label="规则版本明细">
          <thead><tr><th scope="col">版本</th><th scope="col">生效日期</th><th scope="col">状态</th>
            <th scope="col">生效后</th><th scope="col">操作人</th><th scope="col">操作时间</th></tr></thead>
          <tbody>{detail.versions.map(item => <tr key={item.version} className={viewed === item ? 'selected-row' : undefined}>
            <td><button className="text-button" aria-expanded={viewed === item}
              onClick={() => showVersion(viewed === item ? undefined : item.version)}>v{item.version}</button></td>
            <td>{item.effectiveOn}</td>
            <td>{item.version === detail.activeVersion ? <span className="pill green">查询日版本</span>
              : item.publishedAt ? (item.effectiveOn > effectiveDate ? '已排期' : '历史版本') : <span className="pill blue">草稿</span>}</td>
            <td>{item.enabled ? '启用' : '停用'}</td>
            <td>{item.publishedBy || item.savedBy}</td>
            <td>{displayTime(item.publishedAt || item.savedAt)}</td>
          </tr>)}</tbody>
        </table></div>
        {(detailPage > 1 || detail.hasNext) && <PageControls page={detailPage} canNext={detail.hasNext}
          onPage={next => { showVersion(undefined); setDetailPage(next); }}>版本历史</PageControls>}
        {viewed && <div className="pane-inset rule-version-values"><h3>v{viewed.version} 配置</h3><RuleValues settings={viewed.settings} /></div>}
      </>}
    </section>}
    {dialog?.kind === 'edit' && list && <RuleEditor kind={kind} existing={dialog.rule} previous={dialog.previous}
      today={list.today} people={list.people} close={close} save={save} error={error} busy={busy} />}
    {dialog?.kind === 'publish' && <Modal title="确认发布规则" close={close}>
      <div className="pane-inset rule-version-values">
        <p>{dialog.rule.name} v{dialog.version.version} 将于 {dialog.version.effectiveOn} {dialog.version.enabled ? '启用' : '停用'}。</p>
        <p className="muted">发布后保留此版本的配置，后续变更通过新版本生效。</p>
        {error && <Notice>{error}</Notice>}
        <div className="toolbar">
          <button className="button push-end" disabled={busy} onClick={close}>取消</button>
          <button className="button primary" disabled={busy} onClick={() => void mutate(
            base + '/' + encodeURIComponent(dialog.rule.id) + '/publish',
            { version: dialog.version.version, revision: dialog.version.revision }, 'POST', '已发布规则版本',
          )}>{busy ? '发布中…' : '确认发布'}</button>
        </div>
      </div>
    </Modal>}
  </div>;
}
