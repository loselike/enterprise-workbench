BEGIN;

INSERT INTO pilot_message (department, sender, body)
VALUES ('team-a', '工作台', '这里是 A 部门的共享会话。'), ('team-b', '工作台', '这里是 B 部门的共享会话。');

INSERT INTO pilot_performance_import (id, department, data_month, kind, filename, status, total_count, success_count)
VALUES ('PERF-A-1', 'team-a', '2026-10-01', '委案', '演示委案.xlsx', '已完成', 5, 5),
       ('PERF-A-2', 'team-a', '2026-10-01', '还款', '演示还款.xlsx', '部分成功', 6, 5),
       ('PERF-B-1', 'team-b', '2026-10-01', '委案', '演示委案 B.xlsx', '已完成', 3, 3);

INSERT INTO pilot_performance_row (department, data_month, agent, principal_cents, recovered_cents,
                                   recovery_bps, weight_score, commission_cents)
VALUES ('team-a', '2026-06-01', 'DEMO-AGENT-1', 2800000, 245000, 875, 77, 6800),
       ('team-a', '2026-07-01', 'DEMO-AGENT-1', 0, 0, 0, 0, 0),
       ('team-a', '2026-08-01', 'DEMO-AGENT-2', 1100000, 109000, 991, 87, 3200),
       ('team-a', '2026-09-01', 'DEMO-AGENT-1', 2900000, 365000, 1259, 80, 9800),
       ('team-a', '2026-09-01', 'DEMO-AGENT-2', 1100000, 110000, 1000, 91, 3800),
       ('team-a', '2026-10-01', 'DEMO-AGENT-1', 3000000, 450000, 1500, 82, 12500),
       ('team-a', '2026-10-01', 'DEMO-AGENT-2', 1200000, 120000, 1000, 95, 4500),
       ('team-b', '2026-10-01', 'DEMO-AGENT-3', 1500000, 125000, 833, 84, 5000);

COMMIT;
