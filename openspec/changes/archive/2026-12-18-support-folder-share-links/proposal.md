## Why

PikPak 分享链接除了指向整个分享的 `https://mypikpak.com/s/<分享ID>`，还可能是浏览分享中某个目录时复制的 `https://mypikpak.com/s/<分享ID>/<目录ID>`。当前解析把带第二段的链接当作不支持的链接拒绝，用户复制这种目录链接时不会创建任何任务，无法只下载该目录中的内容。

## What Changes

- 解析带目标目录的分享链接，把目标目录 ID 作为分享任务身份的一部分持久化；同一分享指向不同目录的链接是不同任务，重复复制同一链接仍合并到原任务并触发增量扫描。
- 扫描从目标目录开始，把该目录当作起点递归枚举其中的全部文件与子目录；指向整个分享的链接仍从分享根开始。
- 任务库结构升级到版本 6：`shares` 表增加目标目录列，唯一约束改为“账号、分享、目标目录”。
- 文档说明目录链接的识别与下载范围，补充英文与日文译本。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `clipboard-intake`：受支持的分享链接包含指向分享中某个目录的形式；去重与部分失败重试按“分享与目标目录”区分任务。
- `share-downloads`：指向目录的分享链接只枚举该目录及其子目录，本地相对路径以该目录内容为起点。

## Impact

- `src/intake/parse.ts`、`src/intake/receiver.ts`（目录链接解析、任务身份与去重）
- `src/auth/share-access.ts`（按目标目录查找已有分享的访问资料）
- `src/state/schema.ts`、`src/state/store.ts`（结构版本 6 与从版本 5 的迁移）
- `src/pikpak/shares.ts`（从目标目录开始扫描）
- 测试：`tests/share-text.test.ts`、`tests/intake.test.ts`、`tests/shares.test.ts`、`tests/state.test.ts`、`tests/share-access.test.ts`
- 文档：`README.md`、`docs/clipboard.md` 及英文、日文译本
