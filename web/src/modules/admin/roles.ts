export type Role = { id: string; name: string; permissions: string[]; assignable: boolean; memberCount?: number };
export type AccountState = { enabled: boolean; roles: string[] };
export type Page<T> = { items: T[]; hasNext: boolean };

export function roleName(roles: Role[], id: string) {
  return roles.find(role => role.id === id)?.name ?? id;
}

export function accountStateText(roles: Role[], state: AccountState) {
  return (state.enabled ? '启用' : '停用') + ' · ' + (state.roles.length ? state.roles.map(id => roleName(roles, id)).join('、') : '普通员工');
}

export function roleDelta(before: string[], after: string[]) {
  return {
    added: after.filter(role => !before.includes(role)),
    removed: before.filter(role => !after.includes(role)),
  };
}
