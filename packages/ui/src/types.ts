export type {
  ApiKeyPublic,
  ApiKeyScope,
  ApprovalGrantRoot,
  ApprovalRequest,
  ApprovalStatus,
  CommandHistoryPayload,
  ConsoleAppConfig as AppConfig,
  ConsoleCatalogTool as CatalogTool,
  ConsoleCommandRecord as CommandRecord,
  ConsoleServerEntry as ServerEntry,
  ConsoleStatePayload as StatePayload,
  Decision as PolicyDecision,
  Endpoint,
  EndpointAuthConfig,
  EndpointAuthMode,
  EndpointKind,
  EndpointNaming,
  EndpointSummary,
  EndpointToolsPayload,
  EndpointTransport,
  ExposureSummary,
  GuardField,
  IngressConfig,
  IngressMode,
  IngressState,
  IngressStatus,
  LocalRelayStatus,
  LocaleCode,
  LocalePreference,
  LogEntry,
  LogLevel,
  OAuthGrantPublic,
  Operation as PolicyOperation,
  PathRoot,
  PathScope,
  PendingOAuthAuthorization,
  PluginInfo,
  PolicyConfig,
  PolicyExplain,
  PolicyExplainStep,
  PolicyMatch,
  PolicyRule,
  PolicyStat,
  PrincipalSummary,
  RelayStatus,
  RootsMode,
  RuntimeStatus,
  ServerCapabilities,
  ServerPrompt,
  ServerResource,
  ServerState,
  ServerToolDetail,
  ServerToolFilter,
  ServerTransport,
  TempStorageConfig,
  TempStorageStats,
  ThemeMode,
  ToolCallResponse,
  ToolTranslateInput,
  ToolTranslateResponse,
  TranslateProvider,
  UpstreamAuth
} from '@iss-ai/mcp-center-shared'

import type { ApprovalRequest, ConsoleAppConfig, ConsoleStatePayload, LogEntry } from '@iss-ai/mcp-center-shared'

export interface DesktopSettingsState {
  minimizeToTray: boolean
  launchAtLogin: boolean
  approvalPopup: boolean
  supportsLaunchAtLogin: boolean
}

export interface DesktopSettingsPatch {
  minimizeToTray?: boolean
  launchAtLogin?: boolean
  approvalPopup?: boolean
}

export interface DesktopBridge {
  isDesktop?: boolean
  isElectron?: boolean
  isTauri?: boolean
  platform: string
  getInfo: () => Promise<{ version: string; platform: string; serverUrl: string }>
  getPrefs?: () => Promise<DesktopSettingsState>
  setPrefs?: (patch: DesktopSettingsPatch) => Promise<DesktopSettingsState>
  openExternal: (url: string) => Promise<void>
  pickDirectory?: (defaultPath?: string) => Promise<string | null>
  pickFile?: (options?: { defaultPath?: string; extensions?: string[] }) => Promise<string | null>
  openApprovals?: () => Promise<void>
  dismissApprovalPopup?: () => Promise<void>
  resizeApprovalPopup?: (height: number) => Promise<void>
}

export function getDesktopBridge(): DesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { mcpCenterDesktop?: DesktopBridge }).mcpCenterDesktop
}

export type RuntimeEvent =
  | { type: 'snapshot'; data: ConsoleStatePayload }
  | { type: 'log'; data: LogEntry }
  | { type: 'approval'; data: ApprovalRequest }
  | { type: 'approval-resolved'; data: ApprovalRequest }
  | { type: 'config'; data: ConsoleAppConfig }
  | { type: 'status'; data?: ConsoleStatePayload['status'] }

/** 按插件名取配置；字段结构由插件自己定义。 */
export function pluginConfig<T>(config: ConsoleAppConfig | null | undefined, name: string): T | undefined {
  return config?.plugins[name] as T | undefined
}
