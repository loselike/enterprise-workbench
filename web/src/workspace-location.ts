export type Module = 'messages' | 'files' | 'cases' | 'performance';
export type WorkbenchView = 'home-roles' | 'messages-unread' | 'messages-info' | 'files-upload' | 'cases-import' | 'cases-unassigned' | 'cases-batches' | 'cases-assignment'
  | 'performance-commission' | 'performance-history' | 'performance-assignments' | 'performance-repayments';
export type Destination = { module: Module | 'home'; item?: string; view?: WorkbenchView; month?: string; caseBatch?: string; caseQuery?: string; caseMode?: 'history' | 'tasks' | 'mine'; chatThread?: string };
export type AppDestination = Omit<Destination, 'module'> & { module: Destination['module'] | 'admin'; adminTab?: 'accounts' | 'roles' | 'operations' | 'configuration' };

const routes: Readonly<Record<string, AppDestination>> = {
  home: { module: 'home' },
  'home/roles': { module: 'home', view: 'home-roles' },
  messages: { module: 'messages' },
  'messages/unread': { module: 'messages', view: 'messages-unread' },
  'messages/info': { module: 'messages', view: 'messages-info' },
  files: { module: 'files' },
  cases: { module: 'cases' },
  'cases/pending': { module: 'cases', view: 'cases-unassigned' },
  'cases/assignment': { module: 'cases', view: 'cases-assignment' },
  'cases/batches': { module: 'cases', view: 'cases-batches' },
  'cases/import': { module: 'cases', view: 'cases-import' },
  performance: { module: 'performance' },
  'performance/commission': { module: 'performance', view: 'performance-commission' },
  'performance/history': { module: 'performance', view: 'performance-history' },
  'performance/assignments': { module: 'performance', view: 'performance-assignments' },
  'performance/repayments': { module: 'performance', view: 'performance-repayments' },
  admin: { module: 'admin' },
};

export function workspaceLocation(hash: string): AppDestination {
  const [route, query] = hash.slice(1).split('?', 2);
  if (!Object.hasOwn(routes, route)) return { module: 'home' };
  const destination = { ...routes[route] };
  if (destination.module === 'messages' && query) {
    const params = new URLSearchParams(query);
    const thread = params.get('thread');
    const item = params.get('item');
    if (thread && /^(?:department|system|direct|peer-[a-zA-Z0-9_-]{1,120}|group-[a-fA-F0-9-]{36})$/.test(thread)) {
      destination.chatThread = thread;
      if (item && /^[1-9][0-9]{0,18}$/.test(item)) destination.item = item;
    }
  }
  return destination;
}

export function workspaceHref(destination: AppDestination) {
  const route = Object.entries(routes).find(([, value]) =>
    value.module === destination.module && value.view === destination.view);
  const hash = '#' + (route?.[0] ?? destination.module);
  if (destination.module !== 'messages' || !destination.chatThread) return hash;
  const query = new URLSearchParams({ thread: destination.chatThread });
  if (destination.item) query.set('item', destination.item);
  return hash + '?' + query;
}
