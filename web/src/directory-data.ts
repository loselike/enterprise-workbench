import { useEffect, useState } from 'react';
import { type Client, errorText } from './api';

export type RuleKind = 'same' | 'lead' | 'specified';
export type Rule = { kind: RuleKind; scope: string; enabled: boolean; mask: number; from: string; to: string };
export type ChatAccess = { preview: boolean; download: boolean; watermark: boolean; createGroup: boolean; crossDepartment?: boolean };
export type Employee = { code: string; name: string; department: string; job: string; extension: string; online: boolean;
  mask: number; policySource: string; policyProtected: boolean; chatKey: string; chatAccess?: ChatAccess };
export type CommunicationDepartment = { id: string; name: string };
export type DirectoryState = { self: string; department: string; canManageGlobalRules: boolean; canManage: boolean; canManagePairs: boolean; canManageChatAccess: boolean; people: Employee[]; rules: Rule[]; departments: CommunicationDepartment[] | null };

export const departments = [{ id: 'team-a', name: 'A 部门' }, { id: 'team-b', name: 'B 部门' }] as const;
export const departmentName = (value: string) => departments.find(item => item.id === value)?.name ?? value;
export const put = (body: unknown): RequestInit => ({ method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });

export function useDirectory(client: Client) {
  const [data, setData] = useState<DirectoryState>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision(value => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    let timer = 0;
    async function load() {
      try {
        const result = await client.json<DirectoryState>('/directory', { signal: controller.signal });
        if (!controller.signal.aborted) { setData(result); setError(''); }
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorText(cause));
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(load, 12000);
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [client, revision]);

  return { data, error, reload };
}
