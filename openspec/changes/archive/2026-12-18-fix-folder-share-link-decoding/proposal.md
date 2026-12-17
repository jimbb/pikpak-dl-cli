## Why

支持目录分享链接的第一版把链接中分享 ID 之后的路径段当成原始目录 ID 直接传给 `/drive/v1/share/detail` 的 `parent_id`。实测 PikPak 网页版生成的目录链接把目录 ID 与分享 ID 异或编码成新的路径段（多级目录是多个路径段）；直接传编码段会得到 `404 file_not_found`，扫描在有限重试后显示“扫描失败”。

## What Changes

- 解析分享链接时按 PikPak 网页版规则逐段解码路径段，取最后一层目录的目录 ID 作为目标目录；与分享 ID 等长的路径段按原始目录 ID 保留。
- 支持一个或多个目录路径段（多级目录），任一段无法解码或不合法时报告不支持的链接。
- 目标目录 ID 仍按原方案存入任务库并在扫描时作为 `parent_id`，任务身份与去重规则不变。
- 更新测试、文档与 OpenSpec 规格说明。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `clipboard-intake`：明确目录链接路径段的编码与解码规则、多级目录与不支持链接的判定。

## Impact

- `src/intake/parse.ts`（路径段解码）
- 测试：`tests/share-text.test.ts`、`tests/intake.test.ts`
- 文档：`README.md`、`docs/clipboard.md` 及英文、日文译本
- 真机验证已确认：解码后的目录 ID 可正常列出目录内容并完成转存、下载、校验与清理。
