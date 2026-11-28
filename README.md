# 企业综合协同工作台 · 四模块试运行版

同一个浏览器入口和 PostgreSQL 实例承载四个模块。使用合成数据和三个独立访问码，A 部门有两名演示成员，B 部门用于检查数据隔离。

| 模块 | 当前可验收功能 | 正式启用前的工作 |
| --- | --- | --- |
| 即时通讯 | 同部门群聊和单聊、未读、已读回执、@ 提醒、会话附件、只读通知 | Centrifugo 推送、企业通讯录、自定义群组、企业权限及离线补发 |
| 文件共享 | 部门文件、原生 PDF 预览、权限、版本与审计，单个文件 5 MB | Windows SMB 适配、目录与细粒度授权 |
| 案件管理 | 批次与案件追溯、部门内手工分案、演示 XLSX 模板、预览、提交、重复检查 | 原导入模板映射、批量分案、日终记录、撤销规则 |
| 业绩管理 | 委案及还款导入历史、两种服务端排序、当前页合计、佣金样例 | 财务同源对账、正式导入、权重版本与结算、工资导出 |

共同工作包括企业身份、组织角色、生产级运行与审计验收。正式接入前，用同一案件的各类记录核实归属、匹配键与撤销口径，用同源财务样本核实回收、结算及舍入规则。

## 前端界面

[开发规范](docs/DEVELOPMENT.md)和[UI 信息架构与设计规范](docs/UI.md)说明四个模块的界面、交互和验收范围。前端基于 React、TypeScript、Vite 与 Lucide 图标。四个业务模块按需加载，支持根路径和 Caddy 子路径部署。

## 从源码启动 Docker 测试环境

需要 Docker Engine 与 Compose v2。在解压后的源码目录运行。

```sh
./deploy/init-demo-env.sh
docker compose up -d --build --wait
```

访问 `http://127.0.0.1:18147`。访问码从权限为 0600 的 `.env` 中读取。构建阶段编译 Go 和 React，运行镜像使用非 root 用户，数据库在专用内部网络内。默认使用合成测试数据。使用现有反向代理为测试入口提供 HTTPS，可按 `deploy/workbench.caddy` 配置子路径。

企业镜像仓库可以通过 `WB_NODE_IMAGE` 和 `WB_GO_IMAGE` 指定基础镜像。Docker 中运行的服务使用 Compose 配置的 `WB_BIND_ADDRESS`、`WB_PORT` 参数，默认监听本机。正式环境需另行配置企业身份、真实数据库迁移和业务数据。

### 由构建机交付预编译 Docker 部署包

在装有 Go 和 Node.js 的构建机运行下面命令，默认为 Linux amd64，ARM64 可设置 `WB_BUILD_ARCH=arm64`。解包后的测试环境仍由 Docker Compose 启动。目标机应提前具备 `postgres:16-alpine` 镜像。

```sh
./deploy/package.sh /absolute/path/workbench.tar.gz
```

在目标目录解包，执行 `./deploy/init-demo-env.sh`，再执行 `docker compose up -d --build --wait`。脚本初始化仅针对新的数据库卷。

## 47 服务器试运行

工作台位于 SSH `47` 的 `/opt/enterprise-workbench`，Compose 项目为 `enterprise-workbench-pilot`。应用以回环端口 `18147` 发布，数据库仅在专用容器网络内访问。验收使用合成数据，正式 SMB 和旧业务系统的数据留在各自来源中。

浏览器直接打开 `https://47.120.33.111/workbench/`。47 的公网 HTTPS 入口通过 Caddy 转发至应用的回环端口，路径前缀由代理移除。

管理员可执行以下命令读取 A 部门第一名演示成员的访问码，再通过内部渠道交给试用人员。

```sh
ssh 47 "sed -n 's/^WB_DEMO_TEAM_A_TOKEN=//p' /opt/enterprise-workbench/.env"
```

同部门第二个访问码的键为 `WB_DEMO_TEAM_A_SECOND_TOKEN`，另一个部门的键为 `WB_DEMO_TEAM_B_TOKEN`。访问码由服务器为本次试运行随机生成。

浏览器通过 HTTPS 入口登录后，会话自登录起有效 30 天，刷新页面或重新打开浏览器时自动恢复。主动退出或账号停用会撤销会话。通过反向代理时，工作台 API 与页面须使用同一来源。

已部署的测试数据库升级时，先备份数据库，再按顺序执行尚未应用的 `migrations/` 脚本。新建 Compose 数据库会按顺序初始化全部迁移。

文件中心和会话附件按部门使用字节配额。文件中心默认 10 GiB，包含回收站及历史版本，文件夹不占字节。会话附件默认 2 GiB，归入发送者所在部门。使用 `WB_DEPARTMENT_FILE_QUOTA_BYTES` 和 `WB_DEPARTMENT_CHAT_QUOTA_BYTES` 为所有部门设置各自适用的字节上限。已有部署在更新应用之前先应用 `0026_upload_receipts_and_chat_quota.sql`。该脚本新增回执和配额字段，既有文件不需要重传。

## 本地运行

需要 Go 1.24、Node.js 22 或兼容版本，以及 PostgreSQL 16 的独立空数据库。运行以下命令前设置 `WB_DATABASE_URL` 和三个互不相同且不少于 16 字符的演示访问码环境变量。

```sh
(cd web && npm ci && npm run build)
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0001_case_trace.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0002_pilot.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0003_chat.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0004_directory.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0005_file_center.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0006_file_documents.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f testdata/case_trace_seed.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0007_case_assignment.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0008_case_import_center.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0009_performance_rules.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0010_performance_settlement.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f testdata/pilot_seed.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0011_system_administration.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0012_browser_session.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0013_chat_access.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0014_formal_identity.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0015_rtx_chat_groups.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0016_rtx_managed_accounts.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0017_chat_group_management.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0018_file_services.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0019_chat_file_storage.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0020_case_assignees.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0021_operational_workflows.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0022_performance_snapshot.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0023_cpms_import.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0024_cpms_case_workspace.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0025_chat_rules_and_send_requests.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0026_upload_receipts_and_chat_quota.sql
psql "$WB_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0027_file_policy_revisions_and_index_leases.sql
WB_DEMO_PORT=18147 go run ./cmd/workbench
```

启动后执行 `python3 deploy/verify.py` 做只读检查。使用 `--write` 会留下可辨认的合成验收记录。使用 `WB_TEST_DATABASE_URL="$WB_DATABASE_URL" go test ./...` 运行案件追溯测试。



## 正式账号

正式身份服务支持工作台独立账号、图形验证码、人员登记和密码重置。配置及开通流程见[正式账号运维](docs/FORMAL_IDENTITY.md)。

## 版本管理

开发流程见[版本管理](docs/DEVELOPMENT.md#版本管理)。本机可用 `./scripts/verify-local.sh` 执行 Go 检查和独立容器验收。

## Windows SMB 挂载

在部署主机上按部门挂载已授权的 Windows 共享目录，并将对应目录绑定到工作台容器。后端按认证用户的部门选择映射。前端显示外部存储名称与相对目录，Windows 地址、共享凭证和主机挂载路径由部署配置管理。

文件权限和协作名单共用版本校验。读取文件详情后，将响应中 `permissions.revision` 原样传给保存请求的 `If-Match`。保存冲突返回 412，缺少版本返回 428。成功的变更在操作审计中记录授权前后的状态。

批量下载按文件版本准备私有临时 ZIP，交付前再次检查权限和文件版本。每个应用进程最多并行打包两份，每份上限 40 MiB。启用专用 Linux 文件挂载时使用挂载目录中的临时文件，其余环境使用系统临时目录。

使用 `deploy/compose.smb.example.yaml` 作为只读挂载示例。A 部门读取 `WB_SMB_TEAM_A_PATH`，B 部门读取 `WB_SMB_TEAM_B_PATH`。如需允许上传和新建目录，同时配置对应的 `WB_SMB_TEAM_A_WRITE=1` 或 `WB_SMB_TEAM_B_WRITE=1`，并授权服务用户写入指定挂载点。默认只读。工作台原生目录支持批量移动、复制、回收和恢复，SMB 外部目录支持浏览、下载及启用后写入。


### PDF 在线预览

文件中心内置目录中的文件可上传新版本、查看版本历史、按当前下载权限获取历史内容。恢复历史内容会生成一个新版本。版本体积计入部门配额，普通文件沿用文件中心的单文件限制。文件版本写入支持通过 `If-Match: "vN"` 检查当前版本号，版本列表支持 `?before=N` 查阅更早记录。

PDF 支持缩略图、分页缩放、独立的下载和打印控制、带工号与 UTC 时间的页内水印。上传 PDF 新版本限 5 MB 和 40 页。带水印的下载与打印使用逐页渲染的 PDF。SMB 文件的访问遵循挂载授权。

公网测试环境通过 Caddy 反向代理。使用 `WB_TRUSTED_PROXY_IP` 指定应用所见的代理连接 IP，应用仅接受该代理附加的来源地址。旧审计记录可能没有来源地址。

### 文件服务

`0018_file_services.sql` 需要数据库管理员安装 `pg_trgm`。升级数据库后即有文件名及文件夹名的跨目录搜索。需要在已有 Compose 实例启用大文件、Office 预览和文档正文索引时，叠加 `deploy/compose.file-services.yaml`（发布包中为 `compose.file-services.yaml`），配置 `.env.example` 中的独立密钥。用同一份配置启动、更新和停止容器，备份 PostgreSQL 和 `file_objects` 数据卷。

`WB_FILE_OFFICE_URL` 填浏览器能访问的独立 HTTPS 服务地址，由反向代理转到回环地址的 `WB_FILE_OFFICE_PORT` 并传递 `X-Forwarded-Proto`，开发时可用本机 HTTP。应用的 8081 端口仅供隔离网络中的文档服务读取源文件，请勿发布到宿主机或反向代理。文件对象存储及正文提取服务均由应用通过内部网络访问。

文件中心将 5 MiB 以上至 256 MiB 的上传流写入 SeaweedFS，现存数据库文件仍由原路径读取。Office 文档预览为只读，上限 32 MiB。正文索引异步抽取 32 MiB 以内的文档文本，索引每个文档最多 256 KiB 文本。扫描版 PDF 的图像不会进入文本索引。索引范围为工作台文件库中的受管文件，外部 SMB 目录继续按现有方式访问。


### Linux 文件数据盘

在工作台所在 Linux 主机挂载专用的文件目录。同机使用本地数据盘，分机将专用内网 NFSv4 导出挂载到同一路径。容器使用 UID/GID `65532:65532`，该账号需要专用目录的读写权限。NFS 应仅向工作台服务器导出，保留 `root_squash`，并使用支持文件同步与硬链接的文件系统。管理员确认目标数据盘或 NFS 已挂载后，在该目录内创建内容为 `workbench-files-v1` 加换行的 `.workbench-storage` 标记文件，并使应用账号可读。升级数据库后，在原 Compose 配置上叠加 `deploy/compose.linux-storage.yaml`（发布包中为 `compose.linux-storage.yaml`），将 `WB_FILE_LINUX_PATH` 设为主机挂载路径。应用检查标记文件，缺盘时启动或文件操作失败。

新上传的文件中心文件和聊天附件优先写入 Linux 数据盘。工作台继续使用 PostgreSQL 保存名称、部门、群成员、授权和审计，数据库中已有的文件仍可访问。已有 S3 对象继续使用原有 S3 配置，部署 Linux 挂载时保留该配置，直到这些对象另行迁移。员工从网页访问个人文件、部门目录和获授权的共享文件，服务端统一执行查看、预览、下载、正文搜索及聊天附件权限。Linux 数据目录由工作台专用，对员工直接开放映射盘时应使用单独的共享目录及权限。备份时同时保留数据库和 Linux 数据盘，使用包含挂载的最终 Compose 配置进行恢复。

配套备份的暂停写入、恢复步骤、引用清单和权限验收见 [Linux 文件与数据库备份恢复](docs/FILE_BACKUP_RESTORE.md)。
