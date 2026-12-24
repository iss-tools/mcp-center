<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Code2, Copy, KeyRound, Plus, ShieldCheck, Trash2, X } from 'lucide-vue-next'
import type { ApiKeyPublic, ApiKeyScope, OAuthGrantPublic } from '@iss-ai/mcp-center-shared'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { confirmDelete } from '@/lib/confirm'
import { formatTime } from '@/lib/utils'

const center = useCenter()
const { t } = useI18n()

const keys = ref<ApiKeyPublic[]>([])
const grants = ref<OAuthGrantPublic[]>([])
const loading = ref(false)
const creating = ref(false)
const showForm = ref(false)
const formName = ref('')
const formScopes = ref<ApiKeyScope[]>(['invoke', 'read'])
const formEndpoints = ref<string[]>([])
const formToolsAllow = ref('')
const formToolsDeny = ref('')
const formExpiresAt = ref('')
const createdToken = ref<{ name: string; token: string } | null>(null)

const apiBaseUrl = computed(() => `${center.state.value?.status.localApi ?? 'http://localhost:8899'}/api/v1`)
const openApiUrl = computed(() => `${apiBaseUrl.value}/openapi.json`)
const endpoints = computed(() => center.state.value?.endpoints ?? [])

const scopeOptions: ApiKeyScope[] = ['invoke', 'read', 'admin']

async function loadKeys(): Promise<void> {
  loading.value = true
  try {
    const [keyRes, grantRes] = await Promise.all([
      center.api.listApiKeys(),
      center.api.listOAuthGrants().catch(() => ({ grants: [] }))
    ])
    keys.value = keyRes.apiKeys
    grants.value = grantRes.grants
  } catch (error) {
    center.showToast(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadKeys()
})

function toggleScope(scope: ApiKeyScope): void {
  const next = new Set(formScopes.value)
  if (next.has(scope)) {
    if (next.size === 1) return
    next.delete(scope)
  } else {
    next.add(scope)
  }
  formScopes.value = [...next]
}

function toggleEndpoint(id: string): void {
  const next = new Set(formEndpoints.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  formEndpoints.value = [...next]
}

async function createKey(): Promise<void> {
  const name = formName.value.trim()
  if (!name) return
  creating.value = true
  try {
    const allow = formToolsAllow.value
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean)
    const deny = formToolsDeny.value
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean)
    const expiresAt = formExpiresAt.value ? new Date(`${formExpiresAt.value}T23:59:59.000Z`).toISOString() : undefined
    const res = await center.api.createApiKey({
      name,
      scopes: formScopes.value,
      ...(formEndpoints.value.length > 0 ? { endpoints: formEndpoints.value } : {}),
      ...(allow.length || deny.length
        ? { tools: { ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) } }
        : {}),
      ...(expiresAt ? { expiresAt } : {})
    })
    keys.value = [...keys.value, res.key]
    createdToken.value = { name: res.key.name, token: res.token }
    formName.value = ''
    formScopes.value = ['invoke', 'read']
    formEndpoints.value = []
    formToolsAllow.value = ''
    formToolsDeny.value = ''
    formExpiresAt.value = ''
    showForm.value = false
    center.showToast(t('settings.api.created'))
  } catch (error) {
    center.showToast(error instanceof Error ? error.message : String(error))
  } finally {
    creating.value = false
  }
}

async function toggleEnabled(key: ApiKeyPublic, enabled: boolean): Promise<void> {
  try {
    const res = await center.api.updateApiKey(key.id, { enabled })
    keys.value = keys.value.map((item) => (item.id === key.id ? res.key : item))
  } catch (error) {
    center.showToast(error instanceof Error ? error.message : String(error))
  }
}

async function removeKey(key: ApiKeyPublic): Promise<void> {
  if (!confirmDelete(key.name, `${key.prefix}…`)) return
  try {
    await center.api.removeApiKey(key.id)
    keys.value = keys.value.filter((item) => item.id !== key.id)
    center.showToast(t('settings.api.deleted'))
  } catch (error) {
    center.showToast(error instanceof Error ? error.message : String(error))
  }
}

async function revokeGrant(grant: OAuthGrantPublic): Promise<void> {
  if (!confirmDelete(grant.clientName, grant.id.slice(0, 8))) return
  try {
    await center.api.revokeOAuthGrant(grant.id)
    grants.value = grants.value.filter((item) => item.id !== grant.id)
    center.showToast(t('settings.oauth.revoked'))
  } catch (error) {
    center.showToast(error instanceof Error ? error.message : String(error))
  }
}

function copyCurl(): void {
  const tokenPlaceholder = createdToken.value?.token ?? '<API_KEY>'
  const authHeader = ['Authorization: Bearer', tokenPlaceholder].join(' ')
  const snippet = `curl -H "${authHeader}" "${apiBaseUrl.value}/endpoints"`
  void center.copyText(snippet, t('common.copiedCommand'))
}
</script>

<template>
  <Card class="overflow-hidden">
    <div class="flex flex-col gap-3 border-b p-5 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex gap-3">
        <div
          class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
        >
          <Code2 class="h-4 w-4" />
        </div>
        <div>
          <h2 class="text-sm font-semibold">{{ t('settings.api.title') }}</h2>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('settings.api.desc') }}</p>
        </div>
      </div>
      <Button size="sm" @click="showForm = !showForm">
        <Plus class="h-3.5 w-3.5" />
        {{ t('settings.api.create') }}
      </Button>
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
            <Button variant="outline" size="sm" @click="copyCurl">cURL</Button>
          </div>
        </div>
      </div>

      <div v-if="createdToken" class="rounded-lg border border-emerald-200 bg-emerald-50/70 p-4">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="text-xs font-semibold text-emerald-800">
              {{ t('settings.api.tokenReady', { name: createdToken.name }) }}
            </p>
            <p class="mt-0.5 text-[11px] text-emerald-700">{{ t('settings.api.tokenOnceHint') }}</p>
          </div>
          <Button variant="ghost" size="sm" @click="createdToken = null">
            <X class="h-3.5 w-3.5" />
          </Button>
        </div>
        <div class="mt-2 flex items-center gap-2 rounded-md border bg-background p-2">
          <code class="mono min-w-0 flex-1 break-all text-xs">{{ createdToken.token }}</code>
          <Button size="sm" @click="center.copyText(createdToken.token, t('common.copied'))">
            <Copy class="h-3 w-3" />
            {{ t('common.copy') }}
          </Button>
        </div>
      </div>

      <div v-if="showForm" class="space-y-3 rounded-lg border border-dashed p-4">
        <div class="grid gap-3 sm:grid-cols-2">
          <label class="block">
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.keyName') }}</span>
            <input
              v-model="formName"
              class="field mt-1.5 text-xs"
              :placeholder="t('settings.api.keyNamePlaceholder')"
            />
          </label>
          <div>
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.scopes') }}</span>
            <div class="mt-1.5 flex flex-wrap gap-1.5">
              <button
                v-for="scope in scopeOptions"
                :key="scope"
                type="button"
                class="rounded-md border px-2.5 py-1 text-xs font-medium transition"
                :class="
                  formScopes.includes(scope)
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'bg-background text-muted-foreground hover:bg-secondary/60'
                "
                @click="toggleScope(scope)"
              >
                {{ scope }}
              </button>
            </div>
          </div>
        </div>

        <div v-if="endpoints.length > 0">
          <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.endpointsScope') }}</span>
          <div class="mt-1.5 flex flex-wrap gap-1.5">
            <button
              v-for="ep in endpoints"
              :key="ep.id"
              type="button"
              class="mono rounded-md border px-2 py-0.5 text-[11px] transition"
              :class="
                formEndpoints.includes(ep.id)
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

        <div class="grid gap-3 sm:grid-cols-3">
          <label class="block">
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.toolsAllow') }}</span>
            <input v-model="formToolsAllow" class="field mono mt-1.5 text-xs" placeholder="files__*, fs_read" />
          </label>
          <label class="block">
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.toolsDeny') }}</span>
            <input v-model="formToolsDeny" class="field mono mt-1.5 text-xs" placeholder="shell__*" />
          </label>
          <label class="block">
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.expiresAt') }}</span>
            <input v-model="formExpiresAt" type="date" class="field mono mt-1.5 text-xs" />
          </label>
        </div>

        <div class="flex justify-end gap-2">
          <Button variant="outline" size="sm" @click="showForm = false">{{ t('common.cancel') }}</Button>
          <Button size="sm" :disabled="creating || !formName.trim()" @click="createKey">
            <KeyRound class="h-3.5 w-3.5" />
            {{ t('settings.api.create') }}
          </Button>
        </div>
      </div>

      <div v-if="loading && keys.length === 0" class="py-4 text-center text-xs text-muted-foreground">
        {{ t('settings.loading') }}
      </div>
      <div
        v-else-if="keys.length === 0"
        class="rounded-lg border border-dashed p-5 text-center text-xs text-muted-foreground"
      >
        {{ t('settings.api.empty') }}
      </div>
      <div v-else class="divide-y rounded-lg border">
        <div
          v-for="item in keys"
          :key="item.id"
          class="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div class="min-w-0 space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-xs font-semibold">{{ item.name }}</span>
              <code class="mono rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {{ item.prefix }}…
              </code>
              <span
                v-for="scope in item.scopes"
                :key="scope"
                class="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-700"
              >
                {{ scope }}
              </span>
            </div>
            <div class="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              <span>
                {{
                  item.endpoints?.length
                    ? t('settings.api.restrictedEndpoints', { endpoints: item.endpoints.join(', ') })
                    : t('settings.api.allEndpoints')
                }}
              </span>
              <span>·</span>
              <span>{{ formatTime(item.createdAt) }}</span>
              <span v-if="item.expiresAt">
                · {{ t('settings.api.expiresLabel', { time: formatTime(item.expiresAt) }) }}
              </span>
              <span v-if="item.lastUsedAt">
                · {{ t('settings.api.lastUsed', { time: formatTime(item.lastUsedAt) }) }}
              </span>
            </div>
          </div>

          <div class="flex shrink-0 items-center gap-2">
            <Switch :model-value="item.enabled" @update:model-value="toggleEnabled(item, $event)" />
            <Button variant="ghost" size="sm" class="text-rose-600" @click="removeKey(item)">
              <Trash2 class="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>

      <div class="border-t pt-4">
        <div class="mb-3 flex items-center gap-2">
          <ShieldCheck class="h-4 w-4 text-muted-foreground" />
          <h3 class="text-xs font-semibold">{{ t('settings.oauth.title') }}</h3>
        </div>
        <div
          v-if="grants.length === 0"
          class="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground"
        >
          {{ t('settings.oauth.empty') }}
        </div>
        <div v-else class="divide-y rounded-lg border">
          <div
            v-for="grant in grants"
            :key="grant.id"
            class="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <div class="min-w-0 space-y-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-xs font-semibold">{{ grant.clientName }}</span>
                <span
                  v-for="scope in grant.scopes"
                  :key="scope"
                  class="rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[10px] font-medium text-violet-700"
                >
                  {{ scope }}
                </span>
              </div>
              <div class="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                <span>
                  {{
                    grant.endpoints?.length
                      ? t('settings.api.restrictedEndpoints', { endpoints: grant.endpoints.join(', ') })
                      : t('settings.api.allEndpoints')
                  }}
                </span>
                <span>·</span>
                <span>{{ formatTime(grant.createdAt) }}</span>
                <span v-if="grant.lastUsedAt">
                  · {{ t('settings.api.lastUsed', { time: formatTime(grant.lastUsedAt) }) }}
                </span>
              </div>
            </div>
            <Button variant="ghost" size="sm" class="shrink-0 text-rose-600" @click="revokeGrant(grant)">
              <Trash2 class="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  </Card>
</template>
