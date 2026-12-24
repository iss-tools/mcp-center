# `@iss-ai/mcp-center-tauri`

`mcp-center` 的轻量级桌面端封装（**Tauri v2 + Rust**），直接复用 `apps/web` 前端与 `apps/server` 本地服务，与 `apps/electron` 并存。

## 特性

- **完整复用现有前端**：通过 `src-tauri/src/bridge.js` 向 WebView 注入 `window.mcpCenterDesktop`，与 `packages/ui` 的 `DesktopBridge` 协议完全一致。
- **本地服务托管**：启动时自动探测本机 Node.js（支持 `MCP_CENTER_NODE`、PATH、Homebrew、Volta、nvm、fnm、asdf），若目标端口已有运行中的 `mcp-center` 服务则直接复用，否则后台拉起并在退出时清理。
- **后台审批悬浮窗**：Rust 端直接订阅本地 `/ws`，主窗口隐藏到托盘或失焦时自动弹出右下角置顶审批浮窗。
- **系统托盘与开机自启**：支持最小化到托盘、开机自启（`tauri-plugin-autostart`）、单实例锁（`tauri-plugin-single-instance`）、原生目录选择与外链打开。

## 环境前置

- Node.js >= 20.19 & pnpm 9
- [Rust 工具链](https://rustup.rs/)（`rustc` / `cargo`）与对应平台的 Tauri v2 系统依赖

## 常用命令

```bash
# 在仓库根目录先构建服务端与前端产物
pnpm run build

# 准备 Tauri 打包资源（server / worker / web / icons）
pnpm run build:tauri

# 启动 Tauri 桌面开发模式
pnpm run dev:tauri

# 构建多平台安装包
pnpm run dist:tauri
```
