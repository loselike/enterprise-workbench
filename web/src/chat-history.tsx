import { useEffect, useRef, useState } from 'react';
import { Archive, ChevronRight, Clapperboard, File, FileText, Image, MessageCircle, Presentation, Sheet, SlidersHorizontal } from 'lucide-react';
import { type Client, displayTime, errorText } from './api';
import { Empty, Notice, SearchInput } from './ui';

const fileTypes = {
  image: { label: '图片', icon: Image },
  pdf: { label: 'PDF', icon: FileText },
  document: { label: '文档', icon: FileText },
  sheet: { label: '表格', icon: Sheet },
  presentation: { label: '演示', icon: Presentation },
  media: { label: '音视频', icon: Clapperboard },
  archive: { label: '压缩包', icon: Archive },
  other: { label: '其他', icon: File },
} as const;

type FileKind = keyof typeof fileTypes;
type HistoryItem = {
  id: number; sender: string; createdAt: string; snippet: string;
  fileName: string; fileSize: number; fileKind: FileKind | '';
};
type HistoryPage = { rows: HistoryItem[]; nextBefore: number | null };
type Results = HistoryPage & { filter: string };

export const chatFileSize = (size: number) => size < 1024 ? size + ' B' : Math.ceil(size / 1024) + ' KB';

function ResultTitle({ title, keyword }: { title: string; keyword: string }) {
  const start = keyword ? title.toLowerCase().indexOf(keyword.toLowerCase()) : -1;
  if (start < 0) return <strong title={title}>{title}</strong>;
  const end = start + keyword.length;
  return <strong title={title}>{title.slice(0, start)}<mark>{title.slice(start, end)}</mark>{title.slice(end)}</strong>;
}

export function ChatHistory({ client, path, identity, view, focusSearch, activeId, jump, jumpError }: {
  client: Client; path: string; identity: string; view: 'records' | 'files';
  focusSearch: number; activeId?: string; jump: (id: number) => void; jumpError: string;
}) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [sender, setSender] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [results, setResults] = useState<Results | null>(null);
  const [failure, setFailure] = useState<{ filter: string; message: string }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [retry, setRetry] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const files = view === 'files';
  const keyword = query.trim();
  const params = new URLSearchParams({ view: files ? 'files' : 'messages', q: keyword });
  if (files && kind) params.set('type', kind);
  if (sender.trim()) params.set('sender', sender.trim());
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const filtered = Boolean(sender.trim() || from || to);
  const invalidDates = Boolean(from && to && from > to);
  const filter = path + '/history?' + params.toString();
  const visible = results?.filter === filter ? results : null;
  const error = invalidDates ? '开始日期不得晚于结束日期' : failure?.filter === filter ? failure.message : '';

  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    setLoadingMore(false);
    setFailure(undefined);
    if (invalidDates) return;
    const timer = window.setTimeout(async () => {
      try {
        const page = await client.json<HistoryPage>(filter, { signal: request.signal });
        if (!request.signal.aborted) setResults({ ...page, filter });
      } catch (cause) {
        if (!request.signal.aborted) setFailure({ filter, message: errorText(cause) });
      }
    }, keyword || sender ? 220 : 0);
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [client, filter, keyword, sender, invalidDates, retry]);

  async function loadMore() {
    const request = controller.current;
    if (!request || !visible?.nextBefore || loadingMore) return;
    setLoadingMore(true);
    setFailure(undefined);
    try {
      const page = await client.json<HistoryPage>(filter + '&before=' + visible.nextBefore, { signal: request.signal });
      if (!request.signal.aborted) setResults({ filter, rows: [...visible.rows, ...page.rows], nextBefore: page.nextBefore });
    } catch (cause) {
      if (!request.signal.aborted) setFailure({ filter, message: errorText(cause) });
    } finally {
      if (!request.signal.aborted) setLoadingMore(false);
    }
  }

  return <section className="chat-context chat-history-panel" aria-label={files ? '共享文件' : '聊天记录'}>
    <div className="chat-history-filters">
      <SearchInput key={focusSearch} autoFocus={focusSearch > 0} label={files ? '搜索共享文件' : '搜索聊天记录'} value={query}
        onChange={setQuery} placeholder={files ? '搜索文件名或发送人' : '搜索当前会话的完整历史'} />
      {files && <select aria-label="文件类型" value={kind} onChange={event => setKind(event.target.value)}>
        <option value="">全部类型</option>
        {Object.entries(fileTypes).map(([key, type]) => <option key={key} value={key}>{type.label}</option>)}
      </select>}
      <button type="button" className="button" aria-expanded={advanced} onClick={() => setAdvanced(value => !value)}>
        <SlidersHorizontal size={15} />{filtered ? '筛选已启用' : '按人或日期筛选'}
      </button>
      {advanced && <div className="chat-history-advanced">
        <label className="field">发送人<input value={sender} maxLength={120} onChange={event => setSender(event.target.value)} /></label>
        <label className="field">起始日期<input type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
        <label className="field">结束日期<input type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
        {filtered && <button className="text-button" type="button" onClick={() => { setSender(''); setFrom(''); setTo(''); }}>清除筛选</button>}
      </div>}
    </div>
    {jumpError && <Notice>{jumpError}</Notice>}
    {error && <Notice>{error} {!visible && !invalidDates && <button className="text-button" onClick={() => setRetry(value => value + 1)}>重试</button>}</Notice>}
    {!visible && !error && <Empty loading>{files ? '正在读取文件…' : '正在读取聊天记录…'}</Empty>}
    {visible?.rows.length === 0 && <Empty>{keyword || kind || filtered ? (files ? '没有匹配的文件' : '没有匹配的消息') : (files ? '暂无共享文件' : '暂无聊天记录')}</Empty>}
    {visible && <ul className="chat-records chat-history-results">{visible.rows.map(item => {
      const file = item.fileKind ? fileTypes[item.fileKind] : undefined;
      const Icon = file && (files || !item.snippet) ? file.icon : MessageCircle;
      const title = files ? item.fileName : item.snippet || item.fileName || '消息';
      const name = item.sender === identity ? '我' : item.sender;
      return <li key={item.id}>
        <button aria-label={'定位原消息：' + title} aria-current={activeId === String(item.id) ? 'true' : undefined}
          onClick={() => jump(item.id)}>
          <span className={'chat-entry-icon' + (file ? ' entry-file' : '')}><Icon size={16} /></span>
          <span className="chat-entry-copy">
            <ResultTitle title={title} keyword={keyword} />
            <small title={name}>{files ? chatFileSize(item.fileSize) + ' · ' + name : name}</small>
            <time className="muted" dateTime={item.createdAt}>{displayTime(item.createdAt)}</time>
          </span>
          <ChevronRight size={14} />
        </button>
      </li>;
    })}</ul>}
    {visible?.nextBefore && <button className="text-button history-load-more" disabled={loadingMore} onClick={() => void loadMore()}>
      {loadingMore ? '正在读取…' : error ? '重试加载' : '加载更多'}
    </button>}
  </section>;
}
