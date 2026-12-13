<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  FlaskConical,
  FolderLock,
  Layers,
  Pencil,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Trash2
} from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { UiSelect, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { localizedServerName } from '@/lib/i18n-entities'
import { POLICY_PRESETS, presetStatus, togglePreset, type PolicyPreset } from '@/lib/policy-presets'
import {
  pluginConfig,
  type GuardField,
  type PathScope,
  type PolicyConfig,
  type PolicyDecision,
  type PolicyExplain,
  type PolicyRule,
  type ServerTransport
} from '@/types'
import PolicyRuleForm from './PolicyRuleForm.vue'

const center = useCenter()
const { t } = useI18n()
const state = center.state
const notice = ref('')
const emit = defineEmits<{ navigate: [tab: string] }>()

function clonePolicy(source: PolicyConfig): PolicyConfig {
  return {
    version: source.version,
    enabled: source.enabled,
    defaultDecision: source.defaultDecision,
    rules: source.rules.map((rule) => ({
      ...rule,
      match: {
        ...rule.match,
        ...(rule.match.mcp ? { mcp: [...rule.match.mcp] } : {}),
        ...(rule.match.tool ? { tool: [...rule.match.tool] } : {}),
        ...(rule.match.operation ? { operation: [...rule.match.operation] } : {})
      }
    })),
    roots: source.roots.map((root) => ({ ...root })),
    outsideRoots: source.outsideRoots,
    enforceReadOnlyRoots: source.enforceReadOnlyRoots
  }
}

const sourcePolicy = computed(() => pluginConfig<PolicyConfig>(state.value?.config, 'policy-guard'))
const policy = ref<PolicyConfig | null>(null)
watch(
  sourcePolicy,
  (next) => {
    if (next && !policy.value) {
      policy.value = clonePolicy(next)
    }
  },
  { immediate: true }
)

const plugin = computed(() => center.plugins.value.find((item) => item.name === 'policy-guard'))
const rules = computed(() => policy.value?.rules ?? [])
const servers = computed(() => center.servers.value)
const serverMap = computed(() => new Map(servers.value.map((item) => [item.id, item])))
const stats = ref<Record<string, number>>({})

interface FormFields {
  mcp: boolean
  tool: boolean
  operation: boolean
  command: boolean
  path: boolean
}

interface RuleView {
  rule: PolicyRule
  head: string
  rest: string
}

interface RuleGroup {
  key: string
  title: string
  subtitle: string
  transport?: ServerTransport
  missing: boolean
  rules: PolicyRule[]
  visibleRules: RuleView[]
  allowedCount: number
  hits: number
  fields: FormFields
  mcpIds: string[]
  hint?: string
}

const decisionLabel = computed<Record<PolicyDecision, string>>(() => ({
  allow: t('common.allow'),
  ask: t('common.ask'),
  deny: t('common.deny')
}))
const operationLabel = computed(() => ({
  read: t('common.opShort.read'),
  write: t('common.opShort.write'),
  delete: t('common.opShort.delete'),
  execute: t('common.opShort.execute')
}))
const pathLabel = computed<Record<PathScope, string>>(() => ({
  inside: t('policy.path.inside'),
  outside: t('policy.path.outside'),
  readonly: t('policy.path.readonly')
}))
const decisionWeight: Record<PolicyDecision, number> = { deny: 0, ask: 1, allow: 2 }

function guardOf(id: string): GuardField[] | null {
  const server = serverMap.value.get(id)
  if (!server) return null
  if (server.transport !== 'builtin') return []
  return server.capabilities?.guard ?? ['operation', 'command', 'path']
}

function fieldsOf(guard: GuardField[] | null, showMcp: boolean): FormFields {
  return {
    mcp: showMcp,
    tool: true,
    operation: guard === null || guard.includes('operation'),
    command: guard === null || guard.includes('command'),
    path: guard === null || guard.includes('path')
  }
}

function hitsOf(list: PolicyRule[]): number {
  return list.reduce((sum, rule) => sum + (stats.value[rule.id] ?? 0), 0)
}

function formatRuleSentence(rule: PolicyRule, groupKey: string): { head: string; rest: string } {
  const ids = (rule.match.mcp ?? []).filter(Boolean)
  const parts: string[] = []
  if (rule.match.tool?.length) parts.push(rule.match.tool.join(', '))
  if (rule.match.command) parts.push(`/${rule.match.command}/`)
  if (!rule.match.tool?.length && !rule.match.command) parts.push(t('policy.allTools'))
  if (groupKey === 'all' || groupKey === 'multi') {
    parts.push(ids.length && !ids.includes('*') ? ids.join(', ') : t('policy.anySource'))
  }
  if (rule.match.operation?.length) parts.push(rule.match.operation.map((item) => operationLabel.value[item]).join('/'))
  if (rule.match.path) parts.push(pathLabel.value[rule.match.path])
  return { head: parts[0] ?? t('policy.allTools'), rest: parts.slice(1).join(' · ') }
}

const collapsed = ref<Record<string, boolean>>({})
const showAllowed = ref<Record<string, boolean>>({})
const editingId = ref<string | null>(null)
const editingGroupKey = ref<string | null>(null)
const draft = ref<{ group: RuleGroup; rule: PolicyRule } | null>(null)
const draftError = ref('')
const confirmAllowAll = ref(false)
const presetFilter = ref<'all' | PolicyPreset['tone']>('all')

const groups = computed<RuleGroup[]>(() => {
  const all = rules.value
  const keyOf = (rule: PolicyRule): string => {
    if (editingId.value === rule.id && editingGroupKey.value) return editingGroupKey.value
    const ids = (rule.match.mcp ?? []).filter(Boolean)
    if (ids.length === 0 || ids.includes('*')) return 'all'
    if (ids.length === 1) return `src:${ids[0]}`
    return 'multi'
  }
  const sorted = (list: PolicyRule[]) =>
    [...list].sort((a, b) => decisionWeight[a.decision] - decisionWeight[b.decision])

  const byKey = new Map<string, PolicyRule[]>()
  const keys = ['all', 'multi', ...servers.value.map((server) => `src:${server.id}`)]
  const keySet = new Set(keys)
  for (const rule of all) {
    const key = keyOf(rule)
    if (!keySet.has(key)) {
      keySet.add(key)
      keys.push(key)
    }
    const bucket = byKey.get(key)
    if (bucket) bucket.push(rule)
    else byKey.set(key, [rule])
  }

  const built: RuleGroup[] = []
  for (const key of keys) {
    const list = sorted(byKey.get(key) ?? [])
    if (key === 'multi' && list.length === 0) continue

    const allowedCount = list.reduce((sum, rule) => sum + (rule.decision === 'allow' ? 1 : 0), 0)
    const filtered = showAllowed.value[key] ? list : list.filter((rule) => rule.decision !== 'allow')
    const visibleRules = filtered.map((rule) => ({
      rule,
      ...formatRuleSentence(rule, key)
    }))

    if (key === 'all' || key === 'multi') {
      built.push({
        key,
        title: key === 'all' ? t('policy.groupAll') : t('policy.groupMulti'),
        subtitle: key === 'all' ? t('policy.groupAllSub') : t('policy.groupMultiSub'),
        missing: false,
        rules: list,
        visibleRules,
        allowedCount,
        hits: hitsOf(list),
        fields: fieldsOf(null, true),
        mcpIds: []
      })
      continue
    }

    const id = key.slice(4)
    const server = serverMap.value.get(id)
    const guard = guardOf(id)
    built.push({
      key,
      title: id,
      subtitle:
        guard === null
          ? t('policy.groupMissing')
          : server?.transport === 'builtin'
            ? `${t('common.builtin')} · ${localizedServerName(server)}`
            : `${server?.transport ?? ''} · ${server ? localizedServerName(server) : ''}`,
      transport: server?.transport,
      missing: guard === null,
      rules: list,
      visibleRules,
      allowedCount,
      hits: hitsOf(list),
      fields: fieldsOf(guard, guard === null),
      mcpIds: guard === null ? [] : [id]
    })
  }
  return built
})

const totalHits = computed(() => groups.value.reduce((sum, group) => sum + group.hits, 0))

function isOpen(group: RuleGroup): boolean {
  const value = collapsed.value[group.key]
  return value === undefined ? group.key === 'all' || group.rules.length <= 5 : !value
}

function toggleGroup(group: RuleGroup): void {
  collapsed.value[group.key] = isOpen(group)
}

function badgeClass(value: PolicyDecision): string {
  if (value === 'allow') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  if (value === 'deny') return 'border-rose-200 bg-rose-50 text-rose-700'
  return 'border-amber-200 bg-amber-50 text-amber-700'
}

function decisionText(value: PolicyDecision): string {
  if (value === 'allow') return 'text-emerald-700'
  if (value === 'deny') return 'text-rose-600'
  return 'text-amber-600'
}

function ruleProblem(rule: PolicyRule): string | null {
  const pattern = rule.match.command?.trim()
  if (pattern) {
    try {
      new RegExp(pattern, 'i')
    } catch {
      return t('policy.err.badRegex', { pattern })
    }
  }
  if (Object.keys(rule.match).length === 0) {
    return t('policy.err.emptyMatch')
  }
  return null
}

function toggleEdit(id: string, groupKey: string): void {
  if (editingId.value === id) {
    editingId.value = null
    editingGroupKey.value = null
  } else {
    editingId.value = id
    editingGroupKey.value = groupKey
  }
  draft.value = null
}

function closeEdit(): void {
  editingId.value = null
  editingGroupKey.value = null
}

function removeRule(id: string): void {
  if (!policy.value) return
  policy.value.rules = policy.value.rules.filter((rule) => rule.id !== id)
  if (editingId.value === id) closeEdit()
}

function openDraft(group: RuleGroup): void {
  collapsed.value[group.key] = false
  closeEdit()
  draftError.value = ''
  draft.value = {
    group,
    rule: {
      id: `rule-${Date.now().toString(36)}`,
      note: '',
      enabled: true,
      match: group.mcpIds.length ? { mcp: [...group.mcpIds] } : {},
      decision: 'ask'
    }
  }
}

function commitDraft(): void {
  if (!draft.value || !policy.value) return
  draftError.value = ''
  const problem = ruleProblem(draft.value.rule)
  if (problem) {
    draftError.value = problem
    return
  }
  policy.value.rules.unshift(draft.value.rule)
  draft.value = null
}

const defaultDecisionOptions = computed<SelectOption<PolicyDecision>[]>(() => [
  { value: 'ask', label: t('policy.default.ask') },
  { value: 'allow', label: t('policy.default.allow') },
  { value: 'deny', label: t('policy.default.deny') }
])

const outsideRootsOptions = computed<SelectOption<PolicyDecision>[]>(() => [
  { value: 'ask', label: t('common.ask') },
  { value: 'allow', label: t('common.allow') },
  { value: 'deny', label: t('common.deny') }
])

const simulateServerOptions = computed<SelectOption[]>(() => [
  { value: '', label: t('policy.simAnySource') },
  ...servers.value.map((server) => ({
    value: server.id,
    label: `${server.id} (${server.transport})`
  }))
])

const presetToneLabel = computed<Record<PolicyPreset['tone'], string>>(() => ({
  danger: t('policy.presetTone.danger'),
  warn: t('policy.presetTone.warn'),
  safe: t('policy.presetTone.safe'),
  neutral: t('policy.presetTone.neutral')
}))

function presetBadgeClass(tone: PolicyPreset['tone']): string {
  if (tone === 'danger') return 'border-rose-200 bg-rose-50 text-rose-700'
  if (tone === 'warn') return 'border-amber-200 bg-amber-50 text-amber-700'
  if (tone === 'safe') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  return 'border-slate-200 bg-slate-50 text-slate-600'
}

const presetFilterOptions = computed<{ key: 'all' | PolicyPreset['tone']; label: string }[]>(() => [
  { key: 'all', label: t('common.all') },
  { key: 'danger', label: t('policy.presetTone.danger') },
  { key: 'warn', label: t('policy.presetTone.warn') },
  { key: 'safe', label: t('policy.presetTone.safe') },
  { key: 'neutral', label: t('policy.presetTone.neutral') }
])

const presetCards = computed(() =>
  POLICY_PRESETS.filter((preset) => presetFilter.value === 'all' || preset.tone === presetFilter.value).map(
    (preset) => ({
      preset,
      status: presetStatus(preset, rules.value)
    })
  )
)

function handleTogglePreset(preset: PolicyPreset): void {
  if (!policy.value) return
  policy.value.rules = togglePreset(preset, policy.value.rules)
}

function enableAllowAll(): void {
  if (!policy.value) return
  policy.value.enabled = false
  confirmAllowAll.value = false
}

function restoreProtection(): void {
  if (!policy.value) return
  policy.value.enabled = true
  confirmAllowAll.value = false
}

const simulate = ref({ serverId: '', tool: '', command: '', targetPath: '' })
const simulated = ref<PolicyExplain | null>(null)
const simulating = ref(false)
const simulateError = ref('')

async function runSimulate(): Promise<void> {
  simulateError.value = ''
  simulated.value = null
  if (!simulate.value.tool.trim()) {
    simulateError.value = t('policy.simNeedTool')
    return
  }
  simulating.value = true
  try {
    simulated.value = await center.evaluatePolicy({
      serverId: simulate.value.serverId || undefined,
      tool: simulate.value.tool.trim(),
      command: simulate.value.command.trim() || undefined,
      targetPath: simulate.value.targetPath.trim() || undefined
    })
  } catch (error) {
    simulateError.value = error instanceof Error ? error.message : String(error)
  } finally {
    simulating.value = false
  }
}

onMounted(async () => {
  void center.refreshServers()
  try {
    const result = await center.policyStats()
    stats.value = Object.fromEntries(result.rules.map((item) => [item.ruleId, item.count]))
  } catch {
    // ignore
  }
})

async function save(): Promise<boolean> {
  notice.value = ''
  if (!policy.value || !state.value) return false
  const problem = policy.value.rules.map(ruleProblem).find(Boolean)
  if (problem) {
    notice.value = problem
    return false
  }
  const { roots: _roots, ...policyPatch } = policy.value
  return await center.saveConfig({ plugins: { 'policy-guard': policyPatch } })
}

defineExpose({ save })
</script>

<template>
  <div v-if="!state || !policy" class="rounded-lg border px-4 py-10 text-center text-sm text-muted-foreground">
    {{ t('policy.loading') }}
  </div>

  <div v-else class="space-y-4">
    <div v-if="!policy.enabled" class="rounded-xl border-2 border-rose-500 bg-rose-50 p-4 text-rose-900 shadow-sm">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div class="flex items-start gap-3">
          <div class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-600 text-white">
            <ShieldAlert class="h-4 w-4" />
          </div>
          <div class="min-w-0">
            <p class="text-sm font-bold text-rose-900">{{ t('policy.dangerTitle') }}</p>
            <p class="mt-1 text-xs leading-relaxed text-rose-800">{{ t('policy.dangerDesc') }}</p>
          </div>
        </div>
        <Button size="sm" class="shrink-0 bg-rose-600 text-white hover:bg-rose-700" @click="restoreProtection">
          <ShieldCheck class="h-3.5 w-3.5" />
          {{ t('policy.restoreGuard') }}
        </Button>
      </div>
    </div>

    <div class="flex flex-col gap-3 rounded-lg border bg-secondary/30 px-4 py-3 sm:flex-row sm:items-center">
      <div class="min-w-0 flex-1">
        <p class="text-xs font-medium">{{ t('policy.masterSwitch') }}</p>
        <p class="mt-0.5 text-[11px] text-muted-foreground">
          {{
            t('policy.masterSummary', {
              status: policy.enabled ? t('policy.statusRunning') : t('policy.statusAllowAll'),
              groups: groups.length,
              rules: rules.length,
              roots: policy.roots.length
            })
          }}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2 text-xs">
        <Button
          v-if="policy.enabled"
          variant="outline"
          size="sm"
          class="h-7 border-rose-300 bg-rose-50/70 px-2.5 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
          @click="confirmAllowAll = !confirmAllowAll"
        >
          <AlertTriangle class="h-3.5 w-3.5" />
          {{ t('policy.allowAllBtn') }}
        </Button>
        <span :class="policy.enabled ? 'text-emerald-700' : 'font-semibold text-rose-700'">
          {{ policy.enabled ? t('policy.guardOn') : t('policy.guardOff') }}
        </span>
        <Switch
          :model-value="policy.enabled"
          @update:model-value="(v: boolean) => (v ? restoreProtection() : (confirmAllowAll = true))"
        />
      </div>
    </div>

    <div
      v-if="confirmAllowAll && policy.enabled"
      class="rounded-xl border-2 border-rose-400 bg-rose-50/90 p-4 text-rose-900"
    >
      <div class="flex items-start gap-2.5">
        <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
        <div class="min-w-0 flex-1">
          <p class="text-xs font-bold">{{ t('policy.confirmAllowAllTitle') }}</p>
          <p class="mt-1 text-[11px] leading-relaxed text-rose-800">{{ t('policy.confirmAllowAllDesc') }}</p>
          <div class="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" class="h-7 bg-white text-[11px]" @click="confirmAllowAll = false">
              {{ t('common.cancel') }}
            </Button>
            <Button size="sm" class="h-7 bg-rose-600 text-[11px] text-white hover:bg-rose-700" @click="enableAllowAll">
              {{ t('policy.confirmAllowAllAction') }}
            </Button>
          </div>
        </div>
      </div>
    </div>

    <Card class="overflow-hidden">
      <div class="flex flex-col gap-2 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 class="flex items-center gap-2 text-sm font-semibold">
            <Layers class="h-3.5 w-3.5" />
            {{ t('policy.presetsTitle') }}
            <span class="text-xs font-normal text-muted-foreground">{{
              t('policy.presetsCount', { count: POLICY_PRESETS.length })
            }}</span>
          </h3>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('policy.presetsDesc') }}</p>
        </div>
        <div class="flex shrink-0 flex-wrap gap-1">
          <button
            v-for="tab in presetFilterOptions"
            :key="tab.key"
            type="button"
            class="rounded-full border px-2.5 py-0.5 text-[11px] transition-colors"
            :class="
              presetFilter === tab.key
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-background text-muted-foreground hover:bg-secondary'
            "
            @click="presetFilter = tab.key"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>
      <div class="grid gap-3 p-4 sm:grid-cols-2">
        <div
          v-for="{ preset, status } in presetCards"
          :key="preset.id"
          class="flex flex-col justify-between gap-3 rounded-lg border p-3 transition-colors"
          :class="status.state === 'full' ? 'border-primary/40 bg-primary/[0.03]' : 'bg-background'"
        >
          <div>
            <div class="flex items-center justify-between gap-2">
              <div class="flex min-w-0 items-center gap-1.5">
                <span class="truncate text-xs font-semibold">{{ t(preset.nameKey) }}</span>
                <span
                  class="shrink-0 rounded-full border px-1.5 py-0.5 text-[10px]"
                  :class="presetBadgeClass(preset.tone)"
                >
                  {{ presetToneLabel[preset.tone] }}
                </span>
              </div>
              <span class="shrink-0 text-[10px] text-muted-foreground">
                {{ t('policy.presetMatched', { matched: status.matched, total: status.total }) }}
              </span>
            </div>
            <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{{ t(preset.descriptionKey) }}</p>
          </div>
          <div class="flex items-center justify-between gap-2 pt-1">
            <span
              class="text-[11px]"
              :class="
                status.state === 'full'
                  ? 'text-emerald-700'
                  : status.state === 'partial'
                    ? 'text-amber-700'
                    : 'text-muted-foreground'
              "
            >
              {{
                status.state === 'full'
                  ? t('policy.presetState.full')
                  : status.state === 'partial'
                    ? t('policy.presetState.partial')
                    : t('policy.presetState.none')
              }}
            </span>
            <Button
              :variant="status.state === 'full' ? 'outline' : 'default'"
              size="sm"
              class="h-7 px-2.5 text-[11px]"
              @click="handleTogglePreset(preset)"
            >
              {{
                status.state === 'full'
                  ? t('policy.presetAction.remove')
                  : status.state === 'partial'
                    ? t('policy.presetAction.complete')
                    : t('policy.presetAction.enable')
              }}
            </Button>
          </div>
        </div>
      </div>
    </Card>

    <Card class="overflow-hidden">
      <div class="flex flex-col gap-2 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
        <div class="min-w-0">
          <h3 class="text-sm font-semibold">{{ t('policy.rulesTitle') }}</h3>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('policy.rulesDesc') }}</p>
        </div>
        <p class="shrink-0 text-[11px] text-muted-foreground">{{ t('policy.totalHits', { count: totalHits }) }}</p>
      </div>

      <div class="divide-y">
        <div v-for="group in groups" :key="group.key">
          <div
            class="flex cursor-pointer items-center gap-2 px-4 py-3 hover:bg-secondary/20"
            @click="toggleGroup(group)"
          >
            <ChevronDown v-if="isOpen(group)" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <ChevronRight v-else class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span
              class="shrink-0 whitespace-nowrap text-sm font-medium"
              :class="group.missing ? 'text-muted-foreground line-through' : ''"
            >
              {{ group.title }}
            </span>
            <span
              class="max-w-[9rem] shrink-0 truncate rounded-full border px-2 py-0.5 text-[11px]"
              :class="
                group.missing
                  ? 'border-rose-200 bg-rose-50 text-rose-600'
                  : group.transport === 'builtin'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-border text-muted-foreground'
              "
            >
              {{ group.subtitle }}
            </span>
            <span class="hidden text-[11px] text-muted-foreground sm:inline">
              {{ t('policy.groupRulesCount', { count: group.rules.length })
              }}<span v-if="group.hits">{{ t('policy.groupHits', { count: group.hits }) }}</span>
            </span>
            <div class="ml-auto flex items-center gap-2">
              <Button variant="outline" size="sm" @click.stop="openDraft(group)">
                <Plus class="h-3.5 w-3.5" />
                {{ t('policy.newRule') }}
              </Button>
            </div>
          </div>

          <div v-if="isOpen(group)" class="border-t bg-secondary/10">
            <div v-for="item in group.visibleRules" :key="item.rule.id" class="border-b border-border/60">
              <div
                class="flex cursor-pointer items-center gap-2 px-4 py-2.5 hover:bg-secondary/30"
                :class="item.rule.enabled === false ? 'opacity-50' : ''"
                @click="toggleEdit(item.rule.id, group.key)"
              >
                <span
                  class="shrink-0 rounded-full border px-2 py-0.5 text-[11px]"
                  :class="badgeClass(item.rule.decision)"
                >
                  {{ decisionLabel[item.rule.decision] }}
                </span>
                <template v-if="item.rule.note">
                  <span class="min-w-0 truncate text-xs font-medium">{{ item.rule.note }}</span>
                  <span class="mono hidden min-w-0 truncate text-[11px] text-muted-foreground md:inline">
                    {{ item.head }}{{ item.rest ? ` · ${item.rest}` : '' }}
                  </span>
                </template>
                <template v-else>
                  <span class="mono min-w-0 truncate text-xs">{{ item.head }}</span>
                  <span v-if="item.rest" class="hidden min-w-0 truncate text-[11px] text-muted-foreground md:inline">
                    · {{ item.rest }}
                  </span>
                </template>
                <span class="ml-auto shrink-0 text-[11px] text-muted-foreground">
                  <template v-if="stats[item.rule.id]">{{ t('policy.hits', { count: stats[item.rule.id] }) }}</template>
                </span>
                <Pencil class="h-3 w-3 shrink-0 text-muted-foreground" />
              </div>

              <div v-if="editingId === item.rule.id" class="px-4 pb-3">
                <PolicyRuleForm
                  :model-value="item.rule"
                  :fields="group.fields"
                  :mcp-ids="group.mcpIds"
                  :hint="group.hint"
                />
                <div class="mt-2 flex justify-end gap-2">
                  <Button variant="outline" size="sm" class="text-rose-600" @click="removeRule(item.rule.id)">
                    <Trash2 class="h-3.5 w-3.5" />
                    {{ t('policy.deleteRule') }}
                  </Button>
                  <Button size="sm" @click="closeEdit">{{ t('common.done') }}</Button>
                </div>
              </div>
            </div>

            <p v-if="group.visibleRules.length === 0" class="px-4 py-5 text-center text-[11px] text-muted-foreground">
              {{ t('policy.emptyGroup') }}
            </p>

            <button
              v-if="group.allowedCount > 0"
              type="button"
              class="w-full px-4 py-2 text-left text-[11px] text-muted-foreground hover:bg-secondary/30"
              @click="showAllowed[group.key] = !showAllowed[group.key]"
            >
              {{
                t('policy.toggleAllowed', {
                  action: showAllowed[group.key] ? t('policy.collapse') : t('policy.expand'),
                  count: group.allowedCount
                })
              }}
            </button>

            <div v-if="draft?.group.key === group.key" class="border-t p-4">
              <p class="mb-2 text-xs font-medium">{{ t('policy.newRuleIn', { title: group.title }) }}</p>
              <PolicyRuleForm
                :model-value="draft.rule"
                :fields="group.fields"
                :mcp-ids="group.mcpIds"
                :hint="group.hint"
              />
              <p v-if="draftError" class="mt-2 text-[11px] text-rose-600">{{ draftError }}</p>
              <div class="mt-2 flex justify-end gap-2">
                <Button variant="outline" size="sm" @click="draft = null">{{ t('common.cancel') }}</Button>
                <Button size="sm" @click="commitDraft">{{ t('policy.addRule') }}</Button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="flex flex-col gap-2 border-t bg-secondary/20 px-4 py-3 sm:flex-row sm:items-center">
        <p class="min-w-0 flex-1 text-[11px] text-muted-foreground">{{ t('policy.defaultDecisionHint') }}</p>
        <UiSelect v-model="policy.defaultDecision" :options="defaultDecisionOptions" class="w-40" />
      </div>
    </Card>

    <Card class="overflow-hidden">
      <div class="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 class="text-sm font-semibold">{{ t('policy.rootsTitle') }}</h3>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('policy.rootsDesc') }}</p>
        </div>
        <Button variant="outline" size="sm" @click="emit('navigate', 'system')">
          <ArrowUpRight class="h-3.5 w-3.5" />
          {{ t('policy.manageRoots') }}
        </Button>
      </div>

      <div class="divide-y">
        <div
          v-for="(root, index) in policy.roots"
          :key="`${root.path}-${index}`"
          class="flex items-center gap-3 px-4 py-2.5"
        >
          <div class="rounded-lg border bg-secondary/50 p-2 text-muted-foreground">
            <FolderLock class="h-3.5 w-3.5" />
          </div>
          <code class="mono min-w-0 flex-1 truncate text-xs">{{ root.path }}</code>
          <span class="shrink-0 rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground">
            {{ root.mode === 'ro' ? t('system.ro') : t('system.rw') }}
          </span>
        </div>
        <p v-if="policy.roots.length === 0" class="px-4 py-8 text-center text-xs text-muted-foreground">
          {{ t('policy.emptyRoots') }}
        </p>
      </div>

      <div class="grid gap-3 border-t bg-secondary/20 px-4 py-3 sm:grid-cols-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs">{{ t('policy.outsideRoots') }}</span>
          <UiSelect v-model="policy.outsideRoots" :options="outsideRootsOptions" class="w-28" />
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs">{{ t('policy.enforceReadOnly') }}</span>
          <Switch v-model="policy.enforceReadOnlyRoots" />
        </div>
      </div>
    </Card>

    <Card class="overflow-hidden">
      <div class="border-b p-4">
        <h3 class="flex items-center gap-2 text-sm font-semibold">
          <FlaskConical class="h-3.5 w-3.5" />
          {{ t('policy.simTitle') }}
        </h3>
        <p class="mt-1 text-xs text-muted-foreground">{{ t('policy.simDesc') }}</p>
        <div class="mt-3 grid gap-2 sm:grid-cols-[160px_130px_minmax(0,1fr)]">
          <UiSelect
            v-model="simulate.serverId"
            :options="simulateServerOptions"
            :placeholder="t('policy.simAnySource')"
          />
          <input v-model="simulate.tool" class="field mono text-xs" :placeholder="t('policy.simToolPlaceholder')" />
          <input v-model="simulate.command" class="field mono text-xs" :placeholder="t('policy.simCmdPlaceholder')" />
        </div>
        <div class="mt-2 flex gap-2">
          <input
            v-model="simulate.targetPath"
            class="field mono flex-1 text-xs"
            :placeholder="t('policy.simPathPlaceholder')"
          />
          <Button variant="outline" size="sm" :disabled="simulating" @click="runSimulate">
            {{ simulating ? t('policy.simRunning') : t('policy.simTitle') }}
          </Button>
        </div>
      </div>

      <div v-if="simulateError" class="px-4 py-3 text-xs text-rose-600">{{ simulateError }}</div>
      <div v-else-if="simulated" class="px-4 py-3">
        <p class="text-xs">
          {{ t('policy.simResult') }}
          <span class="font-medium" :class="decisionText(simulated.decision)">{{
            decisionLabel[simulated.decision]
          }}</span>
          <span v-if="simulated.ruleId" class="ml-2 text-muted-foreground">{{
            t('policy.simHitRule', { id: simulated.ruleId })
          }}</span>
          <span class="ml-2 text-muted-foreground">{{ simulated.reason }}</span>
        </p>
        <ul class="mt-2 space-y-1">
          <li v-for="(step, index) in simulated.steps" :key="index" class="flex gap-2 text-[11px]">
            <span class="w-20 shrink-0 text-muted-foreground">{{ step.label }}</span>
            <span class="w-8 shrink-0" :class="decisionText(step.decision)">{{ step.decision }}</span>
            <span class="min-w-0 flex-1 text-muted-foreground">{{ step.detail }}</span>
          </li>
        </ul>
      </div>
      <p v-else class="px-4 py-4 text-xs text-muted-foreground">{{ t('policy.simHint') }}</p>
    </Card>

    <p v-if="notice" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">
      {{ notice }}
    </p>
    <p v-else class="text-[11px] text-muted-foreground">
      {{ plugin ? `${plugin.name} v${plugin.version} · ` : '' }}{{ t('policy.footerHint') }}
    </p>
  </div>
</template>
