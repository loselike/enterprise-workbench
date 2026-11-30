import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowDownUp, ArrowUp, ChevronLeft, ChevronRight, CircleAlert, Inbox, LoaderCircle, Search, X } from 'lucide-react';

export const PAGE_SIZE = 12;
export const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

export function SearchInput({ label, value, onChange, placeholder, autoFocus }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; autoFocus?: boolean;
}) {
  return <div className="search-input">
    <Search size={16} aria-hidden="true" />
    <input type="search" aria-label={label} value={value} onChange={event => onChange(event.target.value)}
      placeholder={placeholder} autoFocus={autoFocus} />
  </div>;
}

export function Notice({ children, tone = 'error' }: { children: ReactNode; tone?: 'error' | 'success' | 'info' }) {
  return <div className={'notice ' + tone} role={tone === 'error' ? 'alert' : 'status'}>
    <CircleAlert size={16} aria-hidden="true" /><span>{children}</span>
  </div>;
}

export function Empty({ children, loading = false }: { children: ReactNode; loading?: boolean }) {
  const Icon = loading ? LoaderCircle : Inbox;
  return <div className="empty-state" role="status"><Icon size={23} aria-hidden="true" /><span>{children}</span></div>;
}

export function Tabs<T extends string>({ value, onChange, items, label }: {
  value: T; onChange: (value: T) => void; items: readonly { id: T; text: ReactNode }[]; label: string;
}) {
  return <nav className="tabs" aria-label={label}>
    {items.map(item => <button type="button" key={item.id} aria-current={value === item.id ? 'page' : undefined}
      onClick={() => onChange(item.id)}>{item.text}</button>)}
  </nav>;
}

export function PageControls({ page, onPage, canNext, children, settings }: {
  page: number; onPage: (page: number) => void; canNext: boolean; children?: ReactNode; settings?: ReactNode;
}) {
  return <div className="pagination">
    <div className="pagination-summary">{children}{settings}</div>
    <div className="pagination-nav">
      <button type="button" className="icon-button" aria-label="上一页" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={16} /></button>
      <span className="page-number" aria-current="page" aria-label={'第 ' + page + ' 页'}>{'第 ' + page + ' 页'}</span>
      <button type="button" className="icon-button" aria-label="下一页" disabled={!canNext} onClick={() => onPage(page + 1)}><ChevronRight size={16} /></button>
    </div>
  </div>;
}

export function SortHeading({ children, order, onClick, numeric }: {
  children: ReactNode; order?: 'ascending' | 'descending'; onClick: () => void; numeric?: boolean;
}) {
  const Icon = order === 'ascending' ? ArrowUp : order === 'descending' ? ArrowDown : ArrowDownUp;
  return <th scope="col" aria-sort={order} className={numeric ? 'number' : undefined}><button className="sort-heading" onClick={onClick}>
    {children}<Icon size={13} aria-hidden="true" />
  </button></th>;
}

export function useRows<T, K extends string>(rows: T[], initial: K, compare: (a: T, b: T, key: K) => number,
  initialOrder: 'ascending' | 'descending' = 'ascending', pageSize = PAGE_SIZE) {
  const [sort, setSort] = useState({ key: initial, order: initialOrder });
  const [pageIndex, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(pageIndex, pages);
  const sign = sort.order === 'ascending' ? 1 : -1;
  const sorted = [...rows].sort((a, b) => sign * compare(a, b, sort.key));
  return {
    rows: sorted.slice((page - 1) * pageSize, page * pageSize), page, setPage, canNext: page < pages,
    order: (key: K) => sort.key === key ? sort.order : undefined,
    sort: (key: K) => {
      setSort(value => ({ key, order: value.key === key && value.order === 'ascending' ? 'descending' : 'ascending' }));
      setPage(1);
    },
  };
}

export function useWideDetail() {
  return useMediaQuery('(min-width: 1400px)');
}

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);

  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, [query]);

  return matches;
}

export function Modal({ title, children, close, variant, initialFocus, id, titleIcon, closeLabel = '关闭', closeDisabled }: {
  title: string; children: ReactNode; close: () => void; variant?: 'side'; initialFocus?: string; id?: string;
  titleIcon?: ReactNode; closeLabel?: string; closeDisabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    if (initialFocus) dialog?.querySelector<HTMLElement>(initialFocus)?.focus({ preventScroll: true });
    return () => {
      dialog?.close();
      if (trigger?.isConnected && document.activeElement === document.body) trigger.focus({ preventScroll: true });
    };
  }, [initialFocus]);

  return <dialog ref={ref} id={id} className={variant === 'side' ? 'modal modal-side' : 'modal'} aria-label={title}
    onCancel={event => { event.preventDefault(); if (!closeDisabled) close(); }}
    onClick={event => { if (event.target === event.currentTarget && !closeDisabled) close(); }}>
    <div className="modal-content">
      <header className="detail-header">
        <h2>{titleIcon}{title}</h2>
        <button type="button" className="icon-button" aria-label={closeLabel} onClick={close} disabled={closeDisabled}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      {children}
    </div>
  </dialog>;
}
