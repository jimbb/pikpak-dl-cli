## MODIFIED Requirements

### Requirement: 状态查看和显式重试

系统 SHALL 提供帮助、账号状态、任务及文件状态查看、失败项重试和未完成任务取消入口，并显示可操作的错误原因。输出 SHALL 能区分扫描、转存、下载、校验、完成、部分失败、已取消、等待空间和等待授权；日志 SHALL 遵守凭据披露边界。配置子命令 SHALL 支持 `config --existing <rename|skip-size|skip-checksum>` 保存已有同名文件的处理模式，并拒绝其他取值。

#### Scenario: 查看部分失败任务
- **WHEN** 用户查询任务状态
- **THEN** 系统显示完成及失败文件数、当前等待原因与后续操作入口，不只返回一个笼统失败状态

#### Scenario: 取消命令不清理文件
- **WHEN** 用户停止监听后对分享或文件任务执行 `cancel`
- **THEN** 系统显示已取消的工作范围和保留的资源，已完成成果保持完成，未完成工作不再调度；可以通过显式 `retry` 恢复

#### Scenario: 配置已有同名文件处理模式
- **WHEN** 用户运行 `config --existing skip-checksum`
- **THEN** 系统保存该模式并输出确认；无效取值被拒绝且原值保持不变
