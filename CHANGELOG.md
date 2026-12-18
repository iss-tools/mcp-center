# 更新日志

本文件由 `release-it` 依据提交记录自动生成，请勿手改。


## [0.2.2](https://github.com/iss-tools/mcp-center/compare/v0.2.1...v0.2.2) (2026-12-18)

### 新功能

* expand built-in mcps, add per-tool toggles, migrate web to unocss, and add external /api/v1 with open api ui ([c12bf0e](https://github.com/iss-tools/mcp-center/commit/c12bf0e151c32e05788506228b09a62aaed138d8))
* redesign console navigation, add mcp connectivity probe, and isolate quick tunnel config ([9d32f7d](https://github.com/iss-tools/mcp-center/commit/9d32f7de953bf6691ae83d5cef44fcc78b163637))

### 重构

* **repo:** add sdk, client, ui packages, typed stores, and remove legacy compatibility ([6ae673f](https://github.com/iss-tools/mcp-center/commit/6ae673f21ec375c176e6e477b40c311e8309d18d))
* **repo:** standardize mcps, slim package boundaries, split large modules, and reorganize scripts ([a7451f4](https://github.com/iss-tools/mcp-center/commit/a7451f4b227874a3ce2014bc385e3f37036199d0))

## [0.2.1](https://github.com/iss-tools/mcp-center/compare/v0.2.0...v0.2.1) (2026-12-13)

### 问题修复

* **electron:** set executableName and author for Linux AppImage/deb packaging ([f690c9f](https://github.com/iss-tools/mcp-center/commit/f690c9f1d1144f5ccc4747caf656b58f68fb6cd0))

## 0.2.0 (2026-12-13)

### 新功能

* **core:** show tool arguments in approvals and arguments/results in logs ([f9d9d58](https://github.com/iss-tools/mcp-center/commit/f9d9d58afb94fd4fba72fc6c153610ed53df1693))
* **repo:** initialize MCP Center monorepo ([07dca32](https://github.com/iss-tools/mcp-center/commit/07dca3247a846ed556b2c19dbf875f0fc90ff2d1))

### 问题修复

* **electron:** use template PNG icons for macOS menu bar tray ([cc418c6](https://github.com/iss-tools/mcp-center/commit/cc418c6470d6342f60621e4ba6c81ab5e0624aa1))
* **web:** prevent duplicate approval popups and sound notifications ([8d2a06d](https://github.com/iss-tools/mcp-center/commit/8d2a06d32a82fa833fc1be31169d89ee82128c89))
