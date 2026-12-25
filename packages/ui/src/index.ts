import './style.css'
import 'virtual:uno.css'

export { default as McpCenterProvider } from './components/McpCenterProvider.vue'
export { default as McpConsole, type ConsoleTabKey } from './components/McpConsole.vue'
export { default as AccessGuide } from './components/AccessGuide.vue'
export { default as ApprovalPopupStack } from './components/ApprovalPopupStack.vue'
export { default as ApiEndpointsCard } from './components/api/ApiEndpointsCard.vue'
export { default as EndpointIntegrationCard } from './components/api/EndpointIntegrationCard.vue'

export { default as OverviewView } from './views/OverviewView.vue'
export { default as CapabilitiesView, type CapabilitiesSubTab } from './views/CapabilitiesView.vue'
export { default as SecurityView, type SecuritySubTab } from './views/SecurityView.vue'
export { default as ConnectView, type ConnectSubTab } from './views/ConnectView.vue'
export { default as AuthCredentialsView } from './views/AuthCredentialsView.vue'
export { default as McpView } from './views/McpView.vue'
export { default as GroupsView } from './views/GroupsView.vue'
export { default as ToolsView } from './views/ToolsView.vue'
export { default as OpenApiView } from './views/OpenApiView.vue'
export { default as PluginView } from './views/PluginView.vue'
export { default as ApprovalsView } from './views/ApprovalsView.vue'
export { default as LogsView } from './views/LogsView.vue'
export { default as SettingsView } from './views/SettingsView.vue'
export { default as SystemSettingsView, type SystemSubTab } from './views/SystemSettingsView.vue'

export { Button, buttonVariants } from './components/ui/button'
export { Card } from './components/ui/card'
export { default as Modal } from './components/ui/modal/Modal.vue'
export { default as Select, type SelectOption } from './components/ui/select/Select.vue'
export { default as Switch } from './components/ui/switch/Switch.vue'

export {
  CENTER_CLIENT_KEY,
  createCenterClient,
  getDefaultCenterClient,
  useCenter,
  type CenterClient,
  type CenterClientOptions
} from './composables/useCenter'
export {
  configureI18n,
  setLocaleMessages,
  useI18n,
  type I18nConfigOptions,
  type LocaleMessageOverrides,
  type LocaleStorageAdapter
} from './composables/useI18n'
export { configureTheme, useTheme, type ThemeConfigOptions, type ThemeStorageAdapter } from './composables/useTheme'
export {
  API_BASE,
  DEFAULT_API_ENDPOINTS,
  McpCenterApiError,
  centerApi,
  createCenterApi,
  createWebSocketRealtimeClient,
  normalizeBaseUrl,
  request,
  resolveWebSocketUrl,
  type ApiKeyCreateInput,
  type ApiKeyUpdateInput,
  type CenterApi,
  type CenterApiEndpoints,
  type CenterApiOptions,
  type CenterOkResponse,
  type CenterRealtimeClient,
  type CenterRealtimeEvent,
  type McpCenterApiErrorOptions,
  type PolicyEvaluateInput,
  type SaveConfigResponse,
  type ToolCallInput,
  type WebSocketRealtimeOptions
} from './lib/api'
export { isPromiseLike, type StorageAdapter } from './lib/storage'
export { loadLocaleMessages, type MessageKey } from './i18n/messages'
export { mcpCenterUiPreset } from './preset'
export * from './types'
