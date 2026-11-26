export const businessRoles = [
  { id: 'communication', name: '通信管理员', capability: '管理通信规则及人员例外' },
  { id: 'performanceRules', name: '业绩规则管理员', capability: '维护并发布权重及佣金规则' },
  { id: 'settlement', name: '佣金结算管理员', capability: '登记调整、锁定佣金批次并导出工资表' },
] as const;

type Role = typeof businessRoles[number]['id'];
export type AccountState = { enabled: boolean; roles: Role[] };
export type Page<T> = { items: T[]; hasNext: boolean };

export function roleName(role: string) {
  return businessRoles.find(item => item.id === role)?.name ?? role;
}

export function accountStateText(state: AccountState) {
  return (state.enabled ? '启用' : '停用') + ' · ' + (state.roles.length ? state.roles.map(roleName).join('、') : '普通员工');
}
