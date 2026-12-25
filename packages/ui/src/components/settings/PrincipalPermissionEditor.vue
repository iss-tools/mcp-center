<script setup lang="ts">
import { computed, ref } from 'vue'
import { isHighRiskTool, matchesToolPattern, qualifyTool } from '@iss-ai/mcp-center-shared'
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-vue-next'
import type { ApiKeyScope, ConsoleServerEntry, EndpointSummary } from '@iss-ai/mcp-center-shared'
import { useI18n } from '@/composables/useI18n'
import { localizedServerName } from '@/lib/i18n-entities'

const props = defineProps<{
  scopes: ApiKeyScope[]
  endpoints: string[]
  toolsAllow: string
  toolsDeny: string
  availableEndpoints: EndpointSummary[]
  availableServers: ConsoleServerEntry[]
}>()

const emit = defineEmits<{
  'update:scopes': [value: ApiKeyScope[]]
  'update:endpoints': [value: string[]]
  'update:toolsAllow': [value: string]
  'update:toolsDeny': [value: string]
}>()

const { t } = useI18n()

const scopeOptions: ApiKeyScope[] = ['invoke', 'read', 'admin']
const expandedServers = ref<Set<string>>(new Set())

const groupPresets = computed(() => props.availableEndpoints.filter((ep) => ep.kind === 'group'))

function parseList(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function joinList(items: string[]): string {
  return [...new Set(items)].join(', ')
}

const allowList = computed(() => parseList(props.toolsAllow))
const denyList = computed(() => parseList(props.toolsDeny))

const serverGroups = computed(() =>
  props.availableServers.map((entry) => {
    const names = entry.toolNames ?? []
    const descMap = new Map((entry.capabilities?.tools ?? []).map((item) => [item.name, item.description]))
    return {
      id: entry.id,
      name: localizedServerName(entry),
      tools: names.map((tool) => ({
        tool,
        qualified: qualifyTool(entry.id, tool),
        description: descMap.get(tool) ?? '',
        highRisk: isHighRiskTool({ tool })
      }))
    }
  })
)

function toggleScope(scope: ApiKeyScope): void {
  const next = new Set(props.scopes)
  if (next.has(scope)) {
    if (next.size === 1) return
    next.delete(scope)
  } else {
    next.add(scope)
  }
  emit('update:scopes', [...next])
}

function toggleEndpoint(id: string): void {
  const next = new Set(props.endpoints)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  emit('update:endpoints', [...next])
}

function toggleExpanded(serverId: string): void {
  const next = new Set(expandedServers.value)
  if (next.has(serverId)) next.delete(serverId)
  else next.add(serverId)
  expandedServers.value = next
}

function isToolAllowed(serverId: string, tool: string): boolean {
  const candidates = [tool, qualifyTool(serverId, tool)]
  const matches = (pattern: string) => candidates.some((name) => matchesToolPattern(pattern, name))
  if (denyList.value.some(matches)) return false
  if (allowList.value.length > 0) return allowList.value.some(matches)
  return true
}

function serverCheckState(group: { id: string; tools: { tool: string }[] }): 'all' | 'some' | 'none' {
  if (group.tools.length === 0) {
    const pattern = `${group.id}__*`
    if (denyList.value.includes(pattern)) return 'none'
    if (allowList.value.includes(pattern)) return 'all'
    return allowList.value.length === 0 ? 'all' : 'none'
  }
  const allowedCount = group.tools.filter((item) => isToolAllowed(group.id, item.tool)).length
  if (allowedCount === group.tools.length) return 'all'
  if (allowedCount === 0) return 'none'
  return 'some'
}

function toggleServer(group: { id: string; tools: { tool: string; qualified: string }[] }): void {
  const pattern = `${group.id}__*`
  const state = serverCheckState(group)
  const nextAllow = allowList.value.filter(
    (item) => item !== pattern && !group.tools.some((tool) => item === tool.qualified)
  )
  const nextDeny = denyList.value.filter(
    (item) => item !== pattern && !group.tools.some((tool) => item === tool.qualified)
  )

  if (state === 'all') {
    if (allowList.value.length === 0) {
      nextDeny.push(pattern)
    } else if (nextAllow.length === 0) {
      // 清空了白名单里的最后一项：显式拒绝所有服务，避免空 allow 退化成“全部允许”
      for (const srv of serverGroups.value) {
        const srvPattern = `${srv.id}__*`
        if (!nextDeny.includes(srvPattern)) nextDeny.push(srvPattern)
      }
    }
  } else {
    if (allowList.value.length > 0) {
      nextAllow.push(pattern)
    }
  }

  emit('update:toolsAllow', joinList(nextAllow))
  emit('update:toolsDeny', joinList(nextDeny))
}

function toggleTool(serverId: string, tool: { tool: string; qualified: string }): void {
  const allowed = isToolAllowed(serverId, tool.tool)
  const nextAllow = [...allowList.value]
  const nextDeny = [...denyList.value]
  const serverPattern = `${serverId}__*`
  const group = serverGroups.value.find((item) => item.id === serverId)

  if (allowed) {
    if (nextAllow.includes(tool.qualified)) {
      const remainingAllow = nextAllow.filter((item) => item !== tool.qualified)
      if (remainingAllow.length === 0) {
        // 取消白名单里的最后一个工具：切回 deny 全部服务，避免变成“全部允许”
        for (const srv of serverGroups.value) {
          const srvPattern = `${srv.id}__*`
          if (!nextDeny.includes(srvPattern)) nextDeny.push(srvPattern)
        }
        emit('update:toolsDeny', joinList(nextDeny))
      }
      emit('update:toolsAllow', joinList(remainingAllow))
      return
    }
    if (!nextDeny.includes(tool.qualified)) nextDeny.push(tool.qualified)
    emit('update:toolsDeny', joinList(nextDeny))
  } else {
    const hadServerDeny = nextDeny.includes(serverPattern)
    const cleanedDeny = nextDeny.filter((item) => item !== tool.qualified && item !== serverPattern)
    if (hadServerDeny && nextAllow.length === 0 && group) {
      // 原先按 server__* 整组拒绝，单独放行一个工具时将其余工具写入 deny，避免整组同时放行
      for (const sibling of group.tools) {
        if (sibling.qualified !== tool.qualified && !cleanedDeny.includes(sibling.qualified)) {
          cleanedDeny.push(sibling.qualified)
        }
      }
    }
    if (nextAllow.length > 0 && !nextAllow.includes(serverPattern) && !nextAllow.includes(tool.qualified)) {
      nextAllow.push(tool.qualified)
      emit('update:toolsAllow', joinList(nextAllow))
    }
    emit('update:toolsDeny', joinList(cleanedDeny))
  }
}

function applyAllPreset(): void {
  emit('update:scopes', ['invoke', 'read'])
  emit('update:toolsAllow', '')
  emit('update:toolsDeny', '')
}

function applyReadOnlyPreset(): void {
  emit('update:scopes', ['read'])
  const highRisk = serverGroups.value.flatMap((group) =>
    group.tools.filter((item) => item.highRisk).map((item) => item.qualified)
  )
  emit('update:toolsAllow', '')
  emit('update:toolsDeny', joinList(highRisk))
}

function applyGroupPreset(group: EndpointSummary): void {
  if (group.allSources) {
    emit('update:toolsAllow', '')
  } else {
    emit('update:toolsAllow', joinList(group.sources.map((id) => `${id}__*`)))
  }
  emit('update:toolsDeny', '')
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap items-center gap-1.5">
      <span class="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
        <Sparkles class="h-3 w-3" />
        预设：
      </span>
      <button
        type="button"
        class="rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground transition hover:border-primary hover:text-foreground"
        @click="applyAllPreset"
      >
        全部读写
      </button>
      <button
        type="button"
        class="rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground transition hover:border-primary hover:text-foreground"
        @click="applyReadOnlyPreset"
      >
        仅只读
      </button>
      <button
        v-for="group in groupPresets"
        :key="group.id"
        type="button"
        class="mono rounded-full border border-dashed px-2 py-0.5 text-[11px] text-muted-foreground transition hover:border-primary hover:text-foreground"
        @click="applyGroupPreset(group)"
      >
        导入视图：{{ group.name }}
      </button>
    </div>

    <div>
      <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.scopes') }}</span>
      <div class="mt-1.5 flex flex-wrap gap-1.5">
        <button
          v-for="scope in scopeOptions"
          :key="scope"
          type="button"
          class="rounded-md border px-2.5 py-1 text-xs font-medium transition"
          :class="
            scopes.includes(scope)
              ? 'border-primary bg-primary text-primary-foreground'
              : 'bg-background text-muted-foreground hover:bg-secondary/60'
          "
          @click="toggleScope(scope)"
        >
          {{ scope }}
        </button>
      </div>
    </div>

    <div v-if="availableEndpoints.length > 0">
      <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.endpointsScope') }}</span>
      <div class="mt-1.5 flex flex-wrap gap-1.5">
        <button
          v-for="ep in availableEndpoints"
          :key="ep.id"
          type="button"
          class="mono rounded-md border px-2 py-0.5 text-[11px] transition"
          :class="
            endpoints.includes(ep.id)
              ? 'border-primary bg-primary/10 text-primary'
              : 'bg-background text-muted-foreground hover:bg-secondary/60'
          "
          @click="toggleEndpoint(ep.id)"
        >
          {{ ep.id }}
        </button>
      </div>
      <p class="mt-1 text-[11px] text-muted-foreground">{{ t('settings.api.endpointsScopeHint') }}</p>
    </div>

    <div v-if="serverGroups.length > 0" class="rounded-lg border">
      <div class="border-b px-3 py-2 text-[11px] font-medium text-muted-foreground">
        MCP / 工具权限（点击整组或展开勾选单个工具）
      </div>
      <div class="max-h-56 divide-y overflow-y-auto">
        <div v-for="group in serverGroups" :key="group.id" class="px-3 py-2">
          <div class="flex items-center gap-2">
            <button type="button" class="text-muted-foreground hover:text-foreground" @click="toggleExpanded(group.id)">
              <ChevronDown v-if="expandedServers.has(group.id)" class="h-3.5 w-3.5" />
              <ChevronRight v-else class="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              class="flex flex-1 items-center justify-between gap-2 text-left"
              @click="toggleServer(group)"
            >
              <span class="flex items-center gap-2 text-xs font-medium">
                <span
                  class="flex h-3.5 w-3.5 items-center justify-center rounded border text-[9px]"
                  :class="
                    serverCheckState(group) === 'all'
                      ? 'border-transparent bg-primary text-primary-foreground'
                      : serverCheckState(group) === 'some'
                        ? 'border-primary bg-primary/20 text-primary'
                        : 'border-input'
                  "
                >
                  {{ serverCheckState(group) === 'all' ? '✓' : serverCheckState(group) === 'some' ? '–' : '' }}
                </span>
                <span>{{ group.name }}</span>
                <code class="mono text-[10px] text-muted-foreground">{{ group.id }}</code>
              </span>
              <span class="text-[10px] text-muted-foreground">{{ group.tools.length }}</span>
            </button>
          </div>
          <div v-if="expandedServers.has(group.id) && group.tools.length > 0" class="mt-2 flex flex-wrap gap-1.5 pl-6">
            <button
              v-for="item in group.tools"
              :key="item.qualified"
              type="button"
              class="mono rounded border px-2 py-0.5 text-[10px] transition"
              :class="
                isToolAllowed(group.id, item.tool)
                  ? 'border-primary/30 bg-primary/5 text-foreground hover:bg-primary/10'
                  : 'border-dashed text-muted-foreground line-through opacity-55 hover:opacity-80'
              "
              :title="item.description"
              @click="toggleTool(group.id, item)"
            >
              {{ item.tool }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <details class="rounded-lg border px-3 py-2">
      <summary class="cursor-pointer select-none text-[11px] font-medium text-muted-foreground">
        高级：手动编辑工具通配模式
      </summary>
      <div class="mt-2.5 grid gap-3 sm:grid-cols-2">
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.toolsAllow') }}</span>
          <input
            :value="toolsAllow"
            class="field mono mt-1.5 text-xs"
            placeholder="files__*, fs_read"
            @input="emit('update:toolsAllow', ($event.target as HTMLInputElement).value)"
          />
        </label>
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.toolsDeny') }}</span>
          <input
            :value="toolsDeny"
            class="field mono mt-1.5 text-xs"
            placeholder="shell__*"
            @input="emit('update:toolsDeny', ($event.target as HTMLInputElement).value)"
          />
        </label>
      </div>
    </details>
  </div>
</template>
