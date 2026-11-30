# Linux 文件及数据库的配套备份与恢复

## 一致性边界

同一份备份包含 PostgreSQL 自定义格式转储、Linux 文件归档和两份校验清单。数据库保存账号、部门、权限、审计和历史版本元数据，内联正文也包含在转储内。文件清单按数据库引用核对当前文件、历史版本和聊天附件，重复引用同一对象时只保存一份。

这套流程适用于工作台专用的 Linux 本地盘或 NFS 挂载。清单工具发现 S3 对象引用时退出，混合存储还需要同步备份并校验对应对象桶。SMB 外部目录由其存储端独立维护。

## 生成同一批次的备份

在维护窗口先排空上传和下载，再停止访问该数据库及文件盘的所有工作台应用实例和索引进程，保留 PostgreSQL 运行。备份期间保持写入暂停。使用正在运行的实例对应的 Compose 项目、环境文件和挂载配置。

在仓库或发布目录运行下列命令。将 `SOURCE_DB` 指向本次确认的数据库容器，将 `FILE_MOUNT` 指向源实例的专用目录。提前检查挂载点、剩余空间及 PostgreSQL 版本，`BACKUP` 指向独立的空目录。

```bash
umask 077
docker exec "$SOURCE_DB" pg_dump -U workbench -d workbench \
  --format=custom --no-owner --no-acl > "$BACKUP/workbench.pg"
docker exec -i "$SOURCE_DB" pg_restore --list < "$BACKUP/workbench.pg" > "$BACKUP/workbench.toc"
docker exec -i "$SOURCE_DB" psql -X -U workbench -d workbench -v ON_ERROR_STOP=1 -At \
  -F $'\t' < deploy/file-backup-inventory.sql > "$BACKUP/objects.tsv"
python3 deploy/file-backup-manifest.py "$FILE_MOUNT" "$BACKUP/objects.tsv" > "$BACKUP/files.sha256"
cut -c 67- "$BACKUP/files.sha256" > "$BACKUP/files.names"
tar -C "$FILE_MOUNT" --no-recursion -T "$BACKUP/files.names" -czf "$BACKUP/files.tar.gz"
(cd "$BACKUP" && sha256sum workbench.pg files.tar.gz objects.tsv files.sha256 > backup.sha256)
```

同时保存发行版本和配置引用。角色或登录会话依赖的应用密钥由原安全存储独立保管。校验备份后再恢复源应用写入，并按现有备份保留策略保管这一批归档。

## 恢复到独立实例

为恢复准备独立的空 PostgreSQL 数据库和空 Linux 挂载目录，应用保持停止。确认网络、数据卷、服务端口和密码引用归属目标实例。目标数据库使用兼容的 PostgreSQL 主版本，并具备恢复 `pg_trgm` 扩展所需权限。备份已经包含业务表结构，目标数据库初始化时跳过产品建表和种子脚本。

```bash
(cd "$BACKUP" && sha256sum -c backup.sha256)
tar -xzf "$BACKUP/files.tar.gz" -C "$RESTORE_MOUNT"
(cd "$RESTORE_MOUNT" && sha256sum -c "$BACKUP/files.sha256")
docker exec -i "$RESTORE_DB" pg_restore -U workbench -d workbench \
  --exit-on-error --no-owner --no-acl < "$BACKUP/workbench.pg"
docker exec -i "$RESTORE_DB" psql -X -U workbench -d workbench -v ON_ERROR_STOP=1 -At \
  -F $'\t' < deploy/file-backup-inventory.sql > "$BACKUP/restored-objects.tsv"
cmp "$BACKUP/objects.tsv" "$BACKUP/restored-objects.tsv"
python3 deploy/file-backup-manifest.py "$RESTORE_MOUNT" "$BACKUP/restored-objects.tsv" \
  > "$BACKUP/restored-files.sha256"
cmp "$BACKUP/files.sha256" "$BACKUP/restored-files.sha256"
```

启动应用前，确认容器服务 UID/GID `65532:65532` 可访问挂载文件。用发布包对应的应用镜像启动恢复实例，验证文件 ID、版本顺序、当前版本、历史下载、恢复审计和部门隔离。分别使用文件所有人、受限共享人和其他部门账号测试权限，并通过下载接口核对内容校验值。涉密文件只留在授权环境。

演练应使用独立合成数据实例。账号、文件对象、数据库转储和验证日志的保留范围在演练范围内确定。
