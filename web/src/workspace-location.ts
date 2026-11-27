export type Module = 'messages' | 'files' | 'cases' | 'performance';
export type WorkbenchView = 'files-upload' | 'cases-import' | 'cases-unassigned' | 'cases-batches' | 'cases-assignment'
  | 'performance-commission' | 'performance-history' | 'performance-assignments' | 'performance-repayments';
export type Destination = { module: Module | 'home'; item?: string; view?: WorkbenchView; month?: string; caseBatch?: string; chatThread?: string };
export type AppDestination = Omit<Destination, 'module'> & { module: Destination['module'] | 'admin' };

const routes: Readonly<Record<string, AppDestination>> = {
  home: { module: 'home' },
  messages: { module: 'messages' },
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
  const route = hash.slice(1);
  return Object.hasOwn(routes, route) ? { ...routes[route] } : { module: 'home' };
}

export function workspaceHref(destination: AppDestination) {
  const route = Object.entries(routes).find(([, value]) =>
    value.module === destination.module && value.view === destination.view);
  return '#' + (route?.[0] ?? destination.module);
}
