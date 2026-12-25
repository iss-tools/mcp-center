<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { BookOpen, ChevronDown, ChevronRight, Copy, ExternalLink, Search } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'

interface OpenApiParam {
  name: string
  in: string
  required?: boolean
  schema?: { type?: string; default?: unknown }
}

interface OpenApiOperation {
  summary?: string
  security?: unknown[]
  parameters?: OpenApiParam[]
  requestBody?: { required?: boolean }
}

interface OpenApiSpec {
  openapi: string
  info?: { title?: string; version?: string; description?: string }
  paths?: Record<string, Record<string, OpenApiOperation>>
}

interface EndpointDoc {
  key: string
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: string
  summary: string
  requiresAuth: boolean
  parameters: OpenApiParam[]
  hasBody: boolean
}

const center = useCenter()
const { t } = useI18n()

const loading = ref(false)
const error = ref('')
const query = ref('')
const expanded = ref<Record<string, boolean>>({})
const spec = ref<OpenApiSpec | null>(null)

const apiOrigin = computed(() => (center.state.value?.status.localApi ?? 'http://localhost:8899').replace(/\/+$/, ''))
const apiBaseUrl = computed(() => `${apiOrigin.value}/api/v1`)
const openApiUrl = computed(() => `${apiBaseUrl.value}/openapi.json`)

function copyQuickCurl(): void {
  const authHeader = ['Authorization: Bearer', '<API_KEY>'].join(' ')
  void center.copyText(`curl -H "${authHeader}" "${apiBaseUrl.value}/endpoints"`, t('common.copiedCommand'))
}

const methodOrder: Record<string, number> = { GET: 1, POST: 2, PUT: 3, DELETE: 4 }

const endpoints = computed<EndpointDoc[]>(() => {
  const paths = spec.value?.paths ?? {}
  const list: EndpointDoc[] = []
  for (const [pathStr, ops] of Object.entries(paths)) {
    for (const [methodRaw, op] of Object.entries(ops)) {
      const method = methodRaw.toUpperCase() as EndpointDoc['method']
      if (!methodOrder[method]) continue
      list.push({
        key: `${method} ${pathStr}`,
        method,
        path: pathStr,
        summary: op.summary ?? '',
        requiresAuth: Array.isArray(op.security) && op.security.length > 0,
        parameters: op.parameters ?? [],
        hasBody: Boolean(op.requestBody) || method === 'POST' || method === 'PUT'
      })
    }
  }
  return list
})

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return endpoints.value
  return endpoints.value.filter(
    (item) =>
      item.path.toLowerCase().includes(q) ||
      item.method.toLowerCase().includes(q) ||
      item.summary.toLowerCase().includes(q)
  )
})

function methodClass(method: EndpointDoc['method']): string {
  if (method === 'GET') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  if (method === 'POST') return 'border-sky-200 bg-sky-50 text-sky-700'
  if (method === 'PUT') return 'border-amber-200 bg-amber-50 text-amber-700'
  return 'border-rose-200 bg-rose-50 text-rose-700'
}

function sampleBody(doc: EndpointDoc): string | null {
  if (doc.path.endsWith('/call')) return JSON.stringify({ arguments: {} }, null, 2)
  if (doc.path.endsWith('/resolve')) return JSON.stringify({ decision: 'allow' }, null, 2)
  if (doc.path === '/api/v1/endpoints' && doc.method === 'POST') {
    return JSON.stringify({ id: 'ci-tools', name: 'CI Tools', sources: ['files', 'git'] }, null, 2)
  }
  if (doc.path === '/api/v1/servers' && doc.method === 'POST') {
    return JSON.stringify(
      { id: 'my-mcp', name: 'My MCP', transport: 'http', url: 'http://localhost:9000/mcp' },
      null,
      2
    )
  }
  if (doc.method === 'PUT' && doc.path.startsWith('/api/v1/servers/')) {
    return JSON.stringify({ tools: { deny: ['fs_delete'] } }, null, 2)
  }
  if (doc.method === 'PUT' && doc.path.startsWith('/api/v1/endpoints/')) {
    return JSON.stringify({ enabled: true }, null, 2)
  }
  return null
}

function curlFor(doc: EndpointDoc): string {
  const samplePath = doc.path
    .replace('{id}', doc.path.includes('/approvals/') ? 'APPROVAL_ID' : 'all')
    .replace('{tool}', 'health_check')
  const parts = [`curl -X ${doc.method}`]
  if (doc.requiresAuth) {
    const authHeader = ['Authorization: Bearer', '<API_KEY>'].join(' ')
    parts.push(`-H "${authHeader}"`)
  }
  const body = sampleBody(doc)
  if (body) {
    parts.push('-H "Content-Type: application/json"')
    parts.push(`-d '${body.replace(/\n\s*/g, ' ')}'`)
  }
  parts.push(`"${apiOrigin.value}${samplePath}"`)
  return parts.join(' ')
}

function toggle(key: string): void {
  expanded.value = { ...expanded.value, [key]: !expanded.value[key] }
}

async function loadSpec(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    spec.value = await center.api.getOpenApiSpec<OpenApiSpec>()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadSpec()
})
</script>

<template>
  <Card class="overflow-hidden">
    <div class="flex flex-col gap-3 border-b p-5 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex gap-3">
        <div
          class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
        >
          <BookOpen class="h-4 w-4" />
        </div>
        <div>
          <h2 class="text-sm font-semibold">{{ t('api.docs.title') }}</h2>
          <p class="mt-1 text-xs text-muted-foreground">
            {{ t('api.docs.desc', { count: endpoints.length }) }}
          </p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <a
          :href="openApiUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-xs font-medium transition hover:bg-secondary"
        >
          OpenAPI JSON
          <ExternalLink class="h-3 w-3" />
        </a>
      </div>
    </div>

    <div class="space-y-4 p-5">
      <div class="grid gap-3 rounded-lg border bg-secondary/30 p-3 sm:grid-cols-2">
        <div class="min-w-0">
          <p class="text-[11px] font-medium text-muted-foreground">{{ t('settings.api.baseUrl') }}</p>
          <div class="mt-1 flex items-center gap-2">
            <code class="mono min-w-0 flex-1 truncate text-xs">{{ apiBaseUrl }}</code>
            <Button variant="outline" size="sm" @click="center.copyText(apiBaseUrl, t('common.copiedAddress'))">
              <Copy class="h-3 w-3" />
            </Button>
          </div>
        </div>
        <div class="min-w-0">
          <p class="text-[11px] font-medium text-muted-foreground">OpenAPI 3.1</p>
          <div class="mt-1 flex items-center gap-2">
            <code class="mono min-w-0 flex-1 truncate text-xs">{{ openApiUrl }}</code>
            <Button variant="outline" size="sm" @click="center.copyText(openApiUrl, t('common.copiedAddress'))">
              <Copy class="h-3 w-3" />
            </Button>
            <Button variant="outline" size="sm" @click="copyQuickCurl">cURL</Button>
          </div>
        </div>
      </div>

      <div class="relative">
        <Search
          class="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <input v-model="query" class="field pl-9 text-xs" :placeholder="t('api.docs.searchPlaceholder')" />
      </div>

      <div v-if="loading" class="py-6 text-center text-xs text-muted-foreground">
        {{ t('api.docs.loading') }}
      </div>
      <div v-else-if="error" class="rounded-lg border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700">
        {{ error }}
      </div>
      <div
        v-else-if="filtered.length === 0"
        class="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground"
      >
        {{ t('api.docs.empty') }}
      </div>
      <div v-else class="divide-y rounded-lg border">
        <div v-for="doc in filtered" :key="doc.key">
          <button
            type="button"
            class="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-secondary/40"
            @click="toggle(doc.key)"
          >
            <component
              :is="expanded[doc.key] ? ChevronDown : ChevronRight"
              class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
            />
            <span
              class="mono w-16 shrink-0 rounded border px-1.5 py-0.5 text-center text-[10px] font-semibold"
              :class="methodClass(doc.method)"
            >
              {{ doc.method }}
            </span>
            <code class="mono min-w-0 flex-1 truncate text-xs font-medium">{{ doc.path }}</code>
            <span class="hidden max-w-[320px] truncate text-xs text-muted-foreground md:inline">
              {{ doc.summary }}
            </span>
            <span
              class="shrink-0 rounded-full border px-2 py-0.5 text-[10px]"
              :class="
                doc.requiresAuth
                  ? 'border-slate-200 bg-slate-50 text-slate-600'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700'
              "
            >
              {{ doc.requiresAuth ? 'Bearer' : t('api.docs.public') }}
            </span>
          </button>

          <div v-if="expanded[doc.key]" class="space-y-3 border-t bg-secondary/20 px-4 py-3.5 text-xs">
            <p class="text-muted-foreground">{{ doc.summary }}</p>

            <div v-if="doc.parameters.length > 0" class="space-y-1.5">
              <p class="text-[11px] font-medium text-muted-foreground">{{ t('api.docs.params') }}</p>
              <div class="flex flex-wrap gap-1.5">
                <span
                  v-for="param in doc.parameters"
                  :key="param.name"
                  class="mono rounded border bg-background px-2 py-0.5 text-[11px]"
                >
                  {{ param.name }}
                  <span class="text-muted-foreground">({{ param.in }})</span>
                  <span v-if="param.required" class="text-rose-600">*</span>
                </span>
              </div>
            </div>

            <div v-if="sampleBody(doc)" class="space-y-1.5">
              <p class="text-[11px] font-medium text-muted-foreground">{{ t('api.docs.bodyExample') }}</p>
              <pre class="mono overflow-x-auto rounded-md border bg-background p-2.5 text-[11px]">{{
                sampleBody(doc)
              }}</pre>
            </div>

            <div class="space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <p class="text-[11px] font-medium text-muted-foreground">cURL</p>
                <Button variant="outline" size="sm" @click="center.copyText(curlFor(doc), t('common.copiedCommand'))">
                  <Copy class="h-3 w-3" />
                  {{ t('common.copy') }}
                </Button>
              </div>
              <pre class="mono overflow-x-auto rounded-md border bg-background p-2.5 text-[11px]">{{
                curlFor(doc)
              }}</pre>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Card>
</template>
