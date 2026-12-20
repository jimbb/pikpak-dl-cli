## Context

`MAX_ACTIVE_FILES` 是全局唯一的同时下载文件数上限来源，`tierCap`、设置页边界检查、CLI 校验与引擎容量均读取它。

## Goals / Non-Goals

- **Goals**: 将所有账号等级（含免费与未知等级）的同时下载文件数上限从 5 提升至 8，与官方 PikPak CLI 的 8 并发一致。
- **Non-Goals**: 不更改默认配置（仍为 1），不取消云盘空间预检或 429/403 限流退避。

## Decisions

### 决策 1：统一上限为 8，所有账号等级生效

- `MAX_ACTIVE_FILES = 8`，`parseActiveFiles` 校验 `/^[1-8]$/`，非法值（0、9、小数、非数字）仍拒绝并保留原值。
- `tierCap(_tier)` 返回 `MAX_ACTIVE_FILES`（8），`Engine.capacity()` 在免费、会员与未知等级下均允许 1–8 同时下载。
- 三语 CLI 帮助把 `config --files <1-5>` 更新为 `config --files <1-8>`；设置页继续动态渲染 `1–${MAX_ACTIVE_FILES}`。
