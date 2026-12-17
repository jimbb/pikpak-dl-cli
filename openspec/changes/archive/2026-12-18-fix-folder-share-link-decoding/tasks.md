## 1. 解析

- [x] 1.1 `parse.ts`：按网页版规则解码分享链接中分享 ID 之后的路径段，取最后一层目录 ID；与分享 ID 等长的段按原始目录 ID 处理。
- [x] 1.2 `parse.ts`：支持一个或多个路径段；任一段无法解码或不合法时报告 `unsupported_link`。

## 2. 测试

- [x] 2.1 `tests/share-text.test.ts`：编码目录段、多级目录、原始目录 ID、重复/矛盾提取码与非法段。
- [x] 2.2 `tests/intake.test.ts`：编码目录链接的独立任务、重复复制合并与部分失败重试。

## 3. 验证与收尾

- [x] 3.1 真实接口验证：解码后的目录 ID 能列出目录内容，并完成扫描、转存、下载、校验与云端副本释放。
- [x] 3.2 更新 README 与 `docs/clipboard.md` 及英文、日文译本。
- [x] 3.3 运行类型检查、测试与 `openspec validate fix-folder-share-link-decoding --strict`。
- [x] 3.4 归档变更。
