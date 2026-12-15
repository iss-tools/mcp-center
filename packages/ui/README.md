# `@iss-ai/mcp-center-ui`

Embeddable Vue 3 + UnoCSS + Reka UI console library for MCP Center. Self-contained with 16 lazy-loaded locales, System/Light/Dark theming, custom persistence adapters, and pluggable HTTP/WebSocket transport.

## Usage

```vue
<script setup lang="ts">
import '@iss-ai/mcp-center-ui/style.css'
import { McpCenterProvider, McpConsole } from '@iss-ai/mcp-center-ui'
</script>

<template>
  <McpCenterProvider
    base-url="/mcp-proxy"
    :get-headers="() => ({ Authorization: 'Bearer <token>' })"
    locale="zh-CN"
    theme="auto"
  >
    <McpConsole />
  </McpCenterProvider>
</template>
```

## Customization

- **Transport & Endpoints**: Configure `baseUrl`, `wsUrl`, `getHeaders`, `onUnauthorized`, `endpoints`, `resolvePath`, or pass custom `api` (`CenterApi`) and `realtime` (`CenterRealtimeClient`) implementations.
- **i18n & Theme Persistence**: Pass `locale`, `messages`, `theme`, `syncTheme`, `syncLocale`, and sync or async `StorageAdapter` implementations via `themeStorage` / `localeStorage`.
- **Views & Components**: Mount the full `<McpConsole />` or individual views (`OverviewView`, `McpView`, `GroupsView`, `ToolsView`, `OpenApiView`, `PluginView`, `ApprovalsView`, `LogsView`, `SettingsView`, `SystemSettingsView`).
