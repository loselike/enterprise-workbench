# 工作台正式账号运维

正式账号服务使用专用 HTTPS 域名和独立 PostgreSQL 数据库。首次部署按编号依次应用 `migrations/` 目录内的迁移。已部署数据库先备份、核验当前迁移版本，再依次显式应用尚未安装的 `0014_formal_identity.sql` 、`0015_rtx_chat_groups.sql` 和 `0016_rtx_managed_accounts.sql`。正式环境初始化使用迁移目录，试运行 Compose 和试运行发布包用于合成数据验收。

## 正式服务配置

| 配置 | 用途 |
| --- | --- |
| `WB_AUTH_MODE=formal` | 启用正式账号登录。 |
| `WB_AUTH_ORIGIN` | 浏览器访问的 HTTPS 来源，例如 `https://workbench.example.com`，使用域名和可选端口。 |
| `WB_AUTH_KEY_FILE` | 服务用户可读的 32 字节密钥文件，权限 0600 或 0400，同一环境各实例使用同一密钥。 |
| `WB_DATABASE_URL` | 从安全存储注入的正式数据库连接。数据库使用私网或受认证的 TLS。 |
| `WB_TRUSTED_PROXY_IP` | 反向代理到应用的连接地址。代理覆盖客户端提供的转发头，再写入实际连接来源。 |
| `WB_WEB_DIR` | 已构建的前端目录。使用容器镜像时由镜像提供。 |

服务只接受 HTTPS 代理入口，应用端口绑定回环或专用容器网络。密钥可通过 `(umask 077; openssl rand -out workbench-auth.key 32)` 生成，并通过安全存储分发。使用受控运维终端，正式账号运维由持有开户数据库权限的操作员执行。

## 员工登记与开通

1. 使用通讯录分析生成的登记清单。请人事核对显示姓名、工号对应关系、部门与任职状态。通讯群仅用于协作。
2. 写入待开通登记。`WB_AUTH_MODE=formal workbench identity import --file /secure/registration-draft.json`。同一来源 ID 可重复导入，刷新待开通信息。已开通账号继续使用核验过的身份资料。
3. 登记已核实部门。`workbench identity department --name <部门> [--parent <上级部门>]`。来源中已确认的部门会在登记时同步。
4. 开通核实后的个人账号。`workbench identity provision --source-id <来源ID> --name <已核实姓名> --department <已核实部门>`。可用 `--username` 显式指定登录名。默认创建普通员工账号，系统管理和审计权限分别需要显式授权 `--system-admin` 或 `--audit-reader`，均按现有部门范围执行。
5. 通过密码管理器生成并安全交付每人独立的初始密码。通过标准输入给开户命令提供一行密码，例如由受控密码管理工具输出到管道。初始密码 24 小时内有效，首次登录只允许改密。新设密码为 8 至 128 个字符，包含大写字母、小写字母、数字、符号中的至少三类。更改密码后使用新密码登录。
6. 核实员工身份后，通过同一标准输入流程执行 `workbench identity reset --source-id <来源ID>`。重置会撤销该账号的全部会话。停用账号同样撤销会话，原有权限在每次请求时重新检查。

登录使用四位数字验证码，三分钟内单次有效。登录与验证码接口分别限流，正式会话最长 12 小时。数据库保存独立随机盐的 Argon2id 哈希、会话摘要和验证码摘要。账号开通、重置、改密和登录沿用系统审计记录。开户、重置的操作人记录数据库会话角色。

验收使用独立合成数据环境。运行 `./scripts/verify-local.sh` 检查试运行模式；运行 `WB_TEST_DATABASE_URL=<临时测试库> go test ./internal/pilot -run TestFormalAuthentication` 检查正式模式鉴权。


## 腾讯通群聊

完成待开通人员登记后，运行 `workbench identity import-groups --file /secure/group-draft.json`。群名单以腾讯通群 ID 和源人员 ID 关联。同一份清单可以重复执行。成员关联在同一事务完成，缺少对应登记时整批回滚。

人员账号开通后，即时通讯的「群聊」中会显示本人所属的腾讯通群，成员栏显示当前正式部门。导入群的聊天、历史和附件都按本群成员权限读取。原成员关系与账号启用状态共同生效。员工自建群沿用同部门权限。

通过 `workbench identity register-disabled --file /secure/registration-draft.json` 批量建立停用的员工档案。此命令使用已导入的来源 ID，保留原群成员关系，可重复执行。来源没有显示姓名时，档案暂用腾讯通账号显示。缺少部门时显示「待确认部门」。

正式模式中的 `WB_RTX_ROSTER_REVIEWER_CODE` 指定负责开通的系统管理员工号。该管理员可在「系统管理 → 用户管理」查看停用账号，核实姓名与部门后设置初始密码并启用。管理员可在「即时通讯 → 群聊 → 腾讯通登记群」核对已登记的名单。聊天消息、历史与附件依然需要群成员身份。
