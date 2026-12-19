## ADDED Requirements

### Requirement: 诊断日志记录与只读查看

系统 SHALL 在前台会话运行时将生命周期事件、启动核对结果与脱敏错误细节写入状态目录下的轮转日志 `logs/runtime.log`（超限时轮转为 `logs/runtime.1.log`）。日志 MUST NOT 包含分享链接、提取码、认证令牌、签名下载地址、原始剪贴板内容、服务端原始响应正文或任意未脱敏错误消息，且写入失败 MUST NOT 中断队列执行。CLI SHALL 提供无需获取执行锁的只读 `logs` 子命令，支持输出日志路径（`--path`）或最近日志内容（`--lines <1-1000>`）。

#### Scenario: 前台运行记录脱敏错误细节
- **WHEN** 启动核对或文件转存、下载、发布发生错误（包括需要核对的异常或文件桥底层错误）
- **THEN** 系统在 `logs/runtime.log` 追加带时间戳的结构化记录，包含任务 ID、阶段与静态诊断细节，且不包含分享链接、提取码、令牌、签名 URL 或文件名

#### Scenario: 日志文件按上限轮转
- **WHEN** `logs/runtime.log` 达到大小上限并继续写入新日志
- **THEN** 系统将其轮转为 `logs/runtime.1.log` 并创建新的 `logs/runtime.log`，使本地日志体积保持有界

#### Scenario: 运行中只读查看日志
- **WHEN** 用户在界面或 `watch` 占用执行锁期间运行 `pikpak-dl-cli logs` 或 `pikpak-dl-cli logs --path`
- **THEN** 命令不等待或竞争执行锁，直接输出日志文件路径或最近日志行；日志尚未生成时提示对应路径
