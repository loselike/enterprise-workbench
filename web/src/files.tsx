import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Clock, Copy, Download, Ellipsis, Eye, File as FileOutline, FileSpreadsheet, FileText,
  Filter, Folder, FolderInput, FolderOpen, FolderPlus, Info, LayoutGrid, List, Network, RefreshCw, Share2, Star, Trash2,
  Search, Upload, X } from 'lucide-react';
import type { DragEvent } from 'react';
import { ApiError, type Client, displayTime, downloadBlob, errorText, postJSON } from './api';
import { FilePermissions, FileVersions, PDFReader, isPDF, type Permissions } from './modules/files/document';
import { FileSearch } from './modules/files/file-search';
import { FileUpload } from './modules/files/file-upload';
import { FilePopover } from './modules/files/file-popover';
import { FileHandover, StorageQuota } from './modules/files/storage-management';
import { collator, Empty, Modal, Notice, PageControls, SearchInput, SortHeading, Tabs, useMediaQuery, useRows, useWideDetail } from './ui';
import './modules/files/file-center.css';

const OfficePreview = lazy(() => import('./modules/files/office-preview'));
const TextPreview = lazy(() => import('./modules/files/text-preview'));
const inlineFileLimit = 5 * 1024 * 1024;
const officeTypes = /\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/i;
type FileConfig = { uploadLimit: number; officePreview: boolean; contentSearch: boolean };

type View = 'personal'|'department'|'recent'|'favorites'|'shared'|'received'|'trash'|'smb';
type Space = 'personal'|'department';
type Action = 'move'|'copy'|'trash'|'restore';
type Entry = { id: string; name: string; kind: 'folder'|'file'; space: Space|'smb'; parent: string; size: number;
  creator: string; modifiedBy: string; createdAt: string; modifiedAt: string; favorite: boolean; deleted: boolean; canManage: boolean; canDownload: boolean; canMove: boolean; canReceive: boolean };
type Member = { name: string; code: string };
type IndexState = 'pending' | 'indexing' | 'retry' | 'ready' | 'unsupported' | 'empty';
const indexStatus: Record<IndexState, string> = {
  pending:'待索引', indexing:'正在索引', retry:'等待重试', ready:'可搜索', unsupported:'不支持正文提取', empty:'暂无可索引文本',
};
type Details = { file: Entry; owner?: string; members: Member[]; activity: { actor: string; action: string; createdAt: string; ip?: string; result?: string; ownership?: string }[]; location?: string[]; permissions?: Permissions; indexState?: IndexState };
type SMB = { configured: boolean; writable: boolean; limited?: boolean; items: { name: string; path: string; kind: Entry['kind']; size: number; modifiedAt: string }[] };
type SortKey = 'name'|'modifiedAt'|'size'|'kind';
type SortOrder = 'ascending' | 'descending';
type FilePage = { items: Entry[]; page: number; total: number };
type Crumb = { id: string; name: string };
type CreateAction = 'upload'|'folder';

const fileDragType = 'application/x-workbench-file';

const views = [
  { id: 'personal', text: '我的文件', Icon: Folder }, { id: 'recent', text: '最近访问', Icon: Clock },
  { id: 'favorites', text: '我的收藏', Icon: Star }, { id: 'shared', text: '我分享的', Icon: Share2 },
  { id: 'received', text: '与我共享', Icon: FolderInput }, { id: 'trash', text: '回收站', Icon: Trash2 },
  { id: 'department', text: '企业共享目录', Icon: FolderOpen }, { id: 'smb', text: '外部存储（SMB）', Icon: Network },
] as const;
const detailTabs = [{ id:'details', text:'详情' }, { id:'permissions',text:'权限' }, { id:'activity',text:'操作审计' }, { id:'versions',text:'版本' }] as const;
type DetailTab = typeof detailTabs[number]['id'];
const operationNames = { move:'移动', copy:'复制', trash:'删除', restore:'恢复' };
const textTypes = /\.(txt|csv|tsv|md|json|log)$/i;
const canPreviewText = (row: Entry) => row.kind === 'file' && !row.deleted && textTypes.test(row.name);
const compare = (a: Entry, b: Entry, key: SortKey) => {
  if (key === 'size') return a.size - b.size;
  if (key === 'kind') return collator.compare(entryType(a), entryType(b));
  return collator.compare(a[key], b[key]);
};
const query = (params: Record<string,string>) => '?' + new URLSearchParams(params);
const put = (data:unknown):RequestInit => ({ method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) });
const rootName = (view:View) => views.find(item => item.id === view)?.text ?? '';

function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  const kb = bytes / 1024;
  return kb < 1024 ? new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(kb) + ' KB'
    : kb < 1024 * 1024 ? (kb / 1024).toFixed(1) + ' MB' : (kb / (1024 * 1024)).toFixed(1) + ' GB';
}

const typeLabels = { folder: '文件夹', word: 'Word 文档', spreadsheet: 'Excel 表格', pdf: 'PDF 文档', other: '其他文件' };
type FileType = keyof typeof typeLabels;
const listTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
});

function fileType(entry: Entry): FileType {
  if (entry.kind === 'folder') return 'folder';
  if (/\.docx?$/i.test(entry.name)) return 'word';
  if (/\.xlsx?$/i.test(entry.name)) return 'spreadsheet';
  if (isPDF(entry.name)) return 'pdf';
  return 'other';
}

function entryType(entry: Entry) {
  const type = fileType(entry);
  if (type !== 'other') return typeLabels[type];
  const extension = entry.name.match(/\.([a-z0-9]+)$/i)?.[1];
  return extension ? extension.toUpperCase() + ' 文件' : '文件';
}

function FileIcon({ entry }: { entry: Entry }) {
  const type = fileType(entry);
  const delimited = type === 'other' && /\.(csv|tsv)$/i.test(entry.name);
  const Icon = type === 'folder' ? Folder : type === 'spreadsheet' || delimited ? FileSpreadsheet
    : type === 'word' || type === 'pdf' ? FileText : FileOutline;
  return <span className={'file-icon file-kind-' + (delimited ? 'delimited' : type)}>
    <Icon size={type === 'folder' ? 22 : 20} aria-hidden="true" />
  </span>;
}

function contentPath(entry:Entry) {
  return entry.space === 'smb' ? '/file-center/smb/content' + query({path:entry.id}) : '/file-center/' + entry.id + '/content';
}

export default function Files({ client, department, target, startUpload }: {
  client: Client; department: string; target?: string; startUpload: boolean;
}) {
  const wideDetails = useWideDetail();
  const compact = useMediaQuery('(max-width: 600px)');
  const [view, setView] = useState<View>('department');
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [smbEntries, setSMBEntries] = useState<Entry[] | null>(null);
  const [serverPage, setServerPage] = useState(1);
  const [serverSort, setServerSort] = useState<{ key: SortKey; order: SortOrder }>({ key: 'modifiedAt', order: 'descending' });
  const [serverResult, setServerResult] = useState<{ key: string; data: FilePage }>();
  const [smb, setSMB] = useState<SMB>();
  const [filter, setFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState<FileType | ''>('');
  const [layoutChoice, setLayout] = useState<'list' | 'grid'>();
  const layout = layoutChoice ?? (compact ? 'grid' : 'list');
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [pageSize, setPageSize] = useState(20);
  const [departmentExpanded, setDepartmentExpanded] = useState(true);
  const [rootFolders, setRootFolders] = useState<Crumb[]>([]);
  const [selected, setSelected] = useState(target);
  const [focused, setFocused] = useState('');
  const [storagePanel, setStoragePanel] = useState<'quota' | 'handover'>();
  const [fileConfig, setFileConfig] = useState<FileConfig>();
  const [office, setOffice] = useState<Entry>();
  const [textPreview, setTextPreview] = useState<Entry>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [pdf, setPDF] = useState<Entry>();
  const [pdfVersion, setPDFVersion] = useState(0);
  const [pdfRevision, setPDFRevision] = useState(0);
  const [tab, setTab] = useState<DetailTab>('details');
  const [detail, setDetail] = useState<Details>();
  const [auditRevision, setAuditRevision] = useState(0);
  const pdfPermissions = detail?.file.id === pdf?.id ? detail?.permissions : undefined;
  const [smbSelected, setSMBSelected] = useState<Entry>();
  const [checked, setChecked] = useState<Entry[]>([]);
  const fileList = useRef<HTMLDivElement>(null);
  const dragFile = useRef<{ row: Entry; listing: string } | undefined>(undefined);
  const [dropFolder, setDropFolder] = useState<string>();
  const [movingFile, setMovingFile] = useState(false);
  const [operation, setOperation] = useState<{ action: Action; items: Entry[] }>();
  const [modal, setModal] = useState<CreateAction | null>(startUpload ? 'upload' : null);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busyDownload, setBusyDownload] = useState(false);
  const parent = crumbs.at(-1)?.id ?? '';
  const needle = useDeferredValue(filter.trim().toLowerCase());
  const path = '/file-center' + query({
    view, parent, q: needle, type: typeFilter, page: String(serverPage), size: String(pageSize),
    sort: serverSort.key, direction: serverSort.order === 'ascending' ? 'asc' : 'desc', focus: focused,
  });
  const requestKey = path + '#' + revision;
  const pageData = serverResult?.key === requestKey ? serverResult.data : undefined;
  const local = view === 'smb';
  const entries = local ? smbEntries : pageData?.items;
  const smbVisible = (smbEntries ?? []).filter(row => row.name.toLowerCase().includes(needle) &&
    (!typeFilter || fileType(row) === typeFilter));
  const localTable = useRows<Entry, SortKey>(smbVisible, 'modifiedAt', compare, 'descending', pageSize);
  const table = local ? localTable : {
    rows: pageData?.items ?? [], page: pageData?.page ?? serverPage,
    canNext: Boolean(pageData && pageData.page * pageSize < pageData.total),
    order: (key: SortKey) => key === serverSort.key ? serverSort.order : undefined,
  };
  const total = local ? smbVisible.length : pageData?.total ?? 0;
  const chosen = checked;
  const selectedEntry = entries?.find(row => row.id === selected) ?? (detail?.file.id === selected ? detail?.file : undefined);
  const single = chosen.length === 0 ? selectedEntry : undefined;
  const canCreate = view === 'personal' || view === 'department' || (view === 'smb' && smb?.writable);
  const allOnPage = table.rows.length > 0 && table.rows.every(row => checked.some(item => item.id === row.id));
  const base = rootName(view) + (view === 'department' ? ' / ' + department : '');

  useEffect(() => {
    const controller = new AbortController();
    void client.json<FileConfig>('/file-center/config', { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setFileConfig(value); })
      .catch(() => {});
    return () => controller.abort();
  }, [client]);

  useEffect(() => {
    if (view !== 'smb') return;
    const controller = new AbortController();
    client.json<SMB>('/file-center/smb' + query({ path:parent }), { signal:controller.signal }).then(response => {
      if (controller.signal.aborted) return;
      setSMB(response);
      setSMBEntries(response.items.map(row => ({ id:row.path, name:row.name, kind:row.kind, size:row.size, modifiedAt:row.modifiedAt,
        space:'smb', parent, creator:'', modifiedBy:'', createdAt:'', favorite:false, deleted:false, canManage:false, canDownload:true, canMove:false, canReceive:false })));
      setError('');
    }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client,view,parent,revision]);

  useEffect(() => {
    if (view === 'smb') return;
    const controller = new AbortController();
    client.json<FilePage>(path, { signal:controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setServerResult({ key: requestKey, data });
      setError('');
    }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client,view,path,requestKey]);

  useEffect(() => {
    if (view !== 'department' || parent) return;
    const controller = new AbortController();
    client.json<Entry[]>('/file-center?view=department', { signal:controller.signal }).then(rows => {
      if (!controller.signal.aborted) setRootFolders(rows.filter(row => row.kind === 'folder').map(({ id, name }) => ({ id, name })));
    }).catch(() => {});
    return () => controller.abort();
  }, [client,view,parent,revision]);

  const recordPreview = useCallback(() => setAuditRevision(value => value + 1), []);

  function refresh(message:string) {
    setRevision(value => value + 1); setNotice(message); setError('');
  }
  function navigate(next:View,nextCrumbs:Crumb[] = []) {
    if (next !== view || nextCrumbs.at(-1)?.id !== crumbs.at(-1)?.id) setSMBEntries(null);
    if (next !== 'smb') setSMB(undefined);
    setView(next); setCrumbs(nextCrumbs); setSelected(undefined); setSMBSelected(undefined); setPDF(undefined);
    setFocused('');
    setDirectoryOpen(false);
    if (next === 'department') setDepartmentExpanded(true);
    setChecked([]); setFilter(''); setTypeFilter(''); setNotice(''); setError(''); changePage(1);
  }

  async function download(items:Entry[], reportError: (message: string) => void = setError) {
    setError(''); setBusyDownload(true);
    try {
      if (items.length === 1 && items[0].space !== 'smb' && items[0].size > inlineFileLimit) {
        const link = document.createElement('a');
        link.href = new URL('api' + contentPath(items[0]), window.location.href).href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.click();
      } else if (items.length === 1) await client.download(contentPath(items[0]),items[0].name);
      else downloadBlob(await client.blob('/file-center/download',postJSON({ids:items.map(row => row.id)})), '文件批量下载.zip');
      setRevision(value => value + 1);
    } catch (cause) { reportError(errorText(cause)); }
    finally { setBusyDownload(false); }
  }

  function openDetails(row:Entry, nextTab: DetailTab = 'details') {
    setPDF(undefined); setTab(nextTab); setSelected(row.id);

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
  }
  function favorite(row:Entry) {
    void client.json('/file-center/' + row.id + '/favorite',put({favorite:!row.favorite}))
      .then(() => refresh(row.favorite ? '已取消收藏。' : '已添加到收藏。')).catch(cause => setError(errorText(cause)));
  }
  function performAction(action: Action, items: Entry[], destination: string) {
    return client.json('/file-center/actions', postJSON({ action, ids: items.map(entry => entry.id), parent: destination }));
  }

  async function submitAction(action:Action,destination:string) {
    if (!operation) return;
    await performAction(action, operation.items, destination);
    setOperation(undefined); setChecked([]); closeDetail();
    refresh(action === 'trash' ? '已移入回收站。' : '已' + operationNames[action] + '。');
  }

  function changePage(page: number) {
    localTable.setPage(page);
    setServerPage(page);
    fileList.current?.scrollTo({ top: 0 });
  }

  function sortBy(key: SortKey) {
    setFocused('');
    if (local) {
      localTable.sort(key);
    } else {
      setServerSort(current => ({ key, order: current.key === key && current.order === 'ascending' ? 'descending' : 'ascending' }));
      setServerPage(1);
    }
    fileList.current?.scrollTo({ top: 0 });
  }

  function updateChecked(rows: Entry[], select: boolean) {
    setChecked(current => {
      const updated = new Map(current.map(row => [row.id, row]));
      rows.forEach(row => { if (select) updated.set(row.id, row); else updated.delete(row.id); });
      return [...updated.values()];
    });
  }

  function checkbox(row: Entry) {
    return <input type="checkbox" aria-label={'选择 ' + row.name} checked={checked.some(item => item.id === row.id)}
      onChange={event => updateChecked([row], event.target.checked)} />;
  }

  function actions(items: Entry[], close?: () => void) {
    const canManage = items.length > 0 && items.every(item => item.canManage && item.space !== 'smb');
    const canTransfer = canManage && items.every(item => item.space === items[0].space);
    function start(action: Action) {
      setOperation({ action, items });
      close?.();
    }
    return <>
      {view !== 'trash' && <>
        <button className="button" disabled={!canTransfer} onClick={() => start('move')}><FolderInput size={16} />移动</button>
        <button className="button" disabled={!canTransfer} onClick={() => start('copy')}><Copy size={16} />复制</button>
      </>}
      <button className="button" disabled={!canManage} onClick={() => start(view === 'trash' ? 'restore' : 'trash')}>
        {view === 'trash' ? <><RefreshCw size={16} />恢复</> : <><Trash2 size={16} />删除</>}
      </button>
    </>;
  }

  const canDownloadChosen = chosen.length > 0 && chosen.every(row => !row.deleted && row.kind === 'file' && row.canDownload) &&
    (chosen.length === 1 || chosen.every(row => row.space !== 'smb'));

  function clearFileDrag() {
    dragFile.current = undefined;
    setDropFolder(undefined);
  }

  function draggableFile(row: Entry) {
    return !movingFile && (view === 'department' || view === 'personal') && row.canMove;
  }

  function startFileDrag(event: DragEvent, row: Entry) {
    if (!draggableFile(row)) {
      event.preventDefault();
      return;
    }
    dragFile.current = { row, listing: requestKey };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(fileDragType, row.id);
  }

  function dropSource(event: DragEvent, folder: Entry) {
    const source = dragFile.current;
    if (!source || source.listing !== requestKey || !draggableFile(source.row) || !folder.canReceive ||
        source.row.space !== folder.space || source.row.parent === folder.id ||
        !event.dataTransfer.types.includes(fileDragType)) return undefined;
    return source.row;
  }

  function folderDropEvents(row: Entry) {
    if (!row.canReceive || (view !== 'department' && view !== 'personal')) return {};
    return {
      onDragOver(event: DragEvent) {
        if (!dropSource(event, row)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setDropFolder(row.id);
      },
      onDragLeave(event: DragEvent) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropFolder(current => current === row.id ? undefined : current);
      },
      onDrop(event: DragEvent) {
        const source = dropSource(event, row);
        if (!source || event.dataTransfer.getData(fileDragType) !== source.id) return;
        event.preventDefault();
        clearFileDrag();
        void moveDroppedFile(source, row);
      },
    };
  }

  async function moveDroppedFile(file: Entry, folder: Entry) {
    setNotice('');
    setError('');
    setMovingFile(true);
    try {
      await performAction('move', [file], folder.id);
      setChecked(current => current.filter(item => item.id !== file.id));
      setSelected(current => current === file.id ? undefined : current);
      setDetail(current => current?.file.id === file.id ? undefined : current);
      setPDF(current => current?.id === file.id ? undefined : current);
      refresh('已将「' + file.name + '」移动到「' + folder.name + '」。');
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setMovingFile(false);
    }
  }

  function entryClass(row: Entry) {
    if (dropFolder === row.id) return 'file-drop-target';
    return row.id === (selected ?? focused) ? 'selected-row' : undefined;
  }

  function entryLink(row: Entry) {
    return <button className="file-link" aria-pressed={row.id === selected}
      draggable={draggableFile(row)} onDragStart={event => startFileDrag(event, row)} onDragEnd={clearFileDrag} onClick={() => {
      if (row.kind === 'folder') openFolder(row);
      else if (row.space !== 'smb' && !row.deleted && isPDF(row.name)) openPDF(row);
      else if (fileConfig?.officePreview && row.space !== 'smb' && !row.deleted && officeTypes.test(row.name)) {
        openDetails(row); setOffice(row);
      } else openDetails(row);
    }}><FileIcon entry={row} /><span title={row.name}>{row.name}</span></button>;
  }

  function rowActions(row: Entry) {
    return <div className="file-row-actions">
      {row.kind === 'file' && !row.deleted && row.canDownload && <button className="icon-button" disabled={busyDownload}
        title="下载" aria-label={'下载 ' + row.name} onClick={() => void download([row])}><Download size={18} /></button>}
      {row.kind === 'file' && !row.deleted && row.canManage && row.space !== 'smb' && <button className="icon-button"
        title="共享权限" aria-label={'共享权限 ' + row.name} onClick={() => openDetails(row, 'permissions')}><Share2 size={18} /></button>}
      <FilePopover label={'更多操作 ' + row.name} trigger={<Ellipsis size={19} aria-hidden="true" />} alignEnd iconOnly>
        {close => <>
          <button className="button" onClick={() => { close(); openDetails(row); }}><Info size={16} />查看详情</button>
          {canPreviewText(row) && <button type="button" className="button" onClick={() => { close(); setTextPreview(row); }}>
            <Eye size={16} />在线预览
          </button>}
          {row.space !== 'smb' && !row.deleted && <button className="button" onClick={() => { close(); favorite(row); }}>
            <Star size={16} />{row.favorite ? '取消收藏' : '收藏'}
          </button>}
          {row.canManage && row.space !== 'smb' && actions([row], close)}
        </>}
      </FilePopover>
    </div>;
  }

  const folderTrail = crumbs.slice(1);
  const showListing = view !== 'smb' || smb?.configured;

  return <section className="file-center" aria-label="文件工作区">
    {storagePanel === 'quota' && <StorageQuota client={client} formatSize={fileSize} close={() => setStoragePanel(undefined)} />}
    {storagePanel === 'handover' && <FileHandover client={client} close={() => setStoragePanel(undefined)} changed={() => refresh('')} />}
    {!pdf && <header className="file-center-banner">
      <h1>文件中心</h1>
      <p><Folder size={13} aria-hidden="true" />企业文件统一管理与共享</p>
    </header>}
    <div className={'file-center-grid' + (selected && (wideDetails || pdf) ? ' with-details' : '') + (pdf ? ' pdf-workspace' : '')}>
      {pdf ? <PDFReader key={pdf.id + ':' + pdfVersion} id={pdf.id} client={client} name={pdf.name}
        description={fileSize(detail?.file.id === pdf.id ? detail.file.size : pdf.size) + ' · ' + displayTime(detail?.file.id === pdf.id ? detail.file.modifiedAt : pdf.modifiedAt)}
        permissions={pdfPermissions} version={pdfVersion} revision={pdfRevision} close={closeDetail} openTab={setTab}
        recorded={() => setAuditRevision(value => value + 1)} /> : <>
      <aside className="surface file-tree">
        <header className="section-header"><h2>文件导航</h2></header>
        <div className="file-storage-tools">
          <button type="button" className="button" onClick={() => setStoragePanel('quota')}>空间用量</button>
          <button type="button" className="button" onClick={() => setStoragePanel('handover')}>部门文件交接</button>
        </div>
        <button type="button" className="button file-directory-toggle" aria-expanded={directoryOpen} aria-controls="file-directory"
          onClick={() => setDirectoryOpen(value => !value)}><FolderOpen size={16} />选择目录<ChevronDown size={14} /></button>
        <nav id="file-directory" aria-label="文件目录" hidden={compact && !directoryOpen}>
          {views.map(({ id, text, Icon }) => <div className="file-nav-group" key={id}>
            <button className="file-nav-root" aria-current={view === id ? 'page' : undefined}
              aria-expanded={id === 'department' ? departmentExpanded : undefined}
              aria-controls={id === 'department' ? 'file-department-tree' : undefined}
              onClick={() => {
                if (id === 'department' && view === id) setDepartmentExpanded(expanded => !expanded);
                else navigate(id);
              }}><Icon size={19} aria-hidden="true" /><span>{text}</span>
              {id === 'department' && <ChevronDown className="file-tree-chevron" size={15} aria-hidden="true" />}
            </button>
            {id === 'department' && <div id="file-department-tree" hidden={!departmentExpanded}>
              <button className="tree-item" onClick={() => navigate('department')}>
                <FolderOpen size={18} aria-hidden="true" /><span>{department}</span>
              </button>
              {rootFolders.map(folder =>
                <button className="tree-item folder-child" key={folder.id} aria-current={view === 'department' && parent === folder.id ? 'page' : undefined}
                  onClick={() => navigate('department', [folder])}><FolderOpen size={17} aria-hidden="true" /><span>{folder.name}</span></button>)}
              {view === 'department' && folderTrail.map((crumb, index) =>
                <button className="tree-item folder-child" key={crumb.id} aria-current={crumb.id === parent ? 'page' : undefined}
                  onClick={() => navigate(view, crumbs.slice(0, index + 2))}><FolderOpen size={17} aria-hidden="true" /><span>{crumb.name}</span></button>)}
            </div>}
            {view === id && (id === 'personal' || id === 'smb') && crumbs.map((crumb, index) =>
              <button className="tree-item" key={crumb.id} aria-current={crumb.id === parent ? 'page' : undefined}
                onClick={() => navigate(view, crumbs.slice(0, index + 1))}><Folder size={17} aria-hidden="true" /><span>{crumb.name}</span></button>)}
          </div>)}
        </nav>
      </aside>
      <div className="surface file-main">
        <header className="section-header file-header"><nav className="file-breadcrumb" aria-label="当前文件路径">
          <button className="text-button" onClick={() => navigate(view)}>{base}</button>
          {crumbs.map((crumb, index) => <span className="inline-icon" key={crumb.id}><ChevronRight size={13} aria-hidden="true" />
            <button className="text-button" aria-current={index === crumbs.length - 1 ? 'page' : undefined}
              onClick={() => navigate(view, crumbs.slice(0, index + 1))}>{crumb.name}</button>
          </span>)}
        </nav></header>
        <div className="file-toolbar">
          <div className="file-toolbar-group file-primary-actions">
            {canCreate && <>
              <button className="button primary" onClick={() => setModal('upload')}><Upload size={18} aria-hidden="true" />上传文件</button>
              <button className="button" onClick={() => setModal('folder')}><FolderPlus size={18} aria-hidden="true" />新建文件夹</button>
            </>}
            <FilePopover label={chosen.length ? '批量操作，已选 ' + chosen.length + ' 项' : '批量操作'}
              trigger={<><Ellipsis size={16} aria-hidden="true" />批量操作{chosen.length > 0 && '（' + chosen.length + '）'}<ChevronDown size={13} aria-hidden="true" /></>}>
              {close => <>
                {chosen.length === 0 && <small className="file-popover-note">请先勾选文件或文件夹</small>}
                <button className="button" disabled={!canDownloadChosen || busyDownload} onClick={() => { close(); void download(chosen); }}>
                  <Download size={16} />下载所选
                </button>
                {actions(chosen, close)}
                {chosen.length > 0 && <button className="button" onClick={() => {
                  close();
                  const focus = fileList.current?.querySelector<HTMLInputElement>('input:checked');
                  setChecked([]);
                  focus?.focus({ preventScroll: true });
                }}><X size={16} />取消选择</button>}
              </>}
            </FilePopover>
          </div>
          <div className="file-toolbar-group file-toolbar-search">
            <SearchInput label="按文件名搜索" value={filter} onChange={value => { setFilter(value); setFocused(''); setChecked([]); changePage(1); }}
              placeholder="在当前目录搜索" />
            <button type="button" className="button" onClick={() => setSearchOpen(true)}><Search size={16} />跨目录搜索</button>
            <FilePopover label={typeFilter ? '筛选，当前类型 ' + typeLabels[typeFilter] : '筛选'}
              trigger={<><Filter size={18} aria-hidden="true" />筛选{typeFilter && <span className="file-filter-dot" aria-hidden="true" />}</>}>
              {close => <>
                <span className="file-popover-note">文件类型</span>
                {(['', ...Object.keys(typeLabels)] as (FileType | '')[]).map(type =>
                  <button key={type} className="button" aria-pressed={typeFilter === type}
                    onClick={() => { setTypeFilter(type); setFocused(''); setChecked([]); changePage(1); close(); }}>{type ? typeLabels[type] : '全部类型'}</button>)}
                <button className="button file-filter-refresh" onClick={() => { close(); refresh(''); }}><RefreshCw size={16} />刷新目录</button>
              </>}
            </FilePopover>
          </div>
          <div className="file-toolbar-group file-layout-toggle" role="group" aria-label="文件显示方式">
            <button type="button" className="icon-button" aria-label="列表视图" title="列表视图" aria-pressed={layout === 'list'}
              onClick={() => { setLayout('list'); fileList.current?.scrollTo({ top: 0 }); }}>
              <List size={17} aria-hidden="true" /><span>列表</span>
            </button>
            <button type="button" className="icon-button" aria-label="网格视图" title="网格视图" aria-pressed={layout === 'grid'}
              onClick={() => { setLayout('grid'); fileList.current?.scrollTo({ top: 0 }); }}>
              <LayoutGrid size={17} aria-hidden="true" /><span>网格</span>
            </button>
          </div>
        </div>
        {(movingFile || notice || error) && <div className="file-feedback">
          {movingFile && <Notice tone="info">正在移动文件…</Notice>}
          {notice && <Notice tone="success">{notice}</Notice>}{error && <Notice>{error}</Notice>}
        </div>}
        {view === 'smb' && smb?.limited && <div className="file-feedback"><Notice tone="info">目录最多显示 500 项。</Notice></div>}
        <div className="file-scroll-area" ref={fileList}>
          {showListing && layout === 'list' && <div className="file-table-wrap"><table aria-label={view === 'department' ? '部门文件' : '文件列表'}>
            <colgroup><col className="file-col-select" /><col /><col className="file-col-type" /><col className="file-col-size" />
              <col className="file-col-actor" /><col className="file-col-date" /><col className="file-col-actions" /></colgroup>
            <thead><tr>
              <th scope="col"><input type="checkbox" aria-label="全选当前页" disabled={table.rows.length === 0}
                checked={allOnPage} onChange={event => updateChecked(table.rows, event.target.checked)} /></th>
              <SortHeading order={table.order('name')} onClick={() => sortBy('name')}>名称</SortHeading>
              <SortHeading order={table.order('kind')} onClick={() => sortBy('kind')}>类型</SortHeading>
              <SortHeading order={table.order('size')} onClick={() => sortBy('size')}>大小</SortHeading>
              <th scope="col">修改人</th>
              <SortHeading order={table.order('modifiedAt')} onClick={() => sortBy('modifiedAt')}>修改时间</SortHeading>
              <th scope="col">操作</th>
            </tr></thead>
            <tbody>{table.rows.map(row => <tr key={row.id} className={entryClass(row)} {...folderDropEvents(row)}>
              <td>{checkbox(row)}</td><td>{entryLink(row)}</td><td>{entryType(row)}
                {view === 'received' && row.kind === 'file' && <span className="pill blue file-access-tag">{row.canDownload ? '可下载' : '禁止下载'}</span>}</td>
              <td>{row.kind === 'folder' ? '—' : fileSize(row.size)}</td>
              <td><span className="file-actor" title={row.modifiedBy}>{row.modifiedBy || '—'}</span></td>
              <td>{listTime.format(new Date(row.modifiedAt))}</td><td>{rowActions(row)}</td>
            </tr>)}</tbody>
          </table></div>}
          {showListing && layout === 'grid' && table.rows.length > 0 && <>
            <label className="file-card-select"><input type="checkbox" checked={allOnPage}
              onChange={event => updateChecked(table.rows, event.target.checked)} />全选当前页</label>
            <ul className="file-cards" aria-label="文件列表">
              {table.rows.map(row => <li key={row.id} className={entryClass(row)} {...folderDropEvents(row)}>
                <div className="file-card-tools">{checkbox(row)}{rowActions(row)}</div>
                {entryLink(row)}
                <div className="file-card-meta">
                  <span className="file-card-type">{entryType(row)}</span>
                  {row.kind === 'file' && <span>{fileSize(row.size)}</span>}
                  {view === 'received' && row.kind === 'file' && <span className="pill blue">{row.canDownload ? '可下载' : '禁止下载'}</span>}
                  {row.modifiedAt && <time dateTime={row.modifiedAt}>{listTime.format(new Date(row.modifiedAt))}</time>}
                </div>
              </li>)}
            </ul>
          </>}
          {view === 'smb' && smb?.configured === false && <Empty>当前部门尚未配置 SMB 映射</Empty>}
          {!entries && !error && <Empty loading>正在读取目录…</Empty>}
          {entries && total === 0 && showListing && <Empty>
            {needle || typeFilter ? '未找到匹配的文件或文件夹' : crumbs.length ? '此文件夹为空' : '此视图暂无文件'}
          </Empty>}
        </div>
        {entries && showListing && <PageControls page={table.page} onPage={changePage} canNext={table.canNext}
          settings={<select aria-label="每页显示条数" value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); changePage(1); }}>
            {[20, 50, 100].map(size => <option key={size} value={size}>{size} 条/页</option>)}
          </select>}>
          <span aria-live="polite">共 {total} 项</span>
        </PageControls>}
      </div></>}
      {selected && <FileDetails key={view + ':' + selected} client={client} id={selected} external={smbSelected} department={department}
        close={closeDetail} revision={revision} tab={tab} onTab={setTab} updateDetail={setDetail}
        auditRevision={auditRevision} openFolder={openFolder} previewText={setTextPreview}
        previewOffice={fileConfig?.officePreview ? setOffice : undefined} previewPDF={(row, version) => openPDF(row, version, true)}
        pdfVersion={pdfVersion} versionUploadLimit={fileConfig?.uploadLimit ?? inlineFileLimit}
        previewing={!!pdf} drawer={!wideDetails && !pdf} actions={!pdf && single && actions([single])} reload={refresh} refreshDocument={refreshDocument} download={row => void download([row])} />}
    </div>
    {searchOpen && <FileSearch client={client} contentSearch={fileConfig?.contentSearch ?? false}
      close={() => setSearchOpen(false)} open={match => { setSearchOpen(false); setPDF(undefined); setTab('details'); setSMBSelected(undefined); setSelected(match.id); }}
      locate={match => {
        if (!match.locationIds) return;
        setSearchOpen(false);
        navigate(match.space, match.locationIds.map((id, index) => ({ id, name:match.location[index] })));
        setFocused(match.id);
      }} />}
    {office && <Suspense fallback={null}><OfficePreview key={office.id} client={client} id={office.id} name={office.name} close={() => setOffice(undefined)} /></Suspense>}
    {textPreview && <Modal id="file-text-preview" title="在线预览" close={() => setTextPreview(undefined)}>
      <Suspense fallback={<Empty loading>正在加载预览…</Empty>}>
        <TextPreview client={client} name={textPreview.name} size={fileSize(textPreview.size)}
          path={textPreview.space === 'smb' ? '/file-center/smb/preview' + query({ path: textPreview.id }) : '/file-center/' + textPreview.id + '/preview'}
          download={reportError => download([textPreview], reportError)} recorded={recordPreview} />
      </Suspense>
    </Modal>}
    {modal === 'upload' && <FileUpload limit={view === 'smb' ? inlineFileLimit : fileConfig?.uploadLimit ?? inlineFileLimit}
      inlineLimit={inlineFileLimit} client={client} view={view === 'department' || view === 'smb' ? view : 'personal'} parent={parent}
      close={() => setModal(null)} uploaded={(count, closeDialog) => {
        if (closeDialog) setModal(null);
        setFilter(''); changePage(1); refresh(count + ' 个文件已上传。');
      }} />}
    {modal === 'folder' && <CreateFolder client={client} view={view} parent={parent} close={() => setModal(null)}
      done={() => { setModal(null); setFilter(''); changePage(1); refresh('已新建文件夹。'); }} />}
    {operation && <ActionDialog action={operation.action} client={client} entries={operation.items}
      close={() => setOperation(undefined)} submit={submitAction} />}
  </section>;
}

function FileDetails({ id, client, external, department, revision, close, reload, download, tab, onTab,
  updateDetail, auditRevision, previewPDF, previewOffice, previewText, openFolder, pdfVersion, versionUploadLimit, previewing, refreshDocument, drawer, actions }: {
  id:string; client:Client; external?:Entry; department:string; revision:number; close:()=>void; reload:(message:string)=>void;
  download:(row:Entry)=>void; tab:DetailTab; onTab:(tab:DetailTab)=>void; updateDetail:(detail:Details)=>void;
  openFolder:(row:Entry)=>void; previewOffice?:(row:Entry)=>void; previewText:(row:Entry)=>void;
  auditRevision:number; previewPDF:(row:Entry, version:number)=>void; pdfVersion:number; versionUploadLimit:number; previewing:boolean; refreshDocument:()=>void; drawer: boolean; actions?: ReactNode;
}) {
  const [detail,setDetail] = useState<Details>();
  const [smbActivity,setSMBActivity] = useState<Details['activity']>([]);
  const activeAudit = tab === 'activity';
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [directory,setDirectory] = useState<Member[]>([]);
  const [members,setMembers] = useState<string[]>([]);
  const [sharing,setSharing] = useState(false);
  const [sharingRevision,setSharingRevision] = useState('');
  const [sharingConflict,setSharingConflict] = useState(false);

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
  const entry = external ?? detail?.file;
  const versionable = !!entry && entry.space !== 'smb' && entry.kind === 'file' && !entry.deleted;
  const pdf = versionable && isPDF(entry.name);
  const canShare = !pdf && detail?.permissions?.inherit && !detail.permissions.source && entry?.space === 'personal' && entry.canManage && !entry.deleted && entry.kind === 'file';

  async function editSharing() {
    setError('');
    const baseRevision=detail?.permissions?.revision;
    if (!baseRevision) return;
    try {
      const result = await client.json<{self:string;people:(Member & {department:string})[]}>('/directory');
      const myDepartment=result.people.find(person => person.code === result.self)?.department;
      setDirectory(result.people.filter(person => person.department === myDepartment && person.code !== result.self));
      setMembers((detail?.members ?? []).map(person => person.code).filter(code => code !== result.self));
      setSharingRevision(baseRevision);
      setSharingConflict(false);
      setSharing(true);
    } catch (cause) {setError(errorText(cause));}
  }

  async function saveSharing() {
    if (busy || sharingConflict || !sharingRevision) return;
    setBusy(true);setError('');
    try {
      await client.json('/file-center/' + id + '/shares', {
        ...put({members}), headers: { 'Content-Type':'application/json', 'If-Match':sharingRevision },
      });
      setSharing(false);reload('协作权限已更新。');
    } catch (cause) {
      setSharingConflict(cause instanceof ApiError && (cause.status === 412 || cause.status === 428));
      setError(errorText(cause));
    }
    finally {setBusy(false);}
  }

  const location = entry?.space === 'department' ? [rootName('department'),department,...(detail?.location ?? [])]
    : entry?.space === 'smb' ? [rootName('smb'),...(entry.parent ? entry.parent.split('/') : [])]
    : [rootName(entry?.canManage ? 'personal' : 'received'),...(detail?.location ?? [])];

  const auditLabels:Record<string,string> = { file_upload:'上传',file_download:'下载',file_move:'移动',file_copy:'复制',
    file_view:'查看',file_print:'打印',file_permissions:'调整权限',file_version_upload:'上传新版本',file_version_restore:'恢复版本',
    smb_download:'下载',smb_view:'查看',smb_upload:'上传',smb_folder_create:'新建文件夹',file_copy_create:'创建副本',file_trash:'移入回收站',file_restore:'恢复',file_ownership_changed:'文件交接',file_share:'更新协作权限',file_folder_create:'新建文件夹' };

  const records = external ? smbActivity : detail?.activity ?? [];

  const content = <>
    {entry && <>
      <div className="pane-inset detail-title"><FileIcon entry={entry} /><strong>{entry.name}</strong></div>
      <div className="module-tabs"><Tabs items={versionable ? detailTabs : detailTabs.slice(0, 3)} value={tab} onChange={onTab} label="文件详情视图" /></div>
      <div className="detail-body">
        {tab === 'details' && <>
          <dl className="facts">
            <div><dt>位置</dt><dd>{location.join(' / ')}</dd></div><div><dt>大小</dt><dd>{entry.space === 'smb' && entry.kind === 'folder' ? '—' : fileSize(entry.size)}</dd></div>
            <div><dt>创建人</dt><dd>{entry.creator || '—'}</dd></div>
            {entry.space === 'department' && detail?.owner && <div><dt>负责人</dt><dd>{detail.owner}</dd></div>}
            <div><dt>修改人</dt><dd>{entry.modifiedBy || '—'}</dd></div>
            <div><dt>修改时间</dt><dd>{displayTime(entry.modifiedAt)}</dd></div>
            {detail?.indexState && <div><dt>正文索引</dt><dd>{indexStatus[detail.indexState]}</dd></div>}
          </dl>
          {entry.kind === 'folder' && !entry.deleted && <button className="button" onClick={() => openFolder(entry)}><FolderOpen size={16} />打开文件夹</button>}
          {entry.kind === 'file' && !entry.deleted && !previewing && <div className="detail-actions">
            <button className="button primary" disabled={!entry.canDownload} onClick={() => download(entry)}><Download size={16} />下载</button>
            {pdf && <button className="button" onClick={() => previewPDF(entry, 0)}><Eye size={16} />在线预览</button>}
            {previewOffice && entry.space !== 'smb' && officeTypes.test(entry.name) && <button className="button" onClick={() => previewOffice(entry)}><Eye size={16} />在线预览</button>}
            {canPreviewText(entry) && <button className="button" onClick={() => previewText(entry)}><Eye size={16} />在线预览</button>}
          </div>}
          {actions && <div className="detail-actions">{actions}</div>}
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
            {sharingConflict
              ? <button className="button" onClick={() => {setSharing(false); setError(''); refreshDocument();}}>读取最新权限</button>
              : <button className="button primary" onClick={() => void saveSharing()} disabled={busy}>保存权限</button>}</div></>}
        </>}
        {tab === 'versions' && versionable && <FileVersions client={client} id={id} name={entry.name} revision={revision}
          uploadLimit={pdf ? inlineFileLimit : versionUploadLimit} selected={pdfVersion} canDownload={entry.canDownload}
          canEdit={detail?.permissions?.level === 'edit'} openPDF={pdf ? version => previewPDF(entry, version) : undefined}
          reload={refreshDocument} />}
        {tab === 'activity' && <>
          <strong>最近操作记录</strong>
          {!external && <button className="text-button" onClick={() => reload('')}>刷新记录</button>}
          {records.length === 0 && <p className="muted">暂无操作记录</p>}
          <ul className="file-audit">{records.map((row,index) => <li key={row.createdAt + ':' + index}>
            <strong>{row.actor} · {auditLabels[row.action] ?? row.action}</strong><time dateTime={row.createdAt}>{displayTime(row.createdAt)}</time>
            {row.ownership && <small>{row.ownership}</small>}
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

function CreateFolder({ client, view, parent, close, done }: {
  client:Client; view:View; parent:string; close:()=>void; done:()=>void;
}) {
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    setBusy(true); setError('');
    try {
      if (view === 'smb') await client.json('/file-center/smb' + query({path:parent,name,kind:'folder'}),{method:'POST'});
      else await client.json('/file-center/folders',postJSON({name,view,parent}));
      done();
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }

  return <Modal title="新建文件夹" close={close} closeDisabled={busy}>
    <form className="modal-form" onSubmit={submit}>
      <label className="field">文件夹名称<input name="name" maxLength={180} required disabled={busy} /></label>
      {error && <Notice>{error}</Notice>}
      <div className="detail-actions">
        <button className="button" type="button" onClick={close} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy}>新建</button>
      </div>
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
