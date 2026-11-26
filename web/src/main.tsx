import { createRoot } from 'react-dom/client';
import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { Bell, BriefcaseBusiness, ChartNoAxesColumnIncreasing, ChevronDown, ChevronRight, FolderOpen, House, Layers3,
  LogOut, MessageSquare, Search, Settings } from 'lucide-react';
import { ApiError, createClient, defaultPerformanceMonth, errorText, type Client } from './api';
import { WorkspaceSearch, WorkspaceUpdates } from './workspace-tools';
import { Empty, Notice } from './ui';
import './styles.css';

const Home = lazy(() => import('./home'));
const Messaging = lazy(() => import('./communication-workspace'));
const Files = lazy(() => import('./files'));
const Casework = lazy(() => import('./casework'));
const Performance = lazy(() => import('./performance'));
const Administration = lazy(() => import('./modules/admin/admin'));

type Identity = { department: string; name: string; systemAdmin: boolean; auditReader: boolean };
type Session = { client: Client; identity: Identity };

function sessionClient(onUnauthorized: (client: Client) => void) {
  const client = createClient(undefined, () => onUnauthorized(client));
  return client;
}
export const navigation = [
  { key: 'messages', title: '即时通讯', icon: MessageSquare },
  { key: 'files', title: '文件共享', icon: FolderOpen },
  { key: 'cases', title: '案件管理', icon: BriefcaseBusiness },
  { key: 'performance', title: '业绩管理', icon: ChartNoAxesColumnIncreasing },
] as const;
export type Module = typeof navigation[number]['key'];
export type WorkbenchView = 'files-upload' | 'cases-import' | 'cases-unassigned' | 'cases-batches' | 'performance-commission' | 'performance-history';
export type Destination = { module: Module | 'home'; item?: string; view?: WorkbenchView; month?: string };
type AppDestination = Omit<Destination, 'module'> & { module: Destination['module'] | 'admin' };

export function departmentName(department: string) {
  if (department === 'team-a') return 'A 部门';
  if (department === 'team-b') return 'B 部门';
  return department;
}

function App() {
  const [session, setSession] = useState<Session | null>();
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const [destination, setDestination] = useState<AppDestination & { revision?: number }>({ module: 'home' });
  const [homeMonth, setHomeMonth] = useState(defaultPerformanceMonth);
  const [dialog, setDialog] = useState<'search' | 'updates' | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const client = sessionClient(rejected => setSession(current => current?.client === rejected ? null : current));
    void client.json<Identity>('/me', { signal: controller.signal }).then(identity => {
      if (!controller.signal.aborted) setSession({ client, identity });
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && cause.status === 401) setSession(null);
      else setRestoreFailed(true);
    });
    return () => controller.abort();
  }, [restoreAttempt]);

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    const update = () => {
      if (!document.hidden) void session.client.json('/directory/presence', { method: 'POST', signal: controller.signal }).catch(() => {});
    };
    update();
    const timer = window.setInterval(update, 30000);
    document.addEventListener('visibilitychange', update);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [session]);

  if (session === undefined) return <main>
    {restoreFailed ? <Empty>
      <p>暂时无法确认登录状态。</p>
      <button className="button primary" onClick={() => {
        setRestoreFailed(false);
        setRestoreAttempt(attempt => attempt + 1);
      }}>重试</button>
    </Empty> : <Empty loading>正在确认登录状态…</Empty>}
  </main>;
  if (!session) return <Login onLogin={next => {
    setDestination({ module: 'home' }); setHomeMonth(defaultPerformanceMonth); setDialog(null); setSignOutError(''); setSession(next);
  }} onUnauthorized={rejected => setSession(current => current?.client === rejected ? null : current)} />;

  const { identity, client } = session;
  async function signOut() {
    setSigningOut(true);
    setSignOutError('');
    try {
      await client.json('/logout', { method: 'POST' });
      setSession(current => current?.client === client ? null : current);
    } catch (cause) {
      setSignOutError(errorText(cause));
    } finally {
      setSigningOut(false);
    }
  }
  const module = destination.module;
  const title = module === 'home' ? '首页工作台' : module === 'files' ? '文件中心' : module === 'admin' ? '系统管理' : navigation.find(item => item.key === module)?.title;
  const department = departmentName(identity.department);
  const navigate = (next: AppDestination) => {
    setDestination(previous => ({ ...next, revision: (previous.revision ?? 0) + 1 }));
    setDialog(null);
  };

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="brand"><span className="brand-icon"><Layers3 size={21} aria-hidden="true" /></span>
          <div><strong>企业协同工作台</strong><small>Enterprise Workplace</small></div>
        </div>
        <button className="home-navigation" aria-current={module === 'home' ? 'page' : undefined}
          onClick={() => { if (module !== 'home') navigate({ module: 'home' }); }}>
          <House size={18} aria-hidden="true" />首页工作台
        </button>
        <nav aria-label="业务模块" className="main-navigation">
          {navigation.map(({ key, title, icon: Icon }) => <button key={key}
            aria-current={module === key ? 'page' : undefined}
            onClick={() => { if (key !== module) navigate({ module: key }); }}>
            <Icon size={18} aria-hidden="true" /><span>{title}</span>
          </button>)}
        </nav>
        {(identity.systemAdmin || identity.auditReader) && <nav aria-label="管理工具" className="main-navigation admin-navigation">
          <button aria-current={module === 'admin' ? 'page' : undefined}
            onClick={() => { if (module !== 'admin') navigate({ module: 'admin' }); }}>
            <Settings size={18} aria-hidden="true" /><span>系统管理</span>
          </button>
        </nav>}
        <div className="sidebar-footer"><span className="environment-dot" />试运行 · 合成数据</div>
      </aside>
      <header className="topbar">
        <div className="breadcrumbs"><span>工作台</span><ChevronRight size={13} aria-hidden="true" /><strong>{title}</strong></div>
        <button className="global-search" onClick={() => setDialog('search')}>
          <Search size={16} aria-hidden="true" /><span>搜索案件、文件、消息</span>
        </button>
        <div className="top-actions">
          <button className="icon-button" aria-label="部门消息通知" title="部门消息通知" onClick={() => setDialog('updates')}>
            <Bell size={19} />
          </button>
          <details className="profile">
            <summary aria-label="个人菜单">
              <span className="avatar profile-avatar">{identity.name.slice(-2)}</span>
              <span className="profile-name"><strong>{identity.name}</strong><small>{department}</small></span>
              <ChevronDown size={14} aria-hidden="true" />
            </summary>
            <div className="profile-menu"><strong>{identity.name}</strong><small>{department}</small>
              {signOutError && <Notice>{signOutError}</Notice>}
              <button className="button" disabled={signingOut} onClick={() => void signOut()}>
                <LogOut size={15} />{signingOut ? '正在退出…' : '退出登录'}
              </button>
            </div>
          </details>
        </div>
      </header>
      <main className="main">
        <div className={module === 'home' || module === 'messages' ? 'page-heading sr-only' : 'page-heading'}><h1>{title}</h1></div>
        <Suspense fallback={<Empty loading>正在加载模块…</Empty>} key={destination.revision}>
          {module === 'home' && <Home client={client} name={identity.name} department={department} month={homeMonth} onMonth={setHomeMonth} navigate={navigate} />}
          {module === 'messages' && <Messaging client={client} identity={identity.name} department={department} target={destination.item} auditReader={identity.auditReader} />}
          {module === 'files' && <Files client={client} department={department} target={destination.item} startUpload={destination.view === 'files-upload'} />}
          {module === 'cases' && <Casework client={client} department={identity.department} target={destination.item} initialView={destination.view} />}
          {module === 'performance' && <Performance client={client} department={department} initialView={destination.view} initialMonth={destination.month} />}
          {module === 'admin' && <Administration client={client} department={department} systemAdmin={identity.systemAdmin} auditReader={identity.auditReader} />}
        </Suspense>
      </main>
      {dialog === 'search' && <WorkspaceSearch client={client} close={() => setDialog(null)} navigate={navigate} />}
      {dialog === 'updates' && <WorkspaceUpdates client={client} close={() => setDialog(null)} navigate={navigate} />}
    </div>
  );
}

function Login({ onLogin, onUnauthorized }: {
  onLogin: (session: Session) => void; onUnauthorized: (client: Client) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = String(new FormData(event.currentTarget).get('token') ?? '').trim();
    if (!token) return;
    setError('');
    setBusy(true);
    try {
      await createClient(token).json('/login', { method: 'POST' });
      const client = sessionClient(onUnauthorized);
      const identity = await client.json<Identity>('/me').catch(cause => {
        if (cause instanceof ApiError && cause.status === 401) {
          throw new Error('浏览器无法保存登录状态，请通过 HTTPS 入口访问并允许 Cookie。');
        }
        throw cause;
      });
      onLogin({ client, identity });
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }

  return <main className="login">
    <section className="login-brand" aria-label="企业综合协同工作台">
      <div className="login-art" aria-hidden="true"><span /><span /><span /></div>
      <div className="login-brand-content">
        <div className="brand-icon"><Layers3 size={27} aria-hidden="true" /></div>
        <p>Enterprise Workplace</p><h1>企业综合<br />协同工作台</h1>
        <ul>{navigation.map(({ key, title, icon: Icon }) => <li key={key}><Icon size={17} aria-hidden="true" />{title}</li>)}</ul>
      </div>
    </section>
    <section className="login-form-area">
      <div className="login-panel">
        <span className="pill blue">测试环境</span>
        <h2>登录工作台</h2>
        <p>请输入管理员提供的试运行访问码。</p>
        <form onSubmit={submit} className="login-form">
          <label htmlFor="token">试运行访问码</label>
          <input id="token" name="token" type="password" autoComplete="off" required disabled={busy} />
          {error && <Notice>{error}</Notice>}
          <button className="button primary" disabled={busy}>{busy ? '登录中…' : '登录'}</button>
        </form>
      </div>
    </section>
  </main>;
}

createRoot(document.getElementById('root')!).render(<App />);
