import { useDeferredValue, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronRight, Clock, Copy, Download, Eye, File as FileOutline, FileSpreadsheet, FileText, Folder, FolderInput,
  FolderOpen, FolderPlus, Info, Network, Share2, Star, Trash2, Upload, X } from 'lucide-react';
import { type Client, displayTime, downloadBlob, errorText, postJSON } from './api';
import { FilePermissions, FileVersions, PDFReader, isPDF, type Permissions } from './modules/files/document';
import { collator, Empty, Modal, Notice, PageControls, SearchInput, SortHeading, Tabs, useRows, useWideDetail } from './ui';

type View = 'personal'|'department'|'recent'|'favorites'|'shared'|'received'|'trash'|'smb';
type Space = 'personal'|'department';
type Action = 'move'|'copy'|'trash'|'restore';
type Entry = { id: string; name: string; kind: 'folder'|'file'; space: Space|'smb'; parent: string; size: number;
  creator: string; modifiedBy: string; createdAt: string; modifiedAt: string; favorite: boolean; deleted: boolean; canManage: boolean; canDownload: boolean };
type Member = { name: string; code: string };
type Details = { file: Entry; members: Member[]; activity: { actor: string; action: string; createdAt: string; ip?: string; result?: string }[]; location?: string[]; permissions?: Permissions };
type SMB = { configured: boolean; writable: boolean; limited?: boolean; items: { name: string; path: string; kind: Entry['kind']; size: number; modifiedAt: string }[] };
type SortKey = 'name'|'modifiedAt'|'size'|'kind';
type Crumb = { id: string; name: string };
type CreateAction = 'upload'|'folder';

const views = [
  { id: 'personal', text: '我的文件', Icon: Folder }, { id: 'recent', text: '最近访问', Icon: Clock },
  { id: 'favorites', text: '我的收藏', Icon: Star }, { id: 'shared', text: '我分享的', Icon: Share2 },
  { id: 'received', text: '与我共享', Icon: FolderInput }, { id: 'trash', text: '回收站', Icon: Trash2 },
  { id: 'department', text: '企业共享目录', Icon: FolderOpen }, { id: 'smb', text: '外部存储（SMB）', Icon: Network },
] as const;
const detailTabs = [{ id:'details', text:'详情' }, { id:'permissions',text:'权限' }, { id:'activity',text:'操作审计' }, { id:'versions',text:'版本' }] as const;
type DetailTab = typeof detailTabs[number]['id'];
const operationNames = { move:'移动', copy:'复制', trash:'删除', restore:'恢复' };
const textTypes = /\.(txt|csv|md|json|log)$/i;
const compare = (a: Entry, b: Entry, key: SortKey) => key === 'size' ? a.size - b.size : collator.compare(a[key], b[key]);
const query = (params: Record<string,string>) => '?' + new URLSearchParams(params);
const put = (data:unknown):RequestInit => ({ method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) });
const rootName = (view:View) => views.find(item => item.id === view)?.text ?? '';

function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  const kb = bytes / 1024;
  return kb < 1024 ? new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(kb) + ' KB'
    : kb < 1024 * 1024 ? (kb / 1024).toFixed(1) + ' MB' : (kb / (1024 * 1024)).toFixed(1) + ' GB';
}

function entryType(entry:Entry) {
  return entry.kind === 'folder' ? '文件夹' : entry.name.includes('.') ? entry.name.split('.').at(-1)?.toUpperCase() : '文件';
}

function FileIcon({ entry }: { entry:Entry }) {
  const spreadsheet = /\.(xlsx?|csv)$/i.test(entry.name);
  const Icon = entry.kind === 'folder' ? Folder : spreadsheet ? FileSpreadsheet : /\.(pdf|docx?|txt|md)$/i.test(entry.name) ? FileText : FileOutline;
  return <span className={'file-icon' + (entry.kind === 'folder' ? ' folder-color' : spreadsheet ? ' spreadsheet' : '')}>
    <Icon size={18} aria-hidden="true" /></span>;
}

function contentPath(entry:Entry) {
  return entry.space === 'smb' ? '/file-center/smb/content' + query({path:entry.id}) : '/file-center/' + entry.id + '/content';
}

export default function Files({ client, department, target, startUpload }: {
  client: Client; department: string; target?: string; startUpload: boolean;
}) {
  const wideDetails = useWideDetail();
  const [view, setView] = useState<View>('department');
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [smb, setSMB] = useState<SMB>();
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState(target);
  const [pdf, setPDF] = useState<Entry>();
  const [pdfVersion, setPDFVersion] = useState(0);
  const [pdfRevision, setPDFRevision] = useState(0);
  const [tab, setTab] = useState<DetailTab>('details');
  const [detail, setDetail] = useState<Details>();
  const [auditRevision, setAuditRevision] = useState(0);
  const pdfPermissions = detail?.file.id === pdf?.id ? detail?.permissions : undefined;
  const [smbSelected, setSMBSelected] = useState<Entry>();
  const [checked, setChecked] = useState<string[]>([]);
  const fileTable = useRef<HTMLTableElement>(null);
  const [operation, setOperation] = useState<{ action: Action; items: Entry[] }>();
  const [modal, setModal] = useState<CreateAction | null>(startUpload ? 'upload' : null);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busyDownload, setBusyDownload] = useState(false);
  const parent = crumbs.at(-1)?.id ?? '';
  const needle = useDeferredValue(filter.trim().toLowerCase());
  const visible = (entries ?? []).filter(row => row.name.toLowerCase().includes(needle));
  const table = useRows<Entry, SortKey>(visible, 'modifiedAt', compare, 'descending');
  const chosen = visible.filter(row => checked.includes(row.id));
  const selectedEntry = visible.find(row => row.id === selected);
  const single = chosen.length === 0 ? selectedEntry : undefined;
  const actionEntries = chosen.length > 0 ? chosen : single ? [single] : [];
  const canCreate = view === 'personal' || view === 'department' || (view === 'smb' && smb?.writable);
  const canManage = actionEntries.length > 0 && actionEntries.every(item => item.canManage && item.space !== 'smb');
  const canTransfer = canManage && actionEntries.every(item => item.space === actionEntries[0].space) && view !== 'trash';
  const canDownload = actionEntries.length > 0 && actionEntries.every(item => !item.deleted && item.kind === 'file' && item.canDownload) &&
    (actionEntries.length === 1 || actionEntries.every(item => item.space !== 'smb'));
  const base = rootName(view) + (view === 'department' ? ' / ' + department : '');

  useEffect(() => {
    const controller = new AbortController();
    if (view === 'smb') {
      client.json<SMB>('/file-center/smb' + query({ path:parent }), { signal:controller.signal }).then(response => {
        if (controller.signal.aborted) return;
        setSMB(response);
        setEntries(response.items.map(row => ({ id:row.path, name:row.name, kind:row.kind, size:row.size, modifiedAt:row.modifiedAt,
          space:'smb', parent, creator:'', modifiedBy:'', createdAt:'', favorite:false, deleted:false, canManage:false, canDownload:true })));
        setError('');
      }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    } else {
      client.json<Entry[]>('/file-center' + query({ view,parent }), { signal:controller.signal }).then(rows => {
        if (!controller.signal.aborted) { setEntries(rows); setError(''); }
      }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    }
    return () => controller.abort();
  }, [client,view,parent,revision]);

  function refresh(message:string) {
    setRevision(value => value + 1); setNotice(message); setError('');
  }
  function navigate(next:View,nextCrumbs:Crumb[] = []) {
    if (next !== view || nextCrumbs.at(-1)?.id !== crumbs.at(-1)?.id) setEntries(null);
    if (next !== 'smb') setSMB(undefined);
    setView(next); setCrumbs(nextCrumbs); setSelected(undefined); setSMBSelected(undefined); setPDF(undefined);
    setChecked([]); setFilter(''); setNotice(''); setError(''); table.setPage(1);
  }

  async function download(items:Entry[]) {
    setError(''); setBusyDownload(true);
    try {
      if (items.length === 1) await client.download(contentPath(items[0]),items[0].name);
      else downloadBlob(await client.blob('/file-center/download',postJSON({ids:items.map(row => row.id)})), '文件批量下载.zip');
      setRevision(value => value + 1);
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusyDownload(false); }
  }

  function openDetails(row:Entry) {
    setPDF(undefined); setTab('details'); setSelected(row.id);

    setSMBSelected(row.space === 'smb' ? row : undefined);
  }
  function openPDF(row: Entry, version = 0, keepTab = false) {
    setSelected(row.id);
    setSMBSelected(undefined);
    setPDF(row); setPDFVersion(version);
    if (!keepTab) setTab('details');
  }
  function refreshDocument() {
    setPDFRevision(value => value + 1);
    setRevision(value => value + 1);
  }
  function closeDetail() {
    setSelected(undefined); setSMBSelected(undefined); setPDF(undefined); setDetail(undefined);
  }
  function openFolder(row:Entry) {
    if (row.deleted) { openDetails(row); return; }
    const next = row.space as View;
    navigate(next, [...(view === next && parent === row.parent ? crumbs : []), {id:row.id,name:row.name}]);
    if (wideDetails) openDetails(row);
  }
  function favorite(row:Entry) {
    void client.json('/file-center/' + row.id + '/favorite',put({favorite:!row.favorite}))
      .then(() => refresh(row.favorite ? '已取消收藏。' : '已添加到收藏。')).catch(cause => setError(errorText(cause)));
  }
  async function submitAction(action:Action,destination:string) {
    if (!operation) return;
    await client.json('/file-center/actions',postJSON({action,ids:operation.items.map(entry => entry.id),parent:destination}));
    setOperation(undefined); setChecked([]); closeDetail();
    refresh(action === 'trash' ? '已移入回收站。' : '已' + operationNames[action] + '。');
  }

  function openOperation(action: Action) {
    setOperation({ action, items: actionEntries });
  }

  const managementActions = <>
    {view !== 'trash' && <>
      <button className="button" disabled={!canTransfer} onClick={() => openOperation('move')}><FolderInput size={16} />移动</button>
      <button className="button" disabled={!canTransfer} onClick={() => openOperation('copy')}><Copy size={16} />复制</button>
    </>}
    <button className="button" disabled={!canManage} onClick={() => openOperation(view === 'trash' ? 'restore' : 'trash')}>
      {view === 'trash' ? '恢复' : <><Trash2 size={16} />删除</>}
    </button>
  </>;

  return <section className="file-center" aria-label="文件工作区">
    <div className={'file-center-grid' + (selected && (wideDetails || pdf) ? ' with-details' : '') + (pdf ? ' pdf-workspace' : '')}>
      {pdf ? <PDFReader key={pdf.id + ':' + pdfVersion} id={pdf.id} client={client} name={pdf.name}
        description={fileSize(detail?.file.id === pdf.id ? detail.file.size : pdf.size) + ' · ' + displayTime(detail?.file.id === pdf.id ? detail.file.modifiedAt : pdf.modifiedAt)}
        permissions={pdfPermissions} version={pdfVersion} revision={pdfRevision} close={closeDetail} openTab={setTab}
        recorded={() => setAuditRevision(value => value + 1)} /> : <>
      <aside className="surface file-tree">
        <header className="section-header"><h2>文件导航</h2></header>
        <nav aria-label="文件目录">
          {views.map(({ id,text,Icon }) => <div className="file-nav-group" key={id}>
            <button aria-current={view === id ? 'page' : undefined} onClick={() => navigate(id)}>
              <Icon size={16} />{text}
            </button>
            {id === 'department' && view === id && <button className="tree-item" onClick={() => navigate('department')}>
              <FolderOpen size={16} />{department}
            </button>}
            {view === id && (id === 'personal' || id === 'department' || id === 'smb') && crumbs.map((crumb,index) =>
              <button className="tree-item" key={crumb.id} aria-current={index === crumbs.length - 1 ? 'page' : undefined}
                onClick={() => navigate(view,crumbs.slice(0,index+1))}><Folder size={15} />{crumb.name}</button>)}
          </div>)}
        </nav>
      </aside>
      <div className="surface file-main">
        <header className="section-header file-header"><div className="breadcrumbs file-breadcrumb">
          <button className="text-button" onClick={() => navigate(view)}>{base}</button>
          {crumbs.map((crumb,index) => <span className="inline-icon" key={crumb.id}><ChevronRight size={13} />
            <button className="text-button" aria-current={index === crumbs.length - 1 ? 'page' : undefined}
              onClick={() => navigate(view,crumbs.slice(0,index+1))}>{crumb.name}</button>
          </span>)}
        </div>
          {canCreate && <div className="toolbar push-end">
            <button className="button primary" onClick={() => setModal('upload')}><Upload size={16} />上传文件</button>
            <button className="button" onClick={() => setModal('folder')}><FolderPlus size={16} />新建文件夹</button>
          </div>}
        </header>
        <div className="toolbar pane-inset">
          <SearchInput label="按文件名搜索" value={filter} onChange={value => { setFilter(value); setChecked([]); table.setPage(1); }}
            placeholder="搜索当前目录或视图" />
          <button className="button" onClick={() => refresh('')}>刷新</button>
        </div>
        {(notice || error) && <div className="pane-inset">{notice && <Notice tone="success">{notice}</Notice>}{error && <Notice>{error}</Notice>}</div>}
        {view === 'smb' && smb?.configured === false && <Empty>当前部门尚未配置 SMB 映射</Empty>}
        {view === 'smb' && smb?.limited && <div className="pane-inset"><Notice tone="info">目录最多显示 500 项。</Notice></div>}
        {chosen.length > 0 && <div className="toolbar pane-inset selection-bar" role="region" aria-label="文件批量操作">
          <strong role="status">已选 {chosen.length} 项</strong>
          <button className="button" disabled={!canDownload || busyDownload} onClick={() => void download(chosen)}>
            <Download size={16} />下载所选
          </button>
          {managementActions}
          <button className="text-button push-end" onClick={() => {
            const focus = fileTable.current?.querySelector<HTMLInputElement>('tbody input:checked')
              ?? fileTable.current?.closest('.file-main')?.querySelector<HTMLInputElement>('input[type=search]');
            setChecked([]);
            focus?.focus({ preventScroll: true });
          }}>取消选择</button>
        </div>}
        {(view !== 'smb' || smb?.configured) && <div className="table-scroll"><table ref={fileTable} aria-label={view === 'department' ? '部门文件' : '文件列表'}>
          <thead><tr>
            <th><input type="checkbox" aria-label="全选当前页" disabled={table.rows.length === 0}
              checked={table.rows.length > 0 && table.rows.every(row => checked.includes(row.id))}
              onChange={event => {
                const ids = table.rows.map(row => row.id);
                setChecked(current => event.target.checked ? [...new Set([...current,...ids])] : current.filter(id => !ids.includes(id)));
              }} /></th>
            <SortHeading order={table.order('name')} onClick={() => table.sort('name')}>名称</SortHeading>
            <SortHeading order={table.order('kind')} onClick={() => table.sort('kind')}>类型</SortHeading>
            <SortHeading numeric order={table.order('size')} onClick={() => table.sort('size')}>大小</SortHeading>
            <th scope="col">修改人</th>
            <SortHeading order={table.order('modifiedAt')} onClick={() => table.sort('modifiedAt')}>修改时间</SortHeading>
            <th scope="col">操作</th>
          </tr></thead>
          <tbody>{table.rows.map(row => <tr key={row.id} className={row.id === selected ? 'selected-row' : undefined}>
            <td><input type="checkbox" aria-label={'选择 ' + row.name} checked={checked.includes(row.id)} onChange={() =>
              setChecked(current => current.includes(row.id) ? current.filter(id => id !== row.id) : [...current,row.id])} /></td>
            <td><button className="file-link" aria-pressed={row.id === selected} onClick={() => row.kind === 'folder' ? openFolder(row) : row.space !== 'smb' && !row.deleted && isPDF(row.name) ? openPDF(row) : openDetails(row)}>
              <FileIcon entry={row} /><span title={row.name}>{row.name}</span></button></td>
            <td>{entryType(row)}</td><td className="number">{row.kind === 'folder' ? '—' : fileSize(row.size)}</td>
            <td><span className="file-actor" title={row.modifiedBy}>{row.modifiedBy || '—'}</span></td><td>{displayTime(row.modifiedAt)}</td>
            <td><div className="file-row-actions">
              <button className="icon-button" aria-label={'查看详情 ' + row.name} title="查看详情" onClick={() => openDetails(row)}><Info size={16} /></button>
              {row.space !== 'smb' && !row.deleted && <button className="icon-button" aria-label={(row.favorite ? '取消收藏 ' : '收藏 ') + row.name}
                aria-pressed={row.favorite} title={row.favorite ? '取消收藏' : '收藏'} onClick={() => favorite(row)}><Star size={16} /></button>}
            </div></td>
          </tr>)}</tbody>
        </table></div>}
        {!entries && !error && <Empty loading>正在读取目录…</Empty>}
        {entries && visible.length === 0 && (view !== 'smb' || smb?.configured) && <Empty>{needle ? '未找到匹配的文件或文件夹' : crumbs.length ? '此文件夹为空' : '此视图暂无文件'}</Empty>}
        {entries && (view !== 'smb' || smb?.configured) && <PageControls page={table.page} onPage={table.setPage} canNext={table.canNext}>
          共 {visible.length} 项
        </PageControls>}
      </div></>}
      {selected && <FileDetails key={view + ':' + selected} client={client} id={selected} external={smbSelected} department={department}
        close={closeDetail} revision={revision} tab={tab} onTab={setTab} updateDetail={setDetail}
        auditRevision={auditRevision} previewPDF={(row, version) => openPDF(row, version, true)}
        pdfVersion={pdfVersion} previewing={!!pdf} drawer={!wideDetails && !pdf} actions={!pdf && single && managementActions} reload={refresh} refreshDocument={refreshDocument} download={row => void download([row])} />}
    </div>
    {modal === 'upload' && <CreateDialog kind="file" client={client} view={view} parent={parent} close={() => setModal(null)}
      done={() => { setModal(null); setFilter(''); table.setPage(1); refresh('文件已上传。'); }} />}
    {modal === 'folder' && <CreateDialog kind="folder" client={client} view={view} parent={parent} close={() => setModal(null)}
      done={() => { setModal(null); setFilter(''); table.setPage(1); refresh('已新建文件夹。'); }} />}
    {operation && <ActionDialog action={operation.action} client={client} entries={operation.items}
      close={() => setOperation(undefined)} submit={submitAction} />}
  </section>;
}

function FileDetails({ id, client, external, department, revision, close, reload, download, tab, onTab,
  updateDetail, auditRevision, previewPDF, pdfVersion, previewing, refreshDocument, drawer, actions }: {
  id:string; client:Client; external?:Entry; department:string; revision:number; close:()=>void; reload:(message:string)=>void;
  download:(row:Entry)=>void; tab:DetailTab; onTab:(tab:DetailTab)=>void; updateDetail:(detail:Details)=>void;
  auditRevision:number; previewPDF:(row:Entry, version:number)=>void; pdfVersion:number; previewing:boolean; refreshDocument:()=>void; drawer: boolean; actions?: ReactNode;
}) {
  const [detail,setDetail] = useState<Details>();
  const [smbActivity,setSMBActivity] = useState<Details['activity']>([]);
  const activeAudit = tab === 'activity';
  const [error,setError] = useState('');
  const [preview,setPreview] = useState<string|null>(null);
  const [busy,setBusy] = useState(false);
  const [directory,setDirectory] = useState<Member[]>([]);
  const [members,setMembers] = useState<string[]>([]);
  const [sharing,setSharing] = useState(false);
  const active = useRef<AbortController|null>(null);

  useEffect(() => {
    if (external) return;
    const controller=new AbortController();
    client.json<Details>('/file-center/' + id,{signal:controller.signal}).then(value => {
      if (!controller.signal.aborted) { setDetail(value); updateDetail(value); setError(''); }
    }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  },[client,id,external,revision,updateDetail,activeAudit,auditRevision]);
  useEffect(() => {
    if (!external || tab !== 'activity') return;
    const controller = new AbortController();
    client.json<Details['activity']>('/file-center/smb/activity' + query({path:external.id}), {signal:controller.signal})
      .then(rows => { if (!controller.signal.aborted) setSMBActivity(rows); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  },[client,external,tab,revision]);
  useEffect(() => () => active.current?.abort(), []);
  const entry = external ?? detail?.file;
  const pdf = !!entry && entry.space !== 'smb' && entry.kind === 'file' && !entry.deleted && isPDF(entry.name);
  const canShare = !pdf && detail?.permissions?.inherit && !detail.permissions.source && entry?.space === 'personal' && entry.canManage && !entry.deleted && entry.kind === 'file';

  async function previewText(row:Entry) {
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    setBusy(true);setError('');
    try {
      const blob = await client.blob(contentPath(row), {signal:controller.signal});
      const text = await blob.slice(0,96*1024).text();
      if (!controller.signal.aborted) setPreview(text + (blob.size > 96*1024 ? '\n\n[预览已截断]' : ''));
    } catch (cause) {if (!controller.signal.aborted) setError(errorText(cause));}
    finally {if (!controller.signal.aborted) setBusy(false);}
  }

  async function editSharing() {
    setError('');
    try {
      const result = await client.json<{self:string;people:(Member & {department:string})[]}>('/directory');
      const myDepartment=result.people.find(person => person.code === result.self)?.department;
      setDirectory(result.people.filter(person => person.department === myDepartment && person.code !== result.self));
      setMembers((detail?.members ?? []).map(person => person.code).filter(code => code !== result.self));
      setSharing(true);
    } catch (cause) {setError(errorText(cause));}
  }

  async function saveSharing() {
    setBusy(true);setError('');
    try {
      await client.json('/file-center/' + id + '/shares',put({members}));
      setSharing(false);reload('协作权限已更新。');
    } catch (cause) {setError(errorText(cause));}
    finally {setBusy(false);}
  }

  const location = entry?.space === 'department' ? [rootName('department'),department,...(detail?.location ?? [])]
    : entry?.space === 'smb' ? [rootName('smb'),...(entry.parent ? entry.parent.split('/') : [])]
    : [rootName(entry?.canManage ? 'personal' : 'received'),...(detail?.location ?? [])];

  const auditLabels:Record<string,string> = { file_upload:'上传',file_download:'下载',file_move:'移动',file_copy:'复制',
    file_view:'查看',file_print:'打印',file_permissions:'调整权限',file_version_upload:'上传新版本',file_version_restore:'恢复版本',
    smb_download:'下载',smb_upload:'上传',smb_folder_create:'新建文件夹',file_copy_create:'创建副本',file_trash:'移入回收站',file_restore:'恢复',file_share:'更新协作权限',file_folder_create:'新建文件夹' };

  const records = external ? smbActivity : detail?.activity ?? [];

  const content = <>
    {entry && <>
      <div className="pane-inset detail-title"><FileIcon entry={entry} /><strong>{entry.name}</strong></div>
      <div className="module-tabs"><Tabs items={pdf ? detailTabs : detailTabs.slice(0, 3)} value={tab} onChange={onTab} label="文件详情视图" /></div>
      <div className="detail-body">
        {tab === 'details' && <>
          <dl className="facts">
            <div><dt>位置</dt><dd>{location.join(' / ')}</dd></div><div><dt>大小</dt><dd>{entry.space === 'smb' && entry.kind === 'folder' ? '—' : fileSize(entry.size)}</dd></div>
            <div><dt>创建人</dt><dd>{entry.creator || '—'}</dd></div><div><dt>修改人</dt><dd>{entry.modifiedBy || '—'}</dd></div>
            <div><dt>修改时间</dt><dd>{displayTime(entry.modifiedAt)}</dd></div>
          </dl>
          {entry.kind === 'file' && !entry.deleted && !previewing && <div className="detail-actions">
            <button className="button primary" disabled={!entry.canDownload} onClick={() => download(entry)}><Download size={16} />下载</button>
            {pdf && <button className="button" onClick={() => previewPDF(entry, 0)}><Eye size={16} />在线预览</button>}
            {textTypes.test(entry.name) && <button className="button" disabled={busy} onClick={() => void previewText(entry)}>
              <Eye size={16} />{busy ? '读取中…' : '在线预览'}</button>}
          </div>}
          {actions && <div className="detail-actions">{actions}</div>}
          {preview !== null && <pre className="text-preview">{preview || '空文本'}</pre>}
        </>}
        {tab === 'permissions' && <>
          {external && <p className="muted">由后台为当前部门配置的 SMB 映射授权。</p>}
          {detail?.permissions && !entry.deleted && <FilePermissions key={JSON.stringify(detail.permissions)} client={client} id={id}
            value={detail.permissions} canManage={entry.canManage && (detail.permissions.canManage ?? true)}
            pdf={pdf || entry.kind === 'folder'} reload={refreshDocument} />}
          {canShare && <p className="muted">默认空间权限下可设置同部门协作成员。</p>}
          {canShare && !sharing && <button className="button" onClick={() => void editSharing()}><Share2 size={16} />设置协作成员</button>}
          {sharing && <><fieldset className="file-share-fields"><legend>选择同部门协作者</legend>
            {directory.length === 0 && <p className="muted">暂无可选成员</p>}
            {directory.map(person => <label className="inline-field" key={person.code}><input type="checkbox" checked={members.includes(person.code)}
              onChange={() => setMembers(current => current.includes(person.code) ? current.filter(code => code !== person.code) : [...current,person.code])} />
              {person.name}</label>)}
          </fieldset><div className="detail-actions">
            <button className="button" onClick={() => setSharing(false)} disabled={busy}>取消</button>
            <button className="button primary" onClick={() => void saveSharing()} disabled={busy}>保存权限</button></div></>}
        </>}
        {tab === 'versions' && pdf && <FileVersions client={client} id={id} revision={revision} selected={pdfVersion}
          canEdit={detail?.permissions?.level === 'edit'} open={version => previewPDF(entry, version)} reload={refreshDocument} />}
        {tab === 'activity' && <>
          <strong>最近操作记录</strong>
          {!external && <button className="text-button" onClick={() => reload('')}>刷新记录</button>}
          {records.length === 0 && <p className="muted">暂无操作记录</p>}
          <ul className="file-audit">{records.map((row,index) => <li key={row.createdAt + ':' + index}>
            <strong>{row.actor} · {auditLabels[row.action] ?? row.action}</strong><time dateTime={row.createdAt}>{displayTime(row.createdAt)}</time>
            {row.result && <small>{row.result === 'success' ? '成功' : row.result === 'denied' ? '已拒绝' : '失败'}{row.ip ? ' · ' + row.ip : ''}</small>}
          </li>)}</ul>
        </>}
      </div>
    </>}
    {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
    {!entry && !error && <Empty loading>正在读取详情…</Empty>}
  </>;

  if (drawer) return <Modal title="文件详情" variant="side" close={close}>{content}</Modal>;
  return <aside className="surface detail-pane" aria-label="文件详情">
    <header className="detail-header"><h2>文件详情</h2><button className="icon-button" aria-label="关闭文件详情" onClick={close}><X size={17} /></button></header>
    {content}
  </aside>;
}

function CreateDialog({ kind, client, view, parent, close, done }: {
  kind:Entry['kind']; client:Client; view:View; parent:string; close:()=>void; done:()=>void;
}) {
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    setBusy(true);setError('');
    try {
      if (kind === 'folder') {
        const name=String(form.get('name') ?? '').trim();
        if (view === 'smb') await client.json('/file-center/smb' + query({path:parent,name,kind}),{method:'POST'});
        else await client.json('/file-center/folders',postJSON({name,view,parent}));
      } else {
        const file=form.get('file');
        if (!(file instanceof File) || !file.size || file.size > 5*1024*1024) throw new Error('请选择不超过 5 MB 的非空文件。');
        const endpoint=view === 'smb' ? '/file-center/smb' + query({path:parent,name:file.name,kind})
          : '/file-center/upload' + query({view,parent,name:file.name});
        await client.json(endpoint,{method:'POST',body:file});
      }
      done();
    } catch (cause) {setError(errorText(cause));}
    finally {setBusy(false);}
  }

  return <Modal title={kind === 'folder' ? '新建文件夹' : view === 'department' ? '上传部门文件' : '上传文件'}
    close={() => {if (!busy) close();}}>
    <form className="modal-form" onSubmit={submit}>
      {kind === 'folder' ? <label className="field">文件夹名称<input name="name" maxLength={180} required disabled={busy} /></label>
        : <><label className="field">选择文件<input type="file" name="file" disabled={busy} required /></label>
          <p className="muted">单个文件最多 5 MB。</p></>}
      {error && <Notice>{error}</Notice>}
      <div className="detail-actions"><button className="button" type="button" onClick={close} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy}>{kind === 'folder' ? '新建' : '上传'}</button></div>
    </form>
  </Modal>;
}

function ActionDialog({ action, client, entries, close, submit }:{
  action:Action;client:Client;entries:Entry[];close:()=>void;submit:(action:Action,destination:string)=>Promise<void>;
}) {
  const transfer = action === 'move' || action === 'copy';
  const space = entries[0]?.space ?? 'department';
  const [trail,setTrail] = useState<Crumb[]>([]);
  const [folders,setFolders] = useState<Entry[]>([]);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(transfer);
  const current=trail.at(-1)?.id ?? '';
  useEffect(() => {
    if (!transfer) return;
    const controller=new AbortController();
    client.json<Entry[]>('/file-center' + query({view:space,parent:current}), {signal:controller.signal}).then(rows => {
      if (!controller.signal.aborted) {setFolders(rows.filter(row => row.kind === 'folder'));setLoading(false);}
    }).catch(cause => {if (!controller.signal.aborted) {setLoading(false);setError(errorText(cause));}});
    return () => controller.abort();
  },[client,space,current,transfer]);

  return <Modal title={operationNames[action] + '所选项目'} close={() => {if (!busy) close();}}>
    <form className="modal-form" onSubmit={async event => {
      event.preventDefault();setBusy(true);setError('');
      try {await submit(action,current);} catch (cause) {setError(errorText(cause));} finally {setBusy(false);}
    }}>
      <p>{action === 'trash' ? '将以下项目移入回收站，之后可以恢复。' : '共 ' + entries.length + ' 项。'}</p>
      {transfer && <>
        <div className="breadcrumbs"><button className="text-button" type="button" onClick={() => {setTrail([]);setLoading(Boolean(current));}}>
          {rootName(space)}</button>{trail.map((part,index) => <span className="inline-icon" key={part.id}><ChevronRight size={13} />
          <button className="text-button" type="button" onClick={() => {setTrail(trail.slice(0,index+1));setLoading(current !== part.id);}}>{part.name}</button>
        </span>)}</div>
        {loading ? <Empty loading>正在读取目标目录…</Empty> : <ul className="file-target-folders">
          {folders.map(folder => <li key={folder.id}><button type="button" className="button" disabled={entries.some(row => row.id === folder.id)}
            onClick={() => {setTrail([...trail,{id:folder.id,name:folder.name}]);setLoading(true);}}><Folder size={16} />{folder.name}</button></li>)}
        </ul>}
      </>}
      {error && <Notice>{error}</Notice>}
      <div className="detail-actions"><button type="button" className="button" onClick={close} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy || loading}>确认{operationNames[action]}</button></div>
    </form>
  </Modal>;
}
