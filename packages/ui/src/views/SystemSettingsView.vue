<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  Check,
  FolderLock,
  FolderOpen,
  Monitor,
  Moon,
  Network,
  Palette,
  Plus,
  Save,
  Server,
  Sun,
  Trash2
} from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Select, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { useTheme } from '@/composables/useTheme'
import {
  getDesktopBridge,
  pluginConfig,
  type DesktopSettingsPatch,
  type DesktopSettingsState,
  type LocaleCode,
  type PathRoot,
  type PolicyConfig,
  type RootsMode,
  type ThemeMode
} from '@/types'

export type SystemSubTab = 'general' | 'workspace' | 'network'

const props = withDefaults(
  defineProps<{
    subTab?: SystemSubTab
  }>(),
  {
    subTab: 'general'
  }
)

const emit = defineEmits<{
  'update:subTab': [value: SystemSubTab]
}>()

const center = useCenter()
const i18n = useI18n()
const theme = useTheme()
const { t } = i18n
const activeSubTab = ref<SystemSubTab>(props.subTab)

watch(
  () => props.subTab,
  (next) => {
    if (next && next !== activeSubTab.value) activeSubTab.value = next
  }
)

function selectSubTab(tab: SystemSubTab): void {
  activeSubTab.value = tab
  emit('update:subTab', tab)
}

const systemTabs = computed<{ key: SystemSubTab; label: string; icon: typeof Palette }[]>(() => [
  { key: 'general', label: t('system.tab.general'), icon: Palette },
  { key: 'workspace', label: t('system.tab.workspace'), icon: FolderLock },
  { key: 'network', label: t('system.tab.network'), icon: Network }
])
const desktop = getDesktopBridge()
const canPickDirectory = Boolean(desktop?.pickDirectory)
const hasDesktopPrefs = Boolean(desktop?.getPrefs && desktop?.setPrefs)
const desktopPrefs = ref<DesktopSettingsState | null>(null)
const desktopBusy = ref(false)

onMounted(async () => {
  if (!desktop?.getPrefs) return
  try {
    desktopPrefs.value = await desktop.getPrefs()
  } catch {
    // ignore
  }
})

async function updateDesktopSetting(patch: DesktopSettingsPatch): Promise<void> {
  if (!desktop?.setPrefs || desktopBusy.value) return
  desktopBusy.value = true
  try {
    desktopPrefs.value = await desktop.setPrefs(patch)
  } finally {
    desktopBusy.value = false
  }
}

const state = center.state
const config = computed(() => state.value?.config)
const localRelay = computed(() => state.value?.status.localRelay)

const rootModeOptions = computed<SelectOption<PathRoot['mode']>[]>(() => [
  { value: 'rw', label: t('system.rw') },
  { value: 'ro', label: t('system.ro') }
])

const rootsPolicyModeOptions = computed<{ value: RootsMode; label: string; hint: string }[]>(() => [
  { value: 'dynamic', label: t('policy.rootsMode.dynamic'), hint: t('policy.rootsMode.dynamicHint') },
  { value: 'strict', label: t('policy.rootsMode.strict'), hint: t('policy.rootsMode.strictHint') },
  { value: 'unrestricted', label: t('policy.rootsMode.unrestricted'), hint: t('policy.rootsMode.unrestrictedHint') }
])

const themeOptions = computed<{ value: ThemeMode; label: string; icon: typeof Sun }[]>(() => [
  { value: 'auto', label: t('theme.auto'), icon: Monitor },
  { value: 'light', label: t('theme.light'), icon: Sun },
  { value: 'dark', label: t('theme.dark'), icon: Moon }
])

const localeOptions = computed<SelectOption<LocaleCode>[]>(() =>
  i18n.locales.map((item) => ({
    value: item.code,
    label: `${item.flag} ${item.label}`
  }))
)

function selectTheme(mode: ThemeMode): void {
  theme.setTheme(mode)
  if (config.value) {
    void center.saveConfig({ theme: mode })
  }
}

function selectLocale(next?: LocaleCode): void {
  if (!next) return
  i18n.setLocale(next)
  if (config.value) {
    void center.saveConfig({ locale: next })
  }
}

interface SystemDraft {
  workspace: string
  roots: PathRoot[]
  rootsMode: RootsMode
  trustClientRoots: boolean
  protectSensitivePaths: boolean
  uiPort: string
  relayPort: string
  mcpTimeoutSec: string
  mcpProbeTimeoutSec: string
  relayTimeoutSec: string
  approvalTimeoutSec: string
  shellTimeoutSec: string
  maxOutputChars: string
  approvalSound: boolean
}

/**
 * 本地表单草稿：避免编辑过程中被 WebSocket 快照或主题/语言即时保存覆盖。
 */
const draft = reactive<SystemDraft>({
  workspace: '',
  roots: [],
  rootsMode: 'dynamic',
  trustClientRoots: true,
  protectSensitivePaths: true,
  uiPort: '8899',
  relayPort: '8787',
  mcpTimeoutSec: '120',
  mcpProbeTimeoutSec: '10',
  relayTimeoutSec: '150',
  approvalTimeoutSec: '120',
  shellTimeoutSec: '120',
  maxOutputChars: '32000',
  approvalSound: true
})
const dirty = ref(false)
const formError = ref('')

const isLocalRelay = computed(() => localRelay.value?.local !== false)

function parseLocalPort(url: string | undefined, fallback = 8787): number {
  if (!url) return fallback
  try {
    const parsed = new URL(url)
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80))
    return Number.isInteger(port) && port >= 1024 && port <= 65_535 ? port : fallback
  } catch {
    return fallback
  }
}

function syncDraftFromConfig(): void {
  const cfg = config.value
  if (!cfg) return
  const policyCfg = pluginConfig<PolicyConfig>(cfg, 'policy-guard')
  const policyRoots = policyCfg?.roots ?? []
  const relayPort =
    typeof localRelay.value?.port === 'number' && localRelay.value.port >= 1024 && localRelay.value.port <= 65_535
      ? localRelay.value.port
      : parseLocalPort(cfg.relayUrl, 8787)

  draft.workspace = cfg.workspace ?? ''
  draft.roots = policyRoots.map((root) => ({ path: root.path, mode: root.mode }))
  draft.rootsMode = policyCfg?.rootsMode ?? 'dynamic'
  draft.trustClientRoots = policyCfg?.trustClientRoots !== false
  draft.protectSensitivePaths = policyCfg?.protectSensitivePaths !== false
  draft.uiPort = String(cfg.uiPort ?? 8899)
  draft.relayPort = String(relayPort)
  draft.mcpTimeoutSec = String(Math.round((cfg.mcpTimeoutMs ?? 120_000) / 1000))
  draft.mcpProbeTimeoutSec = String(Math.round((cfg.mcpProbeTimeoutMs ?? 10_000) / 1000))
  draft.relayTimeoutSec = String(Math.round((cfg.relayTimeoutMs ?? 150_000) / 1000))
  draft.approvalTimeoutSec = String(Math.round((cfg.approvalTimeoutMs ?? 120_000) / 1000))
  draft.shellTimeoutSec = String(Math.round((cfg.shellTimeoutMs ?? 120_000) / 1000))
  draft.maxOutputChars = String(cfg.maxOutputChars ?? 32_000)
  draft.approvalSound = cfg.approvalSound ?? true
}

watch(
  () => [config.value, localRelay.value?.port] as const,
  ([cfg]) => {
    if (cfg && !dirty.value) syncDraftFromConfig()
  },
  { immediate: true }
)

function markDirty(): void {
  dirty.value = true
}

function normalizePath(value: string): string {
  return value.trim().replace(/[\\/]+$/, '')
}

function isDefaultWorkspace(rootPath: string): boolean {
  const current = draft.workspace
  if (!current) return false
  return normalizePath(rootPath) === normalizePath(current)
}

const hasMatchedDefaultRoot = computed(() => draft.roots.some((root) => isDefaultWorkspace(root.path)))

function setDefaultWorkspace(pathValue: string): void {
  const trimmed = pathValue.trim()
  if (trimmed) {
    draft.workspace = trimmed
    markDirty()
  }
}

function updateRootPath(index: number, nextPath: string): void {
  const root = draft.roots[index]
  if (!root) return
  const wasDefault = isDefaultWorkspace(root.path)
  root.path = nextPath
  if (wasDefault && nextPath.trim()) {
    draft.workspace = nextPath.trim()
  }
  markDirty()
}

function updateRootMode(index: number, mode: PathRoot['mode'] | undefined): void {
  const root = draft.roots[index]
  if (!root || !mode) return
  root.mode = mode
  markDirty()
}

function addRoot(): void {
  const initial = draft.workspace || config.value?.workspace || ''
  draft.roots.push({ path: initial, mode: 'rw' })
  if (draft.roots.length === 1 && initial) {
    draft.workspace = initial
  }
  markDirty()
}

function removeRoot(index: number): void {
  const removed = draft.roots[index]
  draft.roots.splice(index, 1)
  if (removed && isDefaultWorkspace(removed.path) && draft.roots[0]?.path.trim()) {
    draft.workspace = draft.roots[0].path.trim()
  }
  markDirty()
}

async function pickRootDirectory(index: number): Promise<void> {
  if (!desktop?.pickDirectory) return
  const root = draft.roots[index]
  if (!root) return
  const selected = await desktop.pickDirectory(root.path || draft.workspace)
  if (selected) updateRootPath(index, selected)
}

function addCurrentWorkspaceToRoots(): void {
  if (!draft.workspace.trim()) return
  draft.roots.unshift({ path: draft.workspace.trim(), mode: 'rw' })
  markDirty()
}

function parseIntInRange(raw: string | number, min: number, max: number): number | null {
  const text = String(raw ?? '').trim()
  if (!text || !/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null
}

function validateIntField(raw: string | number, min: number, max: number, label: string): number | null {
  const parsed = parseIntInRange(raw, min, max)
  if (parsed === null) {
    formError.value = t('system.errIntRange', { label, min, max })
    return null
  }
  return parsed
}

async function save(): Promise<void> {
  if (!config.value) return
  formError.value = ''

  if (draft.roots.some((root) => !root.path.trim())) {
    formError.value = t('system.errEmptyRoot')
    return
  }

  const uiPort = parseIntInRange(draft.uiPort, 1024, 65_535)
  if (uiPort === null) {
    formError.value = t('system.errUiPort')
    return
  }

  const relayPort = isLocalRelay.value ? parseIntInRange(draft.relayPort, 1024, 65_535) : null
  if (isLocalRelay.value && relayPort === null) {
    formError.value = t('system.errRelayPort')
    return
  }

  if (isLocalRelay.value && uiPort === relayPort) {
    formError.value = t('system.errPortConflict')
    return
  }

  const mcpTimeoutSec = validateIntField(draft.mcpTimeoutSec, 1, 600, t('system.mcpTimeoutLabel'))
  if (mcpTimeoutSec === null) return
  const mcpProbeTimeoutSec = validateIntField(draft.mcpProbeTimeoutSec, 1, 120, t('system.probeTimeoutLabel'))
  if (mcpProbeTimeoutSec === null) return
  const relayTimeoutSec = validateIntField(draft.relayTimeoutSec, 5, 600, t('system.relayTimeoutLabel'))
  if (relayTimeoutSec === null) return
  const approvalTimeoutSec = validateIntField(draft.approvalTimeoutSec, 5, 600, t('system.approvalTimeoutLabel'))
  if (approvalTimeoutSec === null) return
  const shellTimeoutSec = validateIntField(draft.shellTimeoutSec, 5, 600, t('system.shellTimeoutLabel'))
  if (shellTimeoutSec === null) return
  const maxOutputChars = validateIntField(draft.maxOutputChars, 2000, 200_000, t('system.maxOutputLabel'))
  if (maxOutputChars === null) return

  const cleanedRoots = draft.roots.map((root) => ({ path: root.path.trim(), mode: root.mode }))
  const nextWorkspace = (
    hasMatchedDefaultRoot.value ? draft.workspace : cleanedRoots[0]?.path || draft.workspace
  ).trim()

  const patch: Record<string, unknown> = {
    workspace: nextWorkspace,
    uiPort,
    locale: i18n.preference.value,
    theme: theme.preference.value,
    approvalSound: draft.approvalSound,
    approvalTimeoutMs: approvalTimeoutSec * 1000,
    shellTimeoutMs: shellTimeoutSec * 1000,
    mcpTimeoutMs: mcpTimeoutSec * 1000,
    mcpProbeTimeoutMs: mcpProbeTimeoutSec * 1000,
    relayTimeoutMs: relayTimeoutSec * 1000,
    maxOutputChars,
    plugins: {
      'policy-guard': {
        roots: cleanedRoots,
        rootsMode: draft.rootsMode,
        trustClientRoots: draft.trustClientRoots,
        protectSensitivePaths: draft.protectSensitivePaths
      }
    }
  }

  if (isLocalRelay.value && relayPort !== null) {
    const nextRelayUrl = `http://127.0.0.1:${relayPort}`
    if (nextRelayUrl !== config.value.relayUrl) {
      patch.relayUrl = nextRelayUrl
    }
  }

  const saved = await center.saveConfig(patch)
  if (saved) {
    dirty.value = false
    syncDraftFromConfig()
  }
}
</script>

<template>
  <div v-if="!config" class="space-y-4">
    <Card class="p-8 text-sm text-muted-foreground">{{ t('system.loading') }}</Card>
  </div>

  <div v-else class="space-y-5">
    <div class="inline-flex flex-wrap gap-1 rounded-lg border bg-card p-1">
      <button
        v-for="item in systemTabs"
        :key="item.key"
        type="button"
        class="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
        :class="
          activeSubTab === item.key
            ? 'bg-primary text-primary-foreground shadow-sm'
            : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
        "
        @click="selectSubTab(item.key)"
      >
        <component :is="item.icon" class="h-3.5 w-3.5" />
        {{ item.label }}
      </button>
    </div>

    <Card v-if="activeSubTab === 'general'" class="overflow-hidden">
      <div class="flex items-start gap-3 border-b p-5">
        <div
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
        >
          <Palette class="h-4 w-4" />
        </div>
        <div>
          <h2 class="text-sm font-semibold">{{ t('system.appearanceTitle') }}</h2>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('system.appearanceDesc') }}</p>
        </div>
      </div>

      <div class="divide-y">
        <div class="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div class="min-w-0">
            <span class="text-xs font-medium text-foreground">{{ t('theme.label') }}</span>
            <span class="mt-1 block text-[11px] text-muted-foreground">{{ t('theme.desc') }}</span>
          </div>
          <div class="inline-grid shrink-0 grid-cols-3 gap-1 rounded-lg bg-secondary p-1 sm:w-auto">
            <button
              v-for="item in themeOptions"
              :key="item.value"
              type="button"
              class="flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
              :class="
                theme.preference.value === item.value
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              "
              @click="selectTheme(item.value)"
            >
              <component :is="item.icon" class="h-3.5 w-3.5" />
              {{ item.label }}
            </button>
          </div>
        </div>

        <div class="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div class="min-w-0">
            <span class="text-xs font-medium text-foreground">{{ t('lang.label') }}</span>
            <span class="mt-1 block text-[11px] text-muted-foreground">{{ t('lang.desc') }}</span>
          </div>
          <div class="w-full shrink-0 sm:w-56">
            <Select
              :model-value="i18n.locale.value"
              :options="localeOptions"
              @update:model-value="selectLocale($event)"
            />
          </div>
        </div>
      </div>
    </Card>

    <Card v-if="activeSubTab === 'general' && hasDesktopPrefs && desktopPrefs" class="overflow-hidden">
      <div class="flex items-start gap-3 border-b p-5">
        <div
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
        >
          <Monitor class="h-4 w-4" />
        </div>
        <div>
          <h2 class="text-sm font-semibold">{{ t('system.desktopTitle') }}</h2>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('system.desktopDesc') }}</p>
        </div>
      </div>

      <div class="divide-y">
        <div class="flex items-center justify-between gap-4 p-5">
          <div class="min-w-0">
            <span class="text-xs font-medium text-foreground">{{ t('system.desktopMinimizeToTray') }}</span>
            <span class="mt-1 block text-[11px] text-muted-foreground">{{
              t('system.desktopMinimizeToTrayHint')
            }}</span>
          </div>
          <Switch
            :model-value="desktopPrefs.minimizeToTray"
            :disabled="desktopBusy"
            @update:model-value="(val: boolean) => updateDesktopSetting({ minimizeToTray: val })"
          />
        </div>

        <div class="flex items-center justify-between gap-4 p-5">
          <div class="min-w-0">
            <span class="text-xs font-medium text-foreground">{{ t('system.desktopApprovalPopup') }}</span>
            <span class="mt-1 block text-[11px] text-muted-foreground">{{ t('system.desktopApprovalPopupHint') }}</span>
          </div>
          <Switch
            :model-value="desktopPrefs.approvalPopup"
            :disabled="desktopBusy"
            @update:model-value="(val: boolean) => updateDesktopSetting({ approvalPopup: val })"
          />
        </div>

        <div v-if="desktopPrefs.supportsLaunchAtLogin" class="flex items-center justify-between gap-4 p-5">
          <div class="min-w-0">
            <span class="text-xs font-medium text-foreground">{{ t('system.desktopLaunchAtLogin') }}</span>
            <span class="mt-1 block text-[11px] text-muted-foreground">{{ t('system.desktopLaunchAtLoginHint') }}</span>
          </div>
          <Switch
            :model-value="desktopPrefs.launchAtLogin"
            :disabled="desktopBusy"
            @update:model-value="(val: boolean) => updateDesktopSetting({ launchAtLogin: val })"
          />
        </div>
      </div>
    </Card>

    <Card v-if="activeSubTab === 'workspace'" class="overflow-hidden">
      <div class="border-b p-5">
        <h2 class="text-sm font-semibold">{{ t('policy.rootsModeLabel') }}</h2>
        <p class="mt-1 text-xs text-muted-foreground">
          {{ rootsPolicyModeOptions.find((item) => item.value === draft.rootsMode)?.hint }}
        </p>
      </div>
      <div class="space-y-4 p-5">
        <div class="grid gap-2 sm:grid-cols-3">
          <button
            v-for="item in rootsPolicyModeOptions"
            :key="item.value"
            type="button"
            class="rounded-lg border p-3 text-left transition-colors"
            :class="
              draft.rootsMode === item.value
                ? 'border-primary bg-primary/5 text-foreground'
                : 'hover:bg-secondary/40 text-muted-foreground'
            "
            @click="
              () => {
                draft.rootsMode = item.value
                markDirty()
              }
            "
          >
            <p class="text-xs font-semibold text-foreground">{{ item.label }}</p>
            <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">{{ item.hint }}</p>
          </button>
        </div>
        <div class="divide-y rounded-lg border">
          <div v-if="draft.rootsMode === 'dynamic'" class="flex items-center justify-between gap-4 px-4 py-3">
            <div class="min-w-0">
              <p class="text-xs font-medium">{{ t('policy.trustClientRoots') }}</p>
              <p class="mt-0.5 text-[11px] text-muted-foreground">{{ t('policy.trustClientRootsHint') }}</p>
            </div>
            <Switch
              :model-value="draft.trustClientRoots"
              @update:model-value="
                (val: boolean) => {
                  draft.trustClientRoots = val
                  markDirty()
                }
              "
            />
          </div>
          <div class="flex items-center justify-between gap-4 px-4 py-3">
            <div class="min-w-0">
              <p class="text-xs font-medium">{{ t('policy.protectSensitivePaths') }}</p>
              <p class="mt-0.5 text-[11px] text-muted-foreground">{{ t('policy.protectSensitivePathsHint') }}</p>
            </div>
            <Switch
              :model-value="draft.protectSensitivePaths"
              @update:model-value="
                (val: boolean) => {
                  draft.protectSensitivePaths = val
                  markDirty()
                }
              "
            />
          </div>
        </div>
      </div>
    </Card>

    <Card v-if="activeSubTab === 'workspace'" class="overflow-hidden">
      <div class="flex flex-wrap items-center justify-between gap-3 border-b p-5">
        <div>
          <h2 class="text-sm font-semibold">{{ t('system.workspaceTitle', { count: draft.roots.length }) }}</h2>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('system.workspaceDesc') }}</p>
        </div>
        <Button variant="outline" size="sm" @click="addRoot">
          <Plus class="h-3.5 w-3.5" />
          {{ t('system.addDir') }}
        </Button>
      </div>

      <div class="p-5">
        <div
          v-if="!hasMatchedDefaultRoot && draft.workspace"
          class="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900"
        >
          <span class="min-w-0 break-all">
            {{ t('system.defaultNotInRoots', { path: draft.workspace }) }}
          </span>
          <Button variant="outline" size="sm" class="h-7 bg-white text-[11px]" @click="addCurrentWorkspaceToRoots">
            {{ t('system.addToRoots') }}
          </Button>
        </div>

        <div class="divide-y rounded-lg border">
          <div
            v-for="(root, index) in draft.roots"
            :key="index"
            class="grid gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_140px_auto_auto] sm:items-center"
          >
            <div class="flex items-center gap-2">
              <div class="hidden rounded-lg border bg-secondary/50 p-2 text-muted-foreground sm:block">
                <FolderLock class="h-3.5 w-3.5" />
              </div>
              <input
                :value="root.path"
                class="field mono min-w-0 flex-1 text-xs"
                placeholder="/Users/you/project"
                @input="updateRootPath(index, ($event.target as HTMLInputElement).value)"
              />
              <Button
                v-if="canPickDirectory"
                variant="outline"
                size="sm"
                :title="t('system.pickDir')"
                @click="pickRootDirectory(index)"
              >
                <FolderOpen class="h-3.5 w-3.5" />
              </Button>
            </div>
            <Select
              :model-value="root.mode"
              :options="rootModeOptions"
              @update:model-value="updateRootMode(index, $event)"
            />
            <Button
              v-if="isDefaultWorkspace(root.path)"
              variant="outline"
              size="sm"
              class="justify-self-start border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-50"
              disabled
            >
              <Check class="h-3.5 w-3.5" />
              {{ t('system.defaultWorkspace') }}
            </Button>
            <Button
              v-else
              variant="outline"
              size="sm"
              class="justify-self-start"
              :disabled="!root.path.trim()"
              @click="setDefaultWorkspace(root.path)"
            >
              {{ t('system.setDefault') }}
            </Button>
            <Button variant="outline" size="sm" class="justify-self-start text-rose-600" @click="removeRoot(index)">
              <Trash2 class="h-3.5 w-3.5" />
              {{ t('system.remove') }}
            </Button>
          </div>
          <p v-if="draft.roots.length === 0" class="px-4 py-8 text-center text-xs text-muted-foreground">
            {{ t('system.emptyRoots') }}
          </p>
        </div>
      </div>
    </Card>

    <Card v-if="activeSubTab === 'network'" class="overflow-hidden">
      <div class="flex items-start gap-3 border-b p-5">
        <div
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
        >
          <Network class="h-4 w-4" />
        </div>
        <div>
          <h2 class="text-sm font-semibold">{{ t('system.portsTitle') }}</h2>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('system.portsDesc') }}</p>
        </div>
      </div>

      <div class="grid gap-5 p-5 lg:grid-cols-2">
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('system.uiPortLabel') }}</span>
          <input
            v-model="draft.uiPort"
            type="number"
            min="1024"
            max="65535"
            class="field mono mt-2"
            @input="markDirty"
          />
          <span class="mt-1.5 block text-[11px] text-muted-foreground">
            {{ t('system.uiPortHint', { port: draft.uiPort || config.uiPort }) }}
          </span>
        </label>

        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('system.relayPortLabel') }}</span>
          <input
            v-model="draft.relayPort"
            type="number"
            min="1024"
            max="65535"
            class="field mono mt-2"
            :disabled="!isLocalRelay"
            @input="markDirty"
          />
          <span v-if="isLocalRelay" class="mt-1.5 block text-[11px] text-muted-foreground">
            {{ t('system.relayPortHint', { port: draft.relayPort || 8787 }) }}
          </span>
          <span v-else class="mt-1.5 block text-[11px] text-amber-700">
            {{ t('system.relayPortRemoteHint', { url: config.relayUrl }) }}
          </span>
        </label>
      </div>
    </Card>

    <Card v-if="activeSubTab === 'network'" class="overflow-hidden">
      <div class="border-b p-5">
        <h2 class="text-sm font-semibold">{{ t('system.timeoutTitle') }}</h2>
        <p class="mt-1 text-xs text-muted-foreground">{{ t('system.timeoutDesc') }}</p>
      </div>

      <div class="grid gap-5 p-5 lg:grid-cols-2">
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('system.mcpTimeoutLabel') }}</span>
          <input v-model="draft.mcpTimeoutSec" type="number" min="1" max="600" class="field mt-2" @input="markDirty" />
          <span class="mt-1.5 block text-[11px] text-muted-foreground">{{ t('system.mcpTimeoutHint') }}</span>
        </label>
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('system.probeTimeoutLabel') }}</span>
          <input
            v-model="draft.mcpProbeTimeoutSec"
            type="number"
            min="1"
            max="120"
            class="field mt-2"
            @input="markDirty"
          />
          <span class="mt-1.5 block text-[11px] text-muted-foreground">{{ t('system.probeTimeoutHint') }}</span>
        </label>
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('system.relayTimeoutLabel') }}</span>
          <input
            v-model="draft.relayTimeoutSec"
            type="number"
            min="5"
            max="600"
            class="field mt-2"
            @input="markDirty"
          />
          <span class="mt-1.5 block text-[11px] text-muted-foreground">{{ t('system.relayTimeoutHint') }}</span>
        </label>
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('system.approvalTimeoutLabel') }}</span>
          <input
            v-model="draft.approvalTimeoutSec"
            type="number"
            min="5"
            max="600"
            class="field mt-2"
            @input="markDirty"
          />
          <span class="mt-1.5 block text-[11px] text-muted-foreground">{{ t('system.approvalTimeoutHint') }}</span>
        </label>
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('system.shellTimeoutLabel') }}</span>
          <input
            v-model="draft.shellTimeoutSec"
            type="number"
            min="5"
            max="600"
            class="field mt-2"
            @input="markDirty"
          />
          <span class="mt-1.5 block text-[11px] text-muted-foreground">{{ t('system.shellTimeoutHint') }}</span>
        </label>
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('system.maxOutputLabel') }}</span>
          <input
            v-model="draft.maxOutputChars"
            type="number"
            min="2000"
            max="200000"
            class="field mt-2"
            @input="markDirty"
          />
          <span class="mt-1.5 block text-[11px] text-muted-foreground">{{ t('system.maxOutputHint') }}</span>
        </label>
        <div class="flex items-center justify-between rounded-lg border px-4 py-3 lg:col-span-2">
          <div>
            <p class="text-xs font-medium">{{ t('system.approvalSoundLabel') }}</p>
            <p class="text-[11px] text-muted-foreground">{{ t('system.approvalSoundHint') }}</p>
          </div>
          <Switch
            :model-value="draft.approvalSound"
            @update:model-value="
              (val: boolean) => {
                draft.approvalSound = val
                markDirty()
              }
            "
          />
        </div>
      </div>
    </Card>

    <Card v-if="activeSubTab === 'network'" class="overflow-hidden">
      <div class="flex items-start gap-3 border-b p-5">
        <div
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
        >
          <Server class="h-4 w-4" />
        </div>
        <div>
          <h2 class="text-sm font-semibold">{{ t('system.localInfoTitle') }}</h2>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('system.localInfoDesc') }}</p>
        </div>
      </div>
      <div class="grid gap-3 p-5 text-xs sm:grid-cols-3">
        <div class="rounded-lg border p-3">
          <p class="font-medium">{{ t('system.localConsole') }}</p>
          <code class="mono mt-1 block break-all text-[11px] text-muted-foreground">{{ state?.status.localApi }}</code>
        </div>
        <div class="rounded-lg border p-3">
          <p class="font-medium">{{ t('system.localRelay') }}</p>
          <code class="mono mt-1 block break-all text-[11px] text-muted-foreground">{{ localRelay?.url }}</code>
        </div>
        <div class="rounded-lg border p-3">
          <p class="font-medium">{{ t('system.configFile') }}</p>
          <code class="mono mt-1 block break-all text-[11px] text-muted-foreground">{{
            state?.status.configPath
          }}</code>
        </div>
      </div>
    </Card>

    <p v-if="formError" class="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
      {{ formError }}
    </p>

    <div
      v-if="activeSubTab !== 'general'"
      class="flex items-center justify-between rounded-xl border bg-card px-4 py-3"
    >
      <p class="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Check class="h-3.5 w-3.5 text-emerald-600" />
        {{ t('system.saveHint') }}
      </p>
      <Button size="sm" :disabled="center.busy.value" @click="save">
        <Save class="h-3.5 w-3.5" />
        {{ t('system.saveButton') }}
      </Button>
    </div>
  </div>
</template>
