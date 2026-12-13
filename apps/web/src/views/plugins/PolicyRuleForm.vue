<script setup lang="ts">
import { computed } from 'vue'
import { UiMultiSelect, UiSelect, type MultiSelectOption, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { localizedServerName } from '@/lib/i18n-entities'
import type { PathScope, PolicyDecision, PolicyOperation, PolicyRule } from '@/types'

interface FormFields {
  mcp: boolean
  tool: boolean
  operation: boolean
  command: boolean
  path: boolean
}

const center = useCenter()
const { t } = useI18n()
const rule = defineModel<PolicyRule>({ required: true })
const props = defineProps<{
  fields: FormFields
  mcpIds: string[]
  hint?: string
}>()

const decisions = computed<SelectOption[]>(() => [
  { value: 'allow', label: t('common.allow') },
  { value: 'ask', label: t('policy.form.askLabel') },
  { value: 'deny', label: t('common.deny') }
])
const operations = computed<{ value: PolicyOperation; label: string }[]>(() => [
  { value: 'read', label: t('common.opShort.read') },
  { value: 'write', label: t('common.opShort.write') },
  { value: 'delete', label: t('common.opShort.delete') },
  { value: 'execute', label: t('common.opShort.execute') }
])
const pathOptions = computed<SelectOption[]>(() => [
  { value: '', label: t('policy.path.any') },
  { value: 'inside', label: t('policy.path.inside') },
  { value: 'outside', label: t('policy.path.outside') },
  { value: 'readonly', label: t('policy.path.readonly') }
])

const mcpOptions = computed<MultiSelectOption[]>(() =>
  center.servers.value.map((server) => ({
    value: server.id,
    label: server.id,
    desc:
      server.transport === 'builtin'
        ? `${t('common.builtin')} · ${localizedServerName(server)}`
        : localizedServerName(server)
  }))
)

const selectedMcps = computed<string[]>({
  get: () => (rule.value.match.mcp ?? []).filter((id) => id && id !== '*'),
  set: (values: string[]) => {
    const cleaned = values.map((v) => v.trim()).filter(Boolean)
    if (cleaned.length > 0) rule.value.match.mcp = cleaned
    else delete rule.value.match.mcp
  }
})

const effectiveMcpScope = computed<string[]>(() => {
  if (!props.fields.mcp && props.mcpIds.length > 0) return props.mcpIds
  return selectedMcps.value
})

const toolOptions = computed<MultiSelectOption[]>(() => {
  const scope = effectiveMcpScope.value
  const inScope = (serverId: string) => scope.length === 0 || scope.includes(serverId)
  const seen = new Set<string>()
  const list: MultiSelectOption[] = []

  const push = (tool: string, serverId: string) => {
    if (!tool || seen.has(tool)) return
    seen.add(tool)
    list.push({
      value: tool,
      label: tool,
      desc: scope.length === 1 ? undefined : serverId
    })
  }

  for (const item of center.catalog.value) {
    if (inScope(item.serverId)) push(item.tool, item.serverId)
  }
  for (const server of center.servers.value) {
    if (!inScope(server.id)) continue
    for (const tool of server.capabilities?.tools ?? []) push(tool.name, server.id)
    for (const name of server.toolNames ?? []) push(name, server.id)
  }
  return list
})

const selectedTools = computed<string[]>({
  get: () => rule.value.match.tool ?? [],
  set: (values: string[]) => {
    const cleaned = values.map((v) => v.trim()).filter(Boolean)
    if (cleaned.length > 0) rule.value.match.tool = cleaned
    else delete rule.value.match.tool
  }
})

const decisionModel = computed<string>({
  get: () => rule.value.decision,
  set: (raw: string) => {
    if (raw === 'allow' || raw === 'ask' || raw === 'deny') rule.value.decision = raw as PolicyDecision
  }
})

const pathModel = computed<string>({
  get: () => rule.value.match.path ?? '',
  set: (raw: string) => {
    if (raw === 'inside' || raw === 'outside' || raw === 'readonly') rule.value.match.path = raw as PathScope
    else delete rule.value.match.path
  }
})

const commandInvalid = computed(() => {
  const pattern = rule.value.match.command?.trim()
  if (!pattern) return false
  try {
    new RegExp(pattern, 'i')
    return false
  } catch {
    return true
  }
})

const enabled = computed({
  get: () => rule.value.enabled !== false,
  set: (value: boolean) => {
    rule.value.enabled = value
  }
})

function setNote(raw: string): void {
  rule.value.note = raw
}

function setCommand(raw: string): void {
  const value = raw.trim()
  if (value) rule.value.match.command = value
  else delete rule.value.match.command
}

function toggleOperation(operation: PolicyOperation): void {
  const current = rule.value.match.operation ?? []
  const next = current.includes(operation) ? current.filter((item) => item !== operation) : [...current, operation]
  if (next.length > 0) rule.value.match.operation = next
  else delete rule.value.match.operation
}
</script>

<template>
  <div class="space-y-3 rounded-lg bg-secondary/30 p-3">
    <p v-if="props.mcpIds.length && !props.fields.mcp" class="text-[11px] text-muted-foreground">
      {{ t('policy.form.scope', { mcps: props.mcpIds.join(', ') }) }}
    </p>

    <div class="grid gap-3 sm:grid-cols-2">
      <label class="block">
        <span class="mb-1 block text-[11px] text-muted-foreground">{{ t('policy.form.note') }}</span>
        <input
          :value="rule.note ?? ''"
          class="field text-xs"
          :placeholder="t('policy.form.notePlaceholder')"
          @input="setNote(($event.target as HTMLInputElement).value)"
        />
      </label>
      <div class="block">
        <span class="mb-1 block text-[11px] text-muted-foreground">{{ t('policy.form.decision') }}</span>
        <UiSelect v-model="decisionModel" :options="decisions" />
      </div>
      <div v-if="props.fields.mcp" class="block">
        <span class="mb-1 block text-[11px] text-muted-foreground">{{ t('policy.form.mcp') }}</span>
        <UiMultiSelect
          v-model="selectedMcps"
          :options="mcpOptions"
          :placeholder="t('policy.form.mcpPlaceholder')"
          :search-placeholder="t('policy.form.mcpSearch')"
          :empty-text="t('policy.form.mcpEmpty')"
          :mono="true"
        />
      </div>
      <div class="block">
        <span class="mb-1 block text-[11px] text-muted-foreground">{{ t('policy.form.tool') }}</span>
        <UiMultiSelect
          v-model="selectedTools"
          :options="toolOptions"
          :placeholder="t('policy.form.toolPlaceholder')"
          :search-placeholder="t('policy.form.toolSearch')"
          :empty-text="t('policy.form.toolEmpty')"
          :allow-custom="true"
          :mono="true"
        />
      </div>
    </div>

    <div v-if="props.fields.operation || props.fields.command || props.fields.path" class="grid gap-3 sm:grid-cols-2">
      <div v-if="props.fields.operation">
        <p class="mb-1 block text-[11px] text-muted-foreground">{{ t('policy.form.operation') }}</p>
        <div class="flex flex-wrap gap-1">
          <button
            v-for="item in operations"
            :key="item.value"
            type="button"
            class="rounded-full border px-2.5 py-1 text-[11px] transition"
            :class="
              rule.match.operation?.includes(item.value)
                ? 'border-foreground/40 bg-secondary text-foreground'
                : 'border-border text-muted-foreground hover:text-foreground'
            "
            @click="toggleOperation(item.value)"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
      <label v-if="props.fields.command" class="block">
        <span class="mb-1 block text-[11px] text-muted-foreground">{{ t('policy.form.command') }}</span>
        <input
          :value="rule.match.command ?? ''"
          class="field mono text-xs"
          :class="commandInvalid ? 'border-rose-300 focus-visible:ring-rose-200' : ''"
          :placeholder="t('policy.form.commandPlaceholder')"
          @input="setCommand(($event.target as HTMLInputElement).value)"
        />
      </label>
      <div v-if="props.fields.path" class="block">
        <span class="mb-1 block text-[11px] text-muted-foreground">{{ t('policy.form.path') }}</span>
        <UiSelect v-model="pathModel" :options="pathOptions" />
      </div>
    </div>

    <div class="flex items-center justify-between border-t pt-3">
      <span class="text-xs">{{ t('policy.form.enabled') }}</span>
      <Switch v-model="enabled" />
    </div>

    <p v-if="commandInvalid" class="text-[11px] text-rose-600">{{ t('policy.form.invalidRegex') }}</p>
    <p v-if="props.hint" class="text-[11px] text-muted-foreground">{{ props.hint }}</p>
  </div>
</template>
