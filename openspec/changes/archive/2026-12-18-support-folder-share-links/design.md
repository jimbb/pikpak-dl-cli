## Context

PikPak 网页版在分享中打开某个目录时，地址栏形如 `https://mypikpak.com/s/<分享ID>/<目录ID>`；复制地址得到的分享文本也带第二段。接口 `GET /drive/v1/share` 与 `GET /drive/v1/share/detail` 都接受 `parent_id` 参数，传入目录 ID 即可列出该目录的直接子项与分页令牌。PikPak 网页版与常见的 PikPak API 实现也把链接最后一段作为 `parent_id` 传给这两个接口。

当前 `parseShares` 只匹配 `^/s/([A-Za-z0-9_-]{1,128})/?$`，带第二段的链接会记为 `unsupported_link`。扫描（`scanShare`）总是从空字符串表示的分享根开始枚举，任务身份只有账号与分享 ID，因此同一分享的不同目录无法分别作为任务保存。

`store.ts` 的 `shares` 表当前以 `UNIQUE(account_id, remote_id)` 标识一个分享任务，访问资料由 `acceptShare` 存在系统凭据库中并按该唯一键复用旧引用。

## Goals / Non-Goals

**Goals:**
- 复制 `/s/<分享ID>/<目录ID>` 形式（任一查询参数、末尾斜杠）时创建任务，只递归下载该目录中的全部内容。
- 同一分享的不同目录链接各自成为任务；同一目录链接重复复制仍合并到原任务并触发增量扫描。
- 旧任务库平滑升级：已有任务的目录为空字符串，行为不变。

**Non-Goals:**
- 不改变指向整个分享的链接的解析、扫描与去重行为。
- 不尝试解析多个路径段的链接，也不支持 `mypikpak.com` 之外的其他页面。
- 不把目标目录名称加入本地相对路径；任务目录仍使用分享标题，目录内容按其中的子目录结构展开。
- 不改变凭据保存格式：提取码仍是分享级资料，访问资料记录不保存目录 ID。

## Decisions

### 1. 链接解析与任务身份

- `parseShares` 的路径匹配改为 `/^\/s\/([A-Za-z0-9_-]{1,128})(?:\/([A-Za-z0-9_-]{1,128}))?\/?$/`。第二段存在时作为 `targetId` 放进解析结果；没有第二段时结果对象不带该字段，保持已有输入形状不变。
- 提取码仍是分享级：同一份输入中同一分享出现矛盾提取码时仍记为 `ambiguous_code`，丢弃该分享的链接；指向不同目录的链接使用同一个提取码时分别保留。完全相同的“分享与目标目录”组合去重为一条。
- `ShareInput` 增加可选 `targetId`。`acceptShare` 接受可选 `targetId`，传给 `Store.accept`；系统凭据库中的访问资料仍只保存 `accountId`、`shareId`、`passCode`。
- `IntakeReceiver` 的部分接收去重键改为“分享 ID + 目标目录”，同一快照中同时包含同一分享的不同目录时，一个保存失败不会阻止另一个，重试也只重发未确认的那一个。

### 2. 任务库结构与迁移

- 结构版本升到 6。`shares` 表增加 `target_id TEXT NOT NULL DEFAULT ''`，唯一约束由 `UNIQUE(account_id, remote_id)` 改为 `UNIQUE(account_id, remote_id, target_id)`；`UNIQUE(id, account_id)` 不变。
- SQLite 不能直接修改唯一约束，`migrationFrom5` 新建同名结构的表、复制全部列（`target_id` 填 `''`）、删除旧表并改名。迁移在已有的事务中执行，此时外键检查尚未开启；子表对 `shares(id, account_id)` 的引用按表名保持有效。
- `Store.accept` 按 `(account_id, remote_id, target_id)` 冲突更新凭据引用、递增请求版本并清除错误；`findShare` 增加第三个参数 `targetId = ""`。同一分享不同目录得到不同的分享任务 ID，各自独立扫描、取消和释放。
- `shareColumns` 增加 `target_id AS targetId`；`Share` 类型带 `targetId`。界面视图不显示目录 ID。

### 3. 从目标目录开始扫描

- `scanShare` 把根目录的远程 ID 设为 `share.targetId`（整个分享时仍为空字符串），路径为空；`/drive/v1/share/detail` 已有逻辑会在目录远程 ID 非空时带上 `parent_id`，因此直接列出目标目录的内容。
- 调用 `GET /drive/v1/share` 验证访问与取得 `pass_code_token` 时，目标目录非空则同时带上 `parent_id`，与 PikPak 网页版和常见 API 实现一致。
- 目录内的子文件夹继续按原逻辑加入待扫描目录，路径从目标目录内容的相对层级开始累计；目标目录本身不加入本地相对路径。
- 目标目录扫描到的文件与分页、问题条目的处理、中断重试与旧扫描世代合并等规则全部沿用现有逻辑。

### 4. 文档

- `docs/clipboard.md` 与 `README` 说明带目录 ID 的链接从该目录递归下载其中全部内容；英文、日文译本同步更新。

## Risks / Trade-offs

- [同一分享以根链接和目录链接同时被接收时，根任务也会包含该目录] → 链接被明确视为不同任务；用户主动复制两种链接才会发生，不合并出意料之外的范围。
- [旧任务库升级需要重建 `shares` 表] → 升级前已有受保护备份；迁移在单事务内完成，失败整体回滚，`target_id` 默认空串保持原行为。
- [目录链接的分享访问接口多传 `parent_id`] → 与 PikPak 网页版请求一致；分享状态与提取码令牌仍由分享决定，假的接口测试按同一契约断言。
- [目标目录为空或 ID 不存在时的表现] → 空目录按现有空分享规则完成扫描；ID 不存在由接口返回的错误按现有扫描失败与重试规则处理。
