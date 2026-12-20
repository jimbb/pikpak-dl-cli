## Context

2026-12-20 对官方 PikPak CLI v0.7.0（`https://download.mypikpak.com/cli/release/v0.7.0/pikpak_linux_amd64`）做了实机帮助输出与符号表检查：
- `pikpak download --help`：`--parallel int` 范围 `1-8`，默认 `8`（≥16 MB 分段），不区分免费与会员。
- 二进制符号表 `gitlab.pikcloud.net/server/pikpak-cli/cmd` 仅包含 `downloadFile`/`downloadParts`/`downloadParallel` 等常规下载函数，无任何按 VIP/免费等级门控下载并发的逻辑；`vipItemJSON` 仅用于账号信息展示，`configureQuotaWarnings` 仅用于服务端容量/流量配额提示。

## Goals / Non-Goals

**Goals:**
- 允许免费与未知等级账号直接使用 1–5 的 `max_active_files` 配置值。
- 保留账号页和 `status` 中的只读会员信息查询，以及显式注入 `tier.cap`（如单测或自定义上限）时的生效逻辑。

**Non-Goals:**
- 不改变 `MAX_ACTIVE_FILES = 5` 或 `DEFAULT_ACTIVE_FILES = 1`。
- 不移除 `AccountTier`、`/drive/v1/privilege/vip` 只读查询或账号页会员展示。

## Decisions

### 决策 1：`tierCap` 统一返回 `MAX_ACTIVE_FILES`
- `src/pikpak/tier.ts` 中 `tierCap(_tier: Tier)` 统一返回 `MAX_ACTIVE_FILES`（5），不再对 `free` / `unknown` 返回 1。
- `Engine.capacity()` 在未提供 `options.tier` 时退回 `MAX_ACTIVE_FILES`，提供 `options.tier` 时仍遵守 `Math.min(configured, tier.cap)`，兼容既有单测显式注入 `cap: 1` 的场景。
- 免费账号并发受限于真实云盘空间（约 6 GB）与服务端限流：结合 0.16.0 的「交付后自动释放云端副本」和已有 `ConnectionGate` 429/403 自动降并发，可安全并行下载多个中小文件。

## Risks / Trade-offs

- [免费账号开高并发更易触发 429 或占满 6 GB 云盘] → 已有 `SpaceManager` 空间等待与 `ConnectionGate` 限流降速兜底，用户也可随时在设置页调回 1–2，或开启自动释放云端副本。
