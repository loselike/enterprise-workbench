import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { type Client, errorText } from '../../api';
import { Empty, Notice, PageControls, SearchInput } from '../../ui';
import './text-preview.css';

type Preview = {
  format: 'text' | 'csv' | 'tsv'; text?: string; rows?: string[][]; columns?: number;
  truncated: boolean; malformed?: boolean; canDownload: boolean;
};
type Load = { result: Preview } | { error: string } | undefined;

export default function TextPreview({ client, path, name, size, download, recorded }: {
  client: Client; path: string; name: string; size: string; download: (reportError: (message: string) => void) => Promise<void>; recorded: () => void;
}) {
  const [load, setLoad] = useState<Load>();
  const [attempt, setAttempt] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');

  async function downloadOriginal() {
    setDownloadError('');
    setDownloading(true);
    try {
      await download(setDownloadError);
    } finally {
      setDownloading(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    void client.json<Preview>(path, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setLoad({ result });
      recorded();
    }).catch(cause => {
      if (!controller.signal.aborted) setLoad({ error: errorText(cause) });
    });
    return () => controller.abort();
  }, [client, path, attempt, recorded]);

  const preview = load && 'result' in load ? load.result : undefined;
  const table = preview && preview.format !== 'text';
  const Icon = table ? FileSpreadsheet : FileText;
  return <div className="file-content-preview">
    <header className="file-preview-heading">
      <span className="file-icon" aria-hidden="true"><Icon size={21} /></span>
      <div><h3 title={name}>{name}</h3><small>{size} · 只读预览</small></div>
      {preview?.canDownload && <button type="button" className="button" disabled={downloading} onClick={() => void downloadOriginal()}>
        <Download size={15} />{downloading ? '正在下载…' : '下载原件'}
      </button>}
    </header>
    {downloadError && <Notice>{downloadError}</Notice>}
    {!load && <Empty loading>正在读取文件预览…</Empty>}
    {load && 'error' in load && <div className="pane-inset">
      <Notice>{load.error}</Notice>
      <button type="button" className="text-button" onClick={() => { setLoad(undefined); setAttempt(value => value + 1); }}>重试</button>
    </div>}
    {preview?.truncated && <p className="file-preview-note">仅显示部分内容。{table && '搜索仅匹配已载入的行和列。'}</p>}
    {preview?.malformed && <p className="file-preview-note">部分字段的引号格式无法识别，已切换到原文视图。</p>}
    {preview && (table
      ? preview.rows?.length && preview.columns
        ? <PreviewTable rows={preview.rows} columns={preview.columns} />
        : <Empty>{preview.truncated ? '预览范围内没有完整记录' : '表格为空'}</Empty>
      : preview.text ? <pre className="file-plain-preview" tabIndex={0} aria-label="文件原文">{preview.text}</pre>
        : <Empty>文件为空</Empty>)}
  </div>;
}

const pageSize = 50;
function PreviewTable({ rows, columns }: { rows: string[][]; columns: number }) {
  const [withHeader, setWithHeader] = useState(true);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const needle = useDeferredValue(query.trim().toLowerCase());
  const scrollArea = useRef<HTMLDivElement>(null);
  const heading = withHeader ? rows[0] : [];
  const matches = useMemo(() => rows.flatMap((row, i) => {
    if (withHeader && i === 0) return [];
    return !needle || row.some(value => value.toLowerCase().includes(needle)) ? [{ row, position: i + (withHeader ? 0 : 1) }] : [];
  }), [rows, needle, withHeader]);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(matches.length / pageSize)));
  const start = (currentPage - 1) * pageSize;
  useEffect(() => { if (scrollArea.current) scrollArea.current.scrollTop = 0; }, [currentPage, needle, withHeader]);

  return <>
    <div className="file-preview-tools">
      <SearchInput label="搜索表格内容" placeholder="搜索表格内容" value={query} onChange={value => { setQuery(value); setPage(1); }} />
      <label className="inline-field"><input type="checkbox" checked={withHeader}
        onChange={event => { setWithHeader(event.target.checked); setPage(1); }} />首行为表头</label>
    </div>
    <div ref={scrollArea} className="file-preview-table-scroll" tabIndex={0} aria-label="表格滚动区域">
      <table className="file-preview-table" aria-label="表格预览">
        <thead><tr><th scope="col">行号</th>{Array.from({ length: columns }, (_, index) =>
          <th scope="col" key={index}><span title={heading[index]}>{heading[index] || '列 ' + (index + 1)}</span></th>
        )}</tr></thead>
        <tbody>
          {matches.slice(start, start + pageSize).map(({ row, position }) => <tr key={position}>
            <th scope="row">{position}</th>
            {Array.from({ length: columns }, (_, index) => <td key={index}><span>{row[index]}</span></td>)}
          </tr>)}
        </tbody>
      </table>
      {!matches.length && <Empty>{needle ? '没有匹配的记录' : '暂无数据行'}</Empty>}
    </div>
    <PageControls page={currentPage} onPage={setPage} canNext={start + pageSize < matches.length}>
      <span aria-live="polite">{matches.length ? (needle ? '匹配 ' : '已载入 ') + matches.length + ' 行 · ' + columns + ' 列' : '0 行 · ' + columns + ' 列'}</span>
    </PageControls>
  </>;
}
