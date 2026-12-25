<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Copy, ExternalLink, KeyRound, Layers } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Select, type SelectOption } from '@/components/ui/select'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { addressesFor } from '@/lib/addresses'
import { localizedServerName } from '@/lib/i18n-entities'

type ExportFormat = 'mcp' | 'openapi' | 'openai' | 'anthropic' | 'gemini'

const emit = defineEmits<{
  'open-auth': []
}>()

const center = useCenter()
const { t } = useI18n()

const enabledEndpoints = computed(() =>
  (center.state.value?.endpoints ?? [])
    .filter((ep) => ep.enabled !== false)
    .sort((a, b) => {
      if (a.id === 'all' && b.id !== 'all') return -1
      if (b.id === 'all' && a.id !== 'all') return 1
      if (a.kind !== b.kind) return a.kind === 'group' ? -1 : 1
      return a.id.localeCompare(b.id)
    })
)

const selectedEndpointId = ref<string>('all')
const activeFormat = ref<ExportFormat>('mcp')

watch(
  enabledEndpoints,
  (list) => {
    if (list.length === 0) {
      selectedEndpointId.value = 'all'
      return
    }
    if (!list.some((ep) => ep.id === selectedEndpointId.value)) {
      selectedEndpointId.value = list[0].id
    }
  },
  { immediate: true }
)

const endpointOptions = computed<SelectOption<string>[]>(() => {
  if (enabledEndpoints.value.length === 0) {
    return [{ value: 'all', label: 'all · 全部能力' }]
  }
  return enabledEndpoints.value.map((ep) => {
    const kindLabel = ep.id === 'all' ? '聚合' : ep.kind === 'group' ? '分组' : '单服务'
    const displayName = ep.kind !== 'group' ? localizedServerName({ id: ep.id, name: ep.name }) : ep.name
    return {
      value: ep.id,
      label: `${displayName} (${ep.id}) · ${kindLabel}`
    }
  })
})

const formatTabs: { key: ExportFormat; label: string }[] = [
  { key: 'mcp', label: 'MCP 出口' },
  { key: 'openapi', label: 'OpenAPI 3.1' },
  { key: 'openai', label: 'OpenAI Tools' },
  { key: 'anthropic', label: 'Anthropic Tools' },
  { key: 'gemini', label: 'Gemini Tools' }
]

const apiOrigin = computed(() => (center.state.value?.status.localApi ?? 'http://localhost:8899').replace(/\/+$/, ''))
const mcpAddresses = computed(() => addressesFor(center.state.value?.status, selectedEndpointId.value))

const currentUrl = computed(() => {
  const id = encodeURIComponent(selectedEndpointId.value)
  if (activeFormat.value === 'mcp') return mcpAddresses.value.local
  if (activeFormat.value === 'openapi') return `${apiOrigin.value}/api/v1/endpoints/${id}/openapi.json`
  return `${apiOrigin.value}/api/v1/endpoints/${id}/function-tools?format=${activeFormat.value}`
})

const invokeUrl = computed(
  () => `${apiOrigin.value}/api/v1/endpoints/${encodeURIComponent(selectedEndpointId.value)}/tools/{tool}/call`
)

const formatDesc = computed(() => {
  switch (activeFormat.value) {
    case 'mcp':
      return '标准 Streamable HTTP MCP 入口，适用于 Claude Desktop、Cursor、Windsurf 等支持 MCP 的客户端。'
    case 'openapi':
      return '为当前出口视图自动生成的 OpenAPI 3.1 Schema，可直接导入 ChatGPT Actions、Dify 或 Coze。'
    case 'openai':
      return '导出为 OpenAI Function Calling tools[] 数组，可直接传入 Chat Completions / Responses API。'
    case 'anthropic':
      return '导出为 Anthropic Claude Tool Use 格式（input_schema），可直接传入 Messages API。'
    case 'gemini':
    default:
      return '导出为 Google Gemini Function Declarations 格式，可直接传入 GenerateContent API。'
  }
})

const snippetLabel = computed(() => (activeFormat.value === 'mcp' ? 'MCP 客户端配置示例' : 'cURL 获取示例'))

const snippet = computed(() => {
  const authHeader = ['Authorization: Bearer', '<API_KEY>'].join(' ')
  if (activeFormat.value === 'mcp') {
    const targetUrl = mcpAddresses.value.relay || mcpAddresses.value.local
    return JSON.stringify(
      {
        mcpServers: {
          [`mcp-center-${selectedEndpointId.value}`]: {
            type: 'http',
            url: targetUrl,
            headers: {
              Authorization: 'Bearer <API_KEY>'
            }
          }
        }
      },
      null,
      2
    )
  }
  return `curl -H "${authHeader}" "${currentUrl.value}"`
})
</script>

<template>
  <Card class="overflow-hidden">
    <div class="flex flex-col gap-3 border-b p-5 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex gap-3">
        <div
          class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
        >
          <Layers class="h-4 w-4" />
        </div>
        <div>
          <h2 class="text-sm font-semibold">按出口视图导出与集成</h2>
          <p class="mt-1 text-xs text-muted-foreground">
            选择任意出口视图，一键获取 MCP 地址、OpenAPI 3.1 或主流大模型 Function Calling 工具清单。
          </p>
        </div>
      </div>
      <Button variant="outline" size="sm" @click="emit('open-auth')">
        <KeyRound class="h-3.5 w-3.5" />
        管理 API Key / OAuth
      </Button>
    </div>

    <div class="space-y-4 p-5">
      <div class="grid gap-3 sm:grid-cols-[minmax(0,280px)_minmax(0,1fr)] sm:items-end">
        <div>
          <span class="text-xs font-medium text-muted-foreground">出口视图</span>
          <Select v-model="selectedEndpointId" :options="endpointOptions" class="mt-1.5" />
        </div>
        <div class="flex flex-wrap gap-1 rounded-lg border bg-secondary/30 p-1">
          <button
            v-for="tab in formatTabs"
            :key="tab.key"
            type="button"
            class="rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors"
            :class="
              activeFormat === tab.key
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:bg-background hover:text-foreground'
            "
            @click="activeFormat = tab.key"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <p class="text-xs text-muted-foreground">{{ formatDesc }}</p>

      <div class="space-y-2.5 rounded-lg border bg-secondary/20 p-3.5">
        <div class="min-w-0">
          <p class="text-[11px] font-medium text-muted-foreground">
            {{ activeFormat === 'mcp' ? '本机 MCP 入口' : '导出地址' }}
          </p>
          <div class="mt-1 flex items-center gap-2">
            <code class="mono min-w-0 flex-1 truncate rounded border bg-background px-2.5 py-1.5 text-xs">
              {{ currentUrl }}
            </code>
            <Button variant="outline" size="sm" @click="center.copyText(currentUrl, t('common.copiedAddress'))">
              <Copy class="h-3 w-3" />
              {{ t('common.copy') }}
            </Button>
            <a
              v-if="activeFormat !== 'mcp'"
              :href="currentUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex h-8 items-center gap-1 rounded-md border border-input bg-background px-2.5 text-xs font-medium transition hover:bg-secondary"
            >
              <ExternalLink class="h-3 w-3" />
            </a>
          </div>
        </div>

        <div v-if="activeFormat === 'mcp' && mcpAddresses.relay" class="min-w-0">
          <p class="text-[11px] font-medium text-muted-foreground">
            {{ mcpAddresses.public ? '公网中继入口' : '本机中继入口' }}
          </p>
          <div class="mt-1 flex items-center gap-2">
            <code class="mono min-w-0 flex-1 truncate rounded border bg-background px-2.5 py-1.5 text-xs">
              {{ mcpAddresses.relay }}
            </code>
            <Button variant="outline" size="sm" @click="center.copyText(mcpAddresses.relay, t('common.copiedAddress'))">
              <Copy class="h-3 w-3" />
              {{ t('common.copy') }}
            </Button>
          </div>
        </div>

        <div v-if="activeFormat !== 'mcp'" class="min-w-0">
          <p class="text-[11px] font-medium text-muted-foreground">工具调用接口（POST）</p>
          <div class="mt-1 flex items-center gap-2">
            <code class="mono min-w-0 flex-1 truncate rounded border bg-background px-2.5 py-1.5 text-xs">
              {{ invokeUrl }}
            </code>
            <Button variant="outline" size="sm" @click="center.copyText(invokeUrl, t('common.copiedAddress'))">
              <Copy class="h-3 w-3" />
            </Button>
          </div>
        </div>
      </div>

      <div class="space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <p class="text-[11px] font-medium text-muted-foreground">{{ snippetLabel }}</p>
          <Button variant="outline" size="sm" @click="center.copyText(snippet, t('common.copiedCommand'))">
            <Copy class="h-3 w-3" />
            {{ t('common.copy') }}
          </Button>
        </div>
        <pre class="mono overflow-x-auto rounded-lg border bg-secondary/20 p-3 text-[11px] leading-relaxed">{{
          snippet
        }}</pre>
      </div>
    </div>
  </Card>
</template>
