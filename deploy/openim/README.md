# OpenIM 实时消息

Sunny 在原有的消息事务提交后，通过 OpenIM Server 发送一个一次性通知。OpenIM 回调确认后，工作台向当前打开对应会话且仍有权限的浏览器发送更新信号，浏览器通过原有 API 同步。员工账号、部门、群组、历史、附件和权限都由 Sunny 管理。OpenIM 通知只包含短期随机编号，并配置为仅在线投递。

## 本地验收

执行 `./scripts/verify-local.sh --openim`。它使用合成数据和随机生成的凭证，启动独立 PostgreSQL 与 OpenIM 容器，并验证消息推送、群成员移除、重新入群的历史边界及停机期间的 HTTP 同步。

## 配置

打包后的 `compose.openim.yaml` 可以与包内的 `compose.yaml` 一同使用。将下列由密码管理系统生成的随机值注入部署环境。

| 变量 | 用途 |
| --- | --- |
| `WB_OPENIM_SECRET` | Sunny 与 OpenIM Server 共享的服务端密钥，至少 32 字节 |
| `WB_OPENIM_MONGO_PASSWORD` | OpenIM 独立 MongoDB 的密码 |
| `WB_OPENIM_REDIS_PASSWORD` | OpenIM 独立 Redis 的密码 |

OpenIM Server v3.8.3-patch.18 和依赖只使用 Docker 私有网络。OpenIM 的对象存储功能关闭，附件继续使用 Sunny 的原有服务。重复部署时保持已初始化数据卷的凭证一致。正式反向代理应将 `/api/openim/callback/` 保留给内部服务，并允许聊天 `/events` 响应流式传输。

该配置用于单 Sunny 实例。流订阅和待确认通知保存在该实例内，容器重启、回调丢失或 OpenIM 停机时，原有的定时同步会补齐消息。多 Sunny 实例需要先配置跨实例事件分发，再启用该方式。
