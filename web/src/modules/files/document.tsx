import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Download, FileText, History, Minus, Plus, Printer, Share2 } from 'lucide-react';
import { ApiError, type Client, displayTime, errorText } from '../../api';
import { Empty, Notice } from '../../ui';
import './document.css';

type Level = 'read' | 'edit' | 'deny';
type Grant = { type: 'person' | 'department'; subject: string; level: Level };
export type Permissions = {
  inherit: boolean; download: boolean; print: boolean; watermark: boolean; grants: Grant[];
  level: Level; source?: string; canManage?: boolean; revision?: string;
};
type Person = { code: string; name: string; department: string };
type Version = { number: number; author: string; createdAt: string; size: number; current: boolean };
const accessLabels = { edit: '可编辑', read: '只读', deny: '禁止访问' };
const endpoint = (id: string) => '/file-center/' + id;
const versionQuery = (version: number) => version ? '?version=' + version : '';
export const isPDF = (name: string) => /\.pdf$/i.test(name);

function PageImage({ client, path, label, thumbnail }: { client: Client; path: string; label: string; thumbnail?: boolean }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let url = '';
    const controller = new AbortController();
    client.blob(path, { signal: controller.signal }).then(blob => {
      if (!controller.signal.aborted) {
        url = URL.createObjectURL(blob);
        setSrc(url);
      }
    }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, path]);
  if (src) return <img src={src} alt={label} draggable={false} />;
  if (thumbnail) return <span className="pdf-thumb-placeholder"><FileText size={19} /></span>;
  return error ? <Notice>{error}</Notice> : <Empty loading>正在渲染页面…</Empty>;
}

export function PDFReader({ id, name, description, permissions, client, version, revision, close, openTab, recorded }: {
  id: string; name: string; description: string; permissions?: Permissions; client: Client; version: number;
  revision: number; close: () => void; openTab: (tab: 'permissions' | 'versions') => void; recorded: () => void;
}) {
  const [status, setStatus] = useState<{ pages: number; version: number; key: string }>();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const base = endpoint(id);
  const key = id + ':' + version + ':' + revision;
  const info = status?.key === key ? status : undefined;
  const currentPage = Math.min(page, info?.pages ?? 1);
  const thumbStart = Math.floor((currentPage - 1) / 6) * 6 + 1;
  const thumbnails = Array.from({ length: Math.min(6, Math.max(0, (info?.pages ?? 0) - thumbStart + 1)) }, (_, i) => thumbStart + i);

  useEffect(() => {
    const controller = new AbortController();
    client.json<{ pages: number; version: number }>(base + '/pdf' + versionQuery(version), { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) { setStatus({ ...value, key }); setError(''); }
    }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, base, version, key]);

  async function output(operation: 'download' | 'print') {
    const tab = operation === 'print' ? window.open('about:blank', '_blank') : null;
    if (operation === 'print' && !tab) {
      setError('请允许浏览器打开打印窗口。');
      return;
    }
    if (tab) tab.opener = null;
    setBusy(true);
    setError('');
    try {
      const selected = info?.version ?? version;
      if (operation === 'download') await client.download(base + '/content' + versionQuery(selected), name);
      else if (tab) {
        const blob = await client.blob(base + '/print' + versionQuery(selected));
        const url = URL.createObjectURL(blob);
        tab.location.replace(url);
        window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
      }
      recorded();
    } catch (cause) { tab?.close(); setError(errorText(cause)); }
    finally { setBusy(false); }
  }

  const pagePath = (number: number, thumbnail = false) => base + '/pdf/page?' + new URLSearchParams({
    page: String(number), version: String(info?.version), ...(thumbnail ? { thumbnail: '1' } : {}),
  });

  return <section className="pdf-reader surface" aria-label="PDF 在线预览">
    <header className="pdf-title">
      <button className="icon-button" aria-label="返回文件列表" onClick={close}><ArrowLeft size={19} /></button>
      <span className="pdf-file-icon"><FileText size={22} /></span>
      <div className="pdf-filename"><h2 title={name}>{name}</h2><small>{description}{info ? ' · 版本 ' + info.version : ''}</small></div>
      <div className="pdf-actions">
        <button className="button" disabled={busy || !permissions?.download || !info} onClick={() => void output('download')}><Download size={15} />下载</button>
        <button className="button" disabled={busy || !permissions?.print || !info} onClick={() => void output('print')}><Printer size={15} />打印</button>
        <button className="button" onClick={() => openTab('permissions')}><Share2 size={15} />分享</button>
        <button className="button" onClick={() => openTab('versions')}><History size={15} />版本管理</button>
      </div>
    </header>
    {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
    <div className="pdf-controls" aria-label="预览工具栏">
      <span>页面</span>
      <button className="icon-button" disabled={currentPage <= 1} aria-label="上一页" onClick={() => setPage(currentPage - 1)}><ChevronLeft size={18} /></button>
      <span className="pdf-page-counter" aria-live="polite">{currentPage} / {info?.pages ?? '—'}</span>
      <button className="icon-button" disabled={!info || currentPage >= info.pages} aria-label="下一页" onClick={() => setPage(currentPage + 1)}><ChevronRight size={18} /></button>
      <span className="pdf-control-space" />
      <button className="icon-button" disabled={zoom <= 60} aria-label="缩小" onClick={() => setZoom(Math.max(60, zoom - 20))}><Minus size={17} /></button>
      <button className="pdf-zoom" title="重置缩放" aria-label={'重置缩放，当前 ' + zoom + '%'} onClick={() => setZoom(100)}>{zoom}%</button>
      <button className="icon-button" disabled={zoom >= 200} aria-label="放大" onClick={() => setZoom(Math.min(200, zoom + 20))}><Plus size={17} /></button>
    </div>
    <div className="pdf-canvas">
      <nav className="pdf-thumbs" aria-label="页面缩略图">
        {thumbnails.map(number => <button key={number} aria-current={currentPage === number ? 'page' : undefined}
          aria-label={'第 ' + number + ' 页缩略图'} onClick={() => setPage(number)}>
          <PageImage key={key} client={client} path={pagePath(number, true)} label="" thumbnail />
          <span>{number}</span>
        </button>)}
      </nav>
      <div className="pdf-paper-scroll" key={currentPage}>
        {info ? <div className="pdf-paper" data-zoom={zoom}><PageImage key={key + ':' + currentPage} client={client}
          path={pagePath(currentPage)} label={'PDF 第 ' + currentPage + ' 页'} /></div>
          : !error && <Empty loading>正在读取 PDF…</Empty>}
      </div>
    </div>
  </section>;
}

export function FilePermissions({ client, id, value, canManage, pdf, reload }: {
  client: Client; id: string; value: Permissions; canManage: boolean; pdf: boolean; reload: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const [directory, setDirectory] = useState<{ people: Person[]; department: string }>();
  const [subject, setSubject] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    client.json<{ self: string; people: Person[] }>('/directory', { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      const department = data.people.find(person => person.code === data.self)?.department ?? '';
      setDirectory({ department, people: data.people.filter(person => person.code !== data.self && person.department === department) });
    }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, canManage]);

  const subjects = directory ? [
    { type: 'department' as const, subject: directory.department, label: '当前部门全体成员' },
    ...directory.people.map(person => ({ type: 'person' as const, subject: person.code, label: person.name + ' · ' + person.code })),
  ] : [];
  const subjectKey = (item: Pick<Grant, 'type' | 'subject'>) => item.type + ':' + item.subject;
  function change(input: Partial<Permissions>) { setDraft(current => ({ ...current, ...input })); setSaved(false); }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (conflict || busy || !value.revision) return;
    setBusy(true); setError('');
    try {
      const { inherit, download, print, watermark, grants } = draft;
      await client.json(endpoint(id) + '/permissions', { method: 'PUT', headers: {
        'Content-Type': 'application/json', 'If-Match': value.revision },
        body: JSON.stringify({ inherit, download, print, watermark, grants }) });
      setSaved(true);
      reload();
    } catch (cause) {
      setConflict(cause instanceof ApiError && (cause.status === 412 || cause.status === 428));
      setError(errorText(cause));
    }
    finally { setBusy(false); }
  }

  return <form className="document-permissions" onSubmit={event => void save(event)}>
    <div className="pdf-setting"><label><input type="checkbox" checked={draft.inherit} disabled={!canManage || busy}
      onChange={event => change({ inherit: event.target.checked })} />继承上级目录权限</label>
      <small>{value.source ? '继承自 ' + value.source : draft.inherit ? '使用目录或空间默认权限' : '使用本项的授权设置'}</small>
    </div>
    <p className="muted">当前账号权限 · {accessLabels[value.level]}</p>
    {canManage && <fieldset className="document-setting-group" disabled={draft.inherit || busy}>
      <legend>人员与部门授权</legend>
      {draft.grants.map(grant => <div className="document-grant" key={subjectKey(grant)}>
        <span>{subjects.find(item => subjectKey(item) === subjectKey(grant))?.label ?? grant.subject}</span>
        <select aria-label={grant.subject + ' 权限'} value={grant.level} onChange={event => change({
          grants: draft.grants.map(row => subjectKey(row) === subjectKey(grant) ? { ...row, level: event.target.value as Level } : row),
        })}>{Object.entries(accessLabels).map(([level, label]) => <option key={level} value={level}>{label}</option>)}</select>
        <button type="button" className="text-button" aria-label={'移除 ' + grant.subject} onClick={() =>
          change({ grants: draft.grants.filter(row => subjectKey(row) !== subjectKey(grant)) })}>移除</button>
      </div>)}
      <div className="document-grant-picker">
        <select aria-label="选择授权对象" value={subject} onChange={event => setSubject(event.target.value)}>
          <option value="">选择人员或部门</option>
          {subjects.filter(item => !draft.grants.some(row => subjectKey(row) === subjectKey(item))).map(item =>
            <option key={subjectKey(item)} value={subjectKey(item)}>{item.label}</option>)}
        </select>
        <button type="button" className="button" disabled={!subject} onClick={() => {
          const item = subjects.find(row => subjectKey(row) === subject);
          if (item) change({ grants: [...draft.grants, { type: item.type, subject: item.subject, level: 'read' }] });
          setSubject('');
        }}>添加</button>
      </div>
    </fieldset>}
    <fieldset className="document-setting-group" disabled={!canManage || draft.inherit || busy}>
      <legend>访问控制</legend>
      <label><input type="checkbox" checked={draft.download} onChange={event => change({ download: event.target.checked })} />允许下载</label>
      <label><input type="checkbox" checked={draft.print} onChange={event => change({ print: event.target.checked })} />允许打印 PDF</label>
      <label><input type="checkbox" checked={draft.watermark} disabled={!pdf} onChange={event => change({ watermark: event.target.checked })} />PDF 预览与下载加水印</label>
    </fieldset>
    <div className="pdf-external"><span>对外分享</span><strong>禁止</strong></div>
    {error && <Notice>{error}</Notice>}
    {saved && <Notice tone="success">权限已保存</Notice>}
    {canManage && (conflict
      ? <button type="button" className="button" onClick={reload}>读取最新权限</button>
      : <button className="button primary" disabled={busy || !value.revision}>保存访问设置</button>)}
  </form>;
}

export function FileVersions({ client, id, name, selected, revision, canEdit, canDownload, uploadLimit, openPDF, reload }: {
  client: Client; id: string; name: string; selected: number; revision: number; canEdit: boolean; canDownload: boolean;
  uploadLimit: number; openPDF?: (version: number) => void; reload: () => void;
}) {
  const [rows, setRows] = useState<Version[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [more, setMore] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [restore, setRestore] = useState<number>();
  const active = useRef<AbortController | null>(null);
  const base = endpoint(id) + '/versions';
  const current = rows.find(row => row.current)?.number;
  const extension = name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.')) : '';
  const blocked = loading || busy || conflict || current === undefined;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    client.json<Version[]>(base, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) {
        setRows(value);
        setMore(value.length === 50);
        setLoading(false);
      }
    }).catch(cause => {
      if (!controller.signal.aborted) { setError(errorText(cause)); setLoading(false); }
    });
    return () => controller.abort();
  }, [client, base, revision]);
  useEffect(() => () => active.current?.abort(), []);

  async function loadEarlier() {
    const last = rows.at(-1)?.number;
    if (!last || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    try {
      const previous = await client.json<Version[]>(base + '?before=' + last, { signal:controller.signal });
      if (controller.signal.aborted) return;
      setRows(current => [...current, ...previous]);
      setMore(previous.length === 50);
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(cause));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function save(path: string, body?: File) {
    if (blocked || active.current) return;
    if (body && (!body.size || body.size > uploadLimit)) {
      setError('请选择非空文件，单个版本最多 ' + (uploadLimit / (1024 * 1024)) + ' MB。');
      return;
    }
    if (body && extension && !body.name.toLowerCase().endsWith(extension.toLowerCase())) {
      setError('请选择 ' + extension + ' 文件作为新版本。');
      return;
    }

    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setNotice('');
    const headers = { 'If-Match': '"v' + current + '"' };
    try {
      if (body) {
        setProgress(0);
        await client.upload(path, body, controller.signal, setProgress, headers);
      } else {
        await client.json(path, { method:'POST', headers, signal:controller.signal });
      }
      if (controller.signal.aborted) return;
      setLoading(true);
      setRestore(undefined);
      setNotice(body ? '新版本已上传。' : '已将历史内容恢复为新版本。');
      openPDF?.(0);
      reload();
    } catch (cause) {
      if (!controller.signal.aborted) {
        setConflict(cause instanceof ApiError && cause.status === 412);
        setError(errorText(cause));
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) { setBusy(false); setProgress(undefined); }
    }
  }

  async function download(number: number) {
    if (busy) return;
    setError('');
    try {
      const stem = extension ? name.slice(0,-extension.length) : name;
      await client.download(endpoint(id) + '/content' + versionQuery(number), stem + '-v' + number + extension);
    } catch (cause) { setError(errorText(cause)); }
  }

  return <div className="document-versions">
    {canEdit && <label className="button document-version-upload">
      上传新版本<input type="file" accept={extension || undefined} aria-label="上传新版本" disabled={blocked} onChange={event => {
        const file = event.currentTarget.files?.[0];
        if (file) void save(base, file);
        event.currentTarget.value = '';
      }} />
    </label>}
    {progress !== undefined && <progress value={progress} max={100} aria-label="新版本上传进度" />}
    {error && <Notice>{error}</Notice>}
    {conflict && <button className="button" onClick={() => {
      setError(''); setRestore(undefined); setLoading(true); setConflict(false); reload();
    }}>读取最新版本</button>}
    {notice && <Notice tone="success">{notice}</Notice>}
    {!rows.length && loading && <p className="muted">正在读取版本…</p>}
    <ul className="file-audit">{rows.map(row => <li key={row.number}>
      <strong>版本 {row.number}{row.current ? ' · 当前' : ''}</strong>
      <time dateTime={row.createdAt}>{displayTime(row.createdAt)} · {row.author}</time>
      <div className="document-version-actions">
        {openPDF && <button className="text-button" aria-pressed={selected === row.number || (!selected && row.current)}
          onClick={() => openPDF(row.current ? 0 : row.number)}>预览</button>}
        {canDownload && <button className="text-button" disabled={busy} onClick={() => void download(row.number)}>下载</button>}
        {canEdit && !row.current && restore !== row.number && <button className="text-button" disabled={blocked}
          onClick={() => setRestore(row.number)}>恢复</button>}
        {restore === row.number && <><button className="text-button" disabled={blocked}
          onClick={() => void save(base + '/' + row.number + '/restore')}>确认恢复为新版本</button>
        <button className="text-button" disabled={busy} onClick={() => setRestore(undefined)}>取消</button></>}
      </div>
    </li>)}</ul>
    {more && <button className="button" disabled={busy || loading} onClick={() => void loadEarlier()}>加载更早的版本</button>}
  </div>;
}
