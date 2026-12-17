## 1. 解析与接收

- [x] 1.1 `parse.ts`：接受 `/s/<分享ID>/<目录ID>` 链接，结果带可选 `targetId`；无第二段时形状不变；同一分享不同目录分别保留，相同组合去重，矛盾提取码仍记为歧义。
- [x] 1.2 `receiver.ts`：部分接收去重键包含目标目录；接收与补填提取码都把目标目录传给 `acceptShare`。
- [x] 1.3 `share-access.ts`：`acceptShare` 接受可选 `targetId`，按目标目录查找旧访问资料引用。

## 2. 任务库

- [x] 2.1 `schema.ts`：结构版本升到 6，`shares` 增加 `target_id`，唯一约束改为 `(account_id, remote_id, target_id)`；新增 `migrationFrom5` 重建表并保留全部列。
- [x] 2.2 `store.ts`：`Share` 带 `targetId`；`accept`、`findShare` 与查询列包含目标目录；重复接收同一目录合并，不同目录得到不同任务。

## 3. 扫描

- [x] 3.1 `shares.ts`：根目录远程 ID 取分享的目标目录；`/drive/v1/share` 在目标目录非空时带 `parent_id`，`/share/detail` 沿用按根目录远程 ID 列出内容与递归逻辑。

## 4. 测试

- [x] 4.1 解析与接收：目录链接、末尾斜杠与查询参数、其他路径段不支持、同一分享不同目录与矛盾提取码、部分保存失败只重试未确认目录。
- [x] 4.2 任务库：同一分享不同目标目录是两个任务、同目录重复接收复用任务并递增版本、重开后目标目录保留、版本 5 升级到 6 后旧任务目标目录为空。
- [x] 4.3 扫描：指向目录的链接只列出该目录内容并递归子目录，请求带 `parent_id`，文件相对路径以目录内容为起点；旧分享行为不变。

## 5. 文档与收尾

- [x] 5.1 更新 `README.md`、`docs/clipboard.md` 及英文、日文译本。
- [x] 5.2 运行 `bun run typecheck`、`bun test` 与 `openspec validate support-folder-share-links --strict`。
- [x] 5.3 归档变更。
