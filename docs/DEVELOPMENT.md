# 企业综合协同工作台开发规范

前端位于 `web/src`，Go 服务位于 `cmd/workbench` 和 `internal`，数据初始化与测试样本分别位于 `migrations` 和 `testdata`。首页和四个模块遵循同一份 [UI 规范](UI.md)。

## 架构基准

《企业综合协同工作台_落地建设方案_实施版.docx》第 3、4 章定义技术架构和模块归属，附录 C 定义 CCDS、CPMS 的行为基线和放行条件。工作台独立维护代码、数据库、部署配置和业务模型。CCDS、CPMS 和腾讯通提供规则核验与迁移依据。

- 前端使用 React、TypeScript、Vite，组件基准为 Ant Design 和项目设计令牌。应用入口、共享组件、通用能力分别归入 `src/app`、`src/shared`、`src/features`。四个业务域归入 `src/modules/im`、`src/modules/files`、`src/modules/cases`、`src/modules/performance`。
- 后端使用 Go、Chi 和 PostgreSQL。按方案划分 `auth`、`organization`、`permission`、`im`、`files`、`cases`、`imports`、`performance`、`audit` 和 `outbox`。身份、组织、权限、审计和可靠事件作为四个业务模块共用的能力。
- HTTP 处理负责解析参数、调用业务逻辑及返回结果。业务逻辑负责规则和事务，查询通过 pgx + sqlc 收敛到对应数据域。跨模块调用使用归属模块提供的入口。案件模块负责归属和分案历史，业绩模块负责回款核算与结算。
- 通讯消息持久化到 PostgreSQL 后可通过 OpenIM 通知浏览器即时同步，浏览器保留定时同步。OpenIM 部署和验证见 [实时消息配置](../deploy/openim/README.md)。文件本体由后端访问 Linux 专用挂载或对象存储，PostgreSQL 维护元数据、权限和审计。
- 保持一套登录、导航、权限、审计和 UI 组件。沿用有效实现，只在职责可明确命名、调用方受益时拆分或抽取。代码层次以业务边界为准。

## 授权

Go 进程内置 Casbin，策略随应用构建。角色和账号状态从 PostgreSQL 实时读取，群成员、文件授权和部门归属沿用原有表。身份中间件先验证会话，再由 Casbin 检查部门工作区入口、后台角色及会话或文件操作。策略文件位于 `internal/authorization/`。

案件、业绩和文件列表继续在 SQL 中限制部门及资源范围。群会话、历史、搜索和附件沿用同一成员视图与入群消息游标。群管理权限与会话读取独立。文件继承仍由 SQL 从资源及祖先确定，Casbin 对有效权限执行预览、下载、打印和编辑等动作判定。可变授权在原有业务事务内重读。

修改策略时运行 `go test -race ./internal/authorization` 和 `./scripts/verify-local.sh --openim`，并使用独立测试库运行正式账号和腾讯通群集成测试。接入 Casbin 本身只更新应用镜像，数据库沿用现有结构。

## 试运行与目标架构

| 项目 | 当前 47 测试版 | 实施版要求 |
| --- | --- | --- |
| 代码组织 | Go 的试运行实现主要集中在 `internal/pilot`，前端以 `web/src` 同层文件为主 | 按业务域收敛，新功能落在归属模块，触及现有业务时做对应范围的归位 |
| 数据访问 | 既有处理器使用参数化 pgx SQL，PDF 版本写入使用 sqlc | SQL 归属业务模块，使用 sqlc 生成类型化查询 |
| 界面组件 | 项目令牌及共享自建组件 | 基于 Ant Design 和项目令牌建设统一组件 |
| 通讯 | PostgreSQL 持久化，浏览器轮询 | 启用 OpenIM 实时消息，扩容时补充跨实例事件分发 |
| 文件本体 | 合成测试文件存放在 PostgreSQL，后台提供 SMB 映射入口 | Linux 数据盘或内网 NFSv4 保存文件，数据库保存元数据和权限 |
| 身份与部署 | 演示访问码，47 单机 Compose 测试入口 | 正式身份与服务端授权，按方案部署在客户内网并优先复用现有入口设施 |

## 修改范围

- 前端统一使用设计令牌和共享交互组件。每个入口应打开已接通的流程。数据不完整时，根据接口状态显示加载、错误或空态。
- 查询和写入沿用后端部门鉴权。数据库查询使用参数绑定。涉及更新归属和写入审计的操作在同一事务内完成。
- 加表或变更结构提交独立迁移文件。数据库初始化脚本针对首次建库。已部署数据库的结构变更要走显式迁移，并先在干净的测试实例验证。
- 访问码、数据库密码和真实案件等敏感数据只通过批准的环境配置和数据源传递。测试样本使用合成数据。

## 构建与验收

```sh
(cd web && npm ci && npm run build)
gofmt -l cmd internal
go vet ./...
go test ./...
```

PDF 版本数据访问定义位于 `internal/files/store/queries`，修改 SQL 后运行 `sqlc generate`（v1.30.0）。

`gofmt -l` 应无输出。设置 `WB_TEST_DATABASE_URL` 指向已初始化的独立测试数据库后，Go 集成测试覆盖真实 PostgreSQL 查询。容器运行后可以加载测试环境变量，执行 `python3 deploy/verify.py`；写入验收在独立的合成数据实例运行。

发布前检查两个部门的访问隔离、首页及四模块主流程、空态、长字段和桌面视口。应用镜像以非 root 用户运行，Compose 限制临时文件和日志体积，并等待数据库与应用健康。外部入口走 HTTPS 反向代理。

## 版本管理

- 私有远端为 [loselike/enterprise-workbench](https://github.com/loselike/enterprise-workbench)。`main` 保存已验收的源码基线。每项变更从最新 `main` 建立独立的 `codex/<任务名>` 分支，可用 Git worktree 隔离并发开发。
- 变更通过 PR 汇入 `main`。提交前运行 `git diff --check` 和 `./scripts/verify-local.sh`，把结果记到 PR 中。验收脚本会启动独立的容器和测试数据库，并执行四个模块的接口回归。对改动模块补充定向验证。
- 经授权部署时记录源码提交、版本标签、部署包 SHA-256 和目标环境。发布后分别核验健康和业务流程，以部署记录定位可回退的版本。
- 仓库保存源码、迁移、部署配置模板和合成测试数据。凭证、业务原始文件、采集资料和测试产物留在各自的存储位置。

### 复杂变更的 planned 流程试点

跨模块、权限和数据规则改动可试用 spec-superflow 2.1.0 的 `planned` 流程。试点示例见[短提案](../changes/spec-superflow-planned-pilot/proposal.md)和[任务清单](../changes/spec-superflow-planned-pilot/tasks.md)。

1. 在独立分支的 `changes/<变更名>/` 写 `proposal.md` 和 `tasks.md`。提案写清目标、范围和可验证的验收条件。任务采用 `- [ ] 1 任务描述` 的格式，编号后紧跟空格。权限变更写清人员、部门、资源和允许或拒绝的行为。
2. 确认具体范围后，用固定版本的 CLI 执行 `ssf workflow start <变更目录> --path planned --confirm --reason "<已确认的范围>"`。实现任务并勾选完成项。CLI 可通过 `npx --yes --package spec-superflow@2.1.0 ssf` 按需调用。
3. 审查从开工提交到实施提交的 Git 变更。将审查意见写入变更目录的 `.superpowers/sdd/reviews/final.md`，审查通过后执行 `ssf execution review <变更目录> --wave final --base <开工提交> --head <实施提交> --report .superpowers/sdd/reviews/final.md --verdict pass`。
4. 用 `ssf workflow complete <变更目录> --verification-command './scripts/verify-local.sh'` 运行工作台的本机验收。若有模块定向验证，将命令、退出码和结果一并写入 `acceptance.md`，注明审查基线和实施提交、未验证项及目标环境。权限变更的验收要覆盖允许与拒绝两个方向。

在 PR 附验收记录，按现有版本管理流程合并。部署另按授权和目标环境核验。试点目录保留人工可读的提案、任务和验收记录，CLI 生成的本地状态和审查材料沿用该目录的忽略规则。


## ONLYOFFICE 静态资源

`deploy/onlyoffice.caddy` 支持按版本交付预压缩的 SDK、字体引擎和常用字体。使用 Python 3 和 Brotli 命令行工具运行 `deploy/prepare-office-assets.py <文档服务容器名> <资源版本段> <新目录>`。版本段取自该实例 `/web-apps/apps/documenteditor/main/index.html` 返回的重定向地址。将输出目录设为 `WB_FILE_OFFICE_ASSETS_DIRECTORY`，通过 `compose.office-assets.yaml` 把资源以只读方式挂载到文档代理。更新文档服务或字体后，在同一次发布中重新生成资源。

## 首页、月度业绩导入与监控

- 首页「我的案件」使用 /cases/workspace?ownership=mine，服务端覆盖传入的工号。/home/followups 提供个人待办列表与写入，写入锁定本人的案件和账号，审计记录与操作同事务提交。部署前须备份数据库并显式应用 migrations/0034_case_followups.sql。原 /home/tasks 保持兼容。正式模式下，`WB_ANNOUNCEMENT_PUBLISHER_CODE` 指定具有系统管理员角色的公司公告发布人。已读状态按工号记录。
- 「业绩管理 → 导入历史 → 导入月度业绩」面向本部门佣金结算管理员。模板接收 UTF-8 CSV，每个有效工号一行，来源填写已核对的金额、回收率和权重得分。预览显示行数据与合计。确认时按部门和月份锁定，同批重试返回原记录，已有业绩或结算批次会拒绝覆盖。
- `WB_METRICS_ENABLED=1` 在私有监听端口 `8082` 提供 OpenTelemetry 的 Prometheus 格式 `GET /metrics`。可采集 API 路由耗时、导入结果、文件索引尝试和 OpenIM 通知耗时。发布时把该端口留在容器内网或仅绑定到宿主机回环。指标标签只包含路由模板、结果和状态类别。
- 工作台文件目录使用服务端筛选、排序和分页，复用原有目录和对象访问校验。SMB 视图继续使用外部目录所返回的数据。

正式环境可用 `WB_SUPER_ADMIN_CODE` 指定一个系统管理员工号。该账号可在业绩管理中切换部门，执行规则配置、月度导入和佣金结算。结算记录及审计按选中部门保存，操作人来自登录账号。部门业务角色继续按本部门授权。
