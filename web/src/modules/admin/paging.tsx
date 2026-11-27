import { PageControls } from '../../ui';

export default function AdminPaging({ page, size, count, canNext, setPage, setSize }: {
  page: number; size: number; count: number; canNext: boolean; setPage: (page: number) => void; setSize: (size: number) => void;
}) {
  return <PageControls page={page} onPage={setPage} canNext={canNext} settings={
    <select aria-label="每页条数" value={size} onChange={event => setSize(Number(event.target.value))}>
      {[10, 20, 50].map(option => <option key={option} value={option}>{option} 条/页</option>)}
    </select>
  }>{page === 1 && !canNext ? '共' : '本页'} {count} 条</PageControls>;
}
