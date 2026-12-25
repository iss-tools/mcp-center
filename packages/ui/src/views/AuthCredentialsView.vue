<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Copy, KeyRound, Lock, Pencil, Plus, ShieldAlert, ShieldCheck, Trash2, X } from 'lucide-vue-next'
import type {
  ApiKeyPublic,
  ApiKeyScope,
  EndpointAuthMode,
  OAuthGrantPublic,
  PendingOAuthAuthorization
} from '@iss-ai/mcp-center-shared'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Modal } from '@/components/ui/modal'
import { Select, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import PrincipalPermissionEditor from '@/components/settings/PrincipalPermissionEditor.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { confirmDelete } from '@/lib/confirm'
import { formatTime } from '@/lib/utils'

const emit = defineEmits<{
  'update:pendingCount': [count: number]
}>()

const center = useCenter()
const { t } = useI18n()

const keys = ref<ApiKeyPublic[]>([])
const grants = ref<OAuthGrantPublic[]>([])
const pendingAuths = ref<PendingOAuthAuthorization[]>([])
const loading = ref(false)
const creating = ref(false)
const savingDefaultAuth = ref(false)
const showForm = ref(false)
const formName = ref('')
const formScopes = ref<ApiKeyScope[]>(['invoke', 'read'])
const formEndpoints = ref<string[]>([])
const formToolsAllow = ref('')
const formToolsDeny = ref('')
const formExpiresAt = ref('')
const createdToken = ref<{ name: string; token: string } | null>(null)

const permModalMode = ref<'pending' | 'grant' | 'apikey' | null>(null)
const activePending = ref<PendingOAuthAuthorization | null>(null)
const activeGrant = ref<OAuthGrantPublic | null>(null)
const activeApiKey = ref<ApiKeyPublic | null>(null)
const permScopes = ref<ApiKeyScope[]>(['invoke', 'read'])
const permEndpoints = ref<string[]>([])
const permToolsAllow = ref('')
const permToolsDeny = ref('')
const savingPerm = ref(false)

const defaultAuthMode = ref<EndpointAuthMode>(center.state.value?.config.defaultExitAuth?.mode ?? 'local-open')
const defaultAllowOAuth = ref<boolean>(center.state.value?.config.defaultExitAuth?.allowOAuth !== false)

watch(
  () => center.state.value?.config.defaultExitAuth,
  (auth) => {
    defaultAuthMode.value = auth?.mode ?? 'local-open'
    defaultAllowOAuth.value = auth?.allowOAuth !== false
  }
)

watch(
  () => pendingAuths.value.length,
  (count) => emit('update:pendingCount', count),
  { immediate: true }
)

const endpoints = computed(() => center.state.value?.endpoints ?? [])
const servers = computed(() => center.servers.value)

const authModeOptions = computed<SelectOption<EndpointAuthMode>[]>(() => [
  { value: 'local-open', label: t('groups.auth.localOpen') },
  { value: 'required', label: t('groups.auth.required') },
  { value: 'none', label: t('groups.auth.none') }
])

const authModeHint = computed(() => {
  if (defaultAuthMode.value === 'local-open') {
    return '本机直连（127.0.0.1 / localhost）默认免鉴权；经公网隧道或中继进入的远程请求必须携带有效的 API Key 或 OAuth 令牌。'
  }
  if (defaultAuthMode.value === 'required') {
    return '所有入口（本机 /mcp/*、中继隧道及 /api/v1/*）均强制校验 API Key 或 OAuth 令牌，并按凭证权限严格隔离。'
  }
  return '关闭出口鉴权（不推荐用于公网暴露）：任意来源均可访问已启用的出口视图与工具。'
})

async function saveDefaultAuth(
  nextMode = defaultAuthMode.value,
  nextAllowOAuth = defaultAllowOAuth.value
): Promise<void> {
  savingDefaultAuth.value = true
  try {
    const ok = await center.saveConfig({
      defaultExitAuth: { mode: nextMode, allowOAuth: nextAllowOAuth }
    })
    if (ok) {
      defaultAuthMode.value = nextMode
      defaultAllowOAuth.value = nextAllowOAuth
    }
  } finally {
    savingDefaultAuth.value = false
  }
}

async function loadAll(): Promise<void> {
  loading.value = true
  try {
    const [keyRes, grantRes, pendingRes] = await Promise.all([
      center.api.listApiKeys(),
      center.api.listOAuthGrants().catch(() => ({ grants: [] })),
      center.api.listPendingOAuth().catch(() => ({ pending: [] }))
    ])
    keys.value = keyRes.apiKeys
    grants.value = grantRes.grants
    pendingAuths.value = pendingRes.pending
  } catch (error) {
    center.showToast(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadAll()
})

function parseList(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function buildToolsFilter(allowRaw: string, denyRaw: string): { allow?: string[]; deny?: string[] } | undefined {
  const allow = parseList(allowRaw)
  const deny = parseList(denyRaw)
  if (allow.length === 0 && deny.length === 0) return undefined
  return { ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) }
}

async function createKey(): Promise<void> {
  const name = formName.value.trim()
  if (!name) return
  creating.value = true
  try {
    const tools = buildToolsFilter(formToolsAllow.value, formToolsDeny.value)
    const expiresAt = formExpiresAt.value ? new Date(`${formExpiresAt.value}T23:59:59.000Z`).toISOString() : undefined
    const res = await center.api.createApiKey({
      name,
      scopes: formScopes.value,
      ...(formEndpoints.value.length > 0 ? { endpoints: formEndpoints.value } : {}),
      ...(tools ? { tools } : {}),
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

function openPendingModal(pending: PendingOAuthAuthorization): void {
  permModalMode.value = 'pending'
  activePending.value = pending
  activeGrant.value = null
  activeApiKey.value = null
  permScopes.value = [...pending.scopes]
  permEndpoints.value = [...(pending.endpoints ?? [])]
  permToolsAllow.value = ''
  permToolsDeny.value = ''
}

function openEditGrantModal(grant: OAuthGrantPublic): void {
  permModalMode.value = 'grant'
  activeGrant.value = grant
  activePending.value = null
  activeApiKey.value = null
  permScopes.value = [...grant.scopes]
  permEndpoints.value = [...(grant.endpoints ?? [])]
  permToolsAllow.value = (grant.tools?.allow ?? []).join(', ')
  permToolsDeny.value = (grant.tools?.deny ?? []).join(', ')
}

function openEditApiKeyModal(key: ApiKeyPublic): void {
  permModalMode.value = 'apikey'
  activeApiKey.value = key
  activeGrant.value = null
  activePending.value = null
  permScopes.value = [...key.scopes]
  permEndpoints.value = [...(key.endpoints ?? [])]
  permToolsAllow.value = (key.tools?.allow ?? []).join(', ')
  permToolsDeny.value = (key.tools?.deny ?? []).join(', ')
}

function closePermModal(): void {
  permModalMode.value = null
  activePending.value = null
  activeGrant.value = null
  activeApiKey.value = null
}

async function submitPendingDecision(decision: 'approve' | 'deny'): Promise<void> {
  if (!activePending.value) return
  savingPerm.value = true
  try {
    const tools = buildToolsFilter(permToolsAllow.value, permToolsDeny.value)
    await center.api.resolvePendingOAuth(activePending.value.id, decision, {
      scopes: permScopes.value,
      endpoints: permEndpoints.value,
      ...(tools ? { tools } : {})
    })
    pendingAuths.value = pendingAuths.value.filter((item) => item.id !== activePending.value?.id)
    closePermModal()
    await loadAll()
    center.showToast(decision === 'approve' ? '已授权该 OAuth 客户端' : '已拒绝该 OAuth 授权请求')
  } catch (error) {
    center.showToast(error instanceof Error ? error.message : String(error))
  } finally {
    savingPerm.value = false
  }
}

async function savePermissions(): Promise<void> {
  savingPerm.value = true
  try {
    const tools = buildToolsFilter(permToolsAllow.value, permToolsDeny.value)
    if (permModalMode.value === 'grant' && activeGrant.value) {
      const res = await center.api.updateOAuthGrant(activeGrant.value.id, {
        scopes: permScopes.value,
        endpoints: permEndpoints.value.length > 0 ? permEndpoints.value : null,
        tools: tools ?? null
      })
      grants.value = grants.value.map((item) => (item.id === res.grant.id ? res.grant : item))
    } else if (permModalMode.value === 'apikey' && activeApiKey.value) {
      const res = await center.api.updateApiKey(activeApiKey.value.id, {
        scopes: permScopes.value,
        endpoints: permEndpoints.value.length > 0 ? permEndpoints.value : null,
        tools: tools ?? null
      })
      keys.value = keys.value.map((item) => (item.id === res.key.id ? res.key : item))
    }
    closePermModal()
    center.showToast(t('toast.saved'))
  } catch (error) {
    center.showToast(error instanceof Error ? error.message : String(error))
  } finally {
    savingPerm.value = false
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
</script>

<template>
  <div class="space-y-6">
    <!-- 待审批 OAuth 授权请求（高亮置顶） -->
    <Card v-if="pendingAuths.length > 0" class="overflow-hidden border-amber-300 bg-amber-50/40">
      <div class="flex items-center justify-between gap-3 border-b border-amber-200 px-5 py-4">
        <div class="flex items-center gap-2.5">
          <div
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-amber-300 bg-amber-100 text-amber-700"
          >
            <ShieldAlert class="h-4 w-4" />
          </div>
          <div>
            <h2 class="text-sm font-semibold text-amber-900">待审批 OAuth 授权请求 ({{ pendingAuths.length }})</h2>
            <p class="mt-0.5 text-xs text-amber-800/80">
              外部 MCP 客户端正在请求接入，可在批准前收窄其出口视图与工具权限。
            </p>
          </div>
        </div>
      </div>
      <div class="divide-y divide-amber-200/70">
        <div
          v-for="pending in pendingAuths"
          :key="pending.id"
          class="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div class="min-w-0 space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-xs font-semibold">{{ pending.clientName }}</span>
              <span
                v-for="scope in pending.scopes"
                :key="scope"
                class="rounded-full border border-amber-200 bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800"
              >
                {{ scope }}
              </span>
            </div>
            <p class="mono truncate text-[11px] text-muted-foreground">{{ pending.redirectUri }}</p>
          </div>
          <Button size="sm" @click="openPendingModal(pending)">配置并审批</Button>
        </div>
      </div>
    </Card>

    <!-- 卡片 1：全局出口鉴权策略 -->
    <Card class="overflow-hidden">
      <div class="flex gap-3 border-b p-5">
        <div
          class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
        >
          <Lock class="h-4 w-4" />
        </div>
        <div>
          <h2 class="text-sm font-semibold">全局出口鉴权策略</h2>
          <p class="mt-1 text-xs text-muted-foreground">
            统一控制本机 <code class="mono">/mcp/*</code>、公网中继与
            <code class="mono">/api/v1/*</code> 的访问鉴权方式。
          </p>
        </div>
      </div>

      <div class="space-y-3 p-5">
        <div class="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div>
            <span class="text-xs font-medium text-muted-foreground">{{ t('groups.auth.label') }}</span>
            <Select
              :model-value="defaultAuthMode"
              :options="authModeOptions"
              :disabled="savingDefaultAuth"
              class="mt-1.5"
              @update:model-value="saveDefaultAuth($event as EndpointAuthMode, defaultAllowOAuth)"
            />
          </div>
          <label
            v-if="defaultAuthMode !== 'none'"
            class="flex items-center gap-2 rounded-lg border bg-secondary/30 px-3 py-2 text-xs"
          >
            <Switch
              :model-value="defaultAllowOAuth"
              :disabled="savingDefaultAuth"
              @update:model-value="saveDefaultAuth(defaultAuthMode, $event)"
            />
            <span>{{ t('groups.auth.allowOAuthTitle') }}</span>
          </label>
        </div>
        <p class="text-[11px] leading-relaxed text-muted-foreground">{{ authModeHint }}</p>
      </div>
    </Card>

    <!-- 卡片 2：API Keys -->
    <Card class="overflow-hidden">
      <div class="flex flex-col gap-3 border-b p-5 sm:flex-row sm:items-center sm:justify-between">
        <div class="flex gap-3">
          <div
            class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
          >
            <KeyRound class="h-4 w-4" />
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h2 class="text-sm font-semibold">API Keys</h2>
              <span class="rounded-full border bg-secondary px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                {{ keys.length }}
              </span>
            </div>
            <p class="mt-1 text-xs text-muted-foreground">
              适用于脚本、CI、外部 Agent 或静态客户端。每个 Key 独立绑定 scope、可访问出口视图与工具级黑白名单。
            </p>
          </div>
        </div>
        <Button size="sm" @click="showForm = !showForm">
          <Plus class="h-3.5 w-3.5" />
          {{ t('settings.api.create') }}
        </Button>
      </div>

      <div class="space-y-4 p-5">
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
            <label class="block">
              <span class="text-xs font-medium text-muted-foreground">{{ t('settings.api.expiresAt') }}</span>
              <input v-model="formExpiresAt" type="date" class="field mono mt-1.5 text-xs" />
            </label>
          </div>

          <PrincipalPermissionEditor
            v-model:scopes="formScopes"
            v-model:endpoints="formEndpoints"
            v-model:tools-allow="formToolsAllow"
            v-model:tools-deny="formToolsDeny"
            :available-endpoints="endpoints"
            :available-servers="servers"
          />

          <div class="flex justify-end gap-2">
            <Button variant="outline" size="sm" @click="showForm = false">{{ t('common.cancel') }}</Button>
            <Button size="sm" :disabled="creating || !formName.trim()" @click="createKey">
              <KeyRound class="h-3.5 w-3.5" />
              {{ t('common.save') }}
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
                <span
                  v-if="item.tools?.allow?.length"
                  class="mono rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] text-emerald-700"
                >
                  + {{ item.tools.allow.join(', ') }}
                </span>
                <span
                  v-if="item.tools?.deny?.length"
                  class="mono rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] text-rose-700"
                >
                  - {{ item.tools.deny.join(', ') }}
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

            <div class="flex shrink-0 items-center gap-1">
              <Switch :model-value="item.enabled" @update:model-value="toggleEnabled(item, $event)" />
              <Button variant="ghost" size="sm" @click="openEditApiKeyModal(item)">
                <Pencil class="h-3.5 w-3.5" />
              </Button>
              <Button variant="ghost" size="sm" class="text-rose-600" @click="removeKey(item)">
                <Trash2 class="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Card>

    <!-- 卡片 3：OAuth 2.1 已授权客户端 -->
    <Card class="overflow-hidden">
      <div class="flex gap-3 border-b p-5">
        <div
          class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
        >
          <ShieldCheck class="h-4 w-4" />
        </div>
        <div>
          <div class="flex items-center gap-2">
            <h2 class="text-sm font-semibold">{{ t('settings.oauth.title') }}</h2>
            <span class="rounded-full border bg-secondary px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
              {{ grants.length }}
            </span>
          </div>
          <p class="mt-1 text-xs text-muted-foreground">
            通过 OAuth 2.1（PKCE）动态注册并获得授权的 MCP 客户端，可随时调整权限或撤销访问。
          </p>
        </div>
      </div>

      <div class="p-5">
        <div
          v-if="grants.length === 0"
          class="rounded-lg border border-dashed p-5 text-center text-xs text-muted-foreground"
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
                <span
                  v-if="grant.tools?.allow?.length"
                  class="mono rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] text-emerald-700"
                >
                  + {{ grant.tools.allow.join(', ') }}
                </span>
                <span
                  v-if="grant.tools?.deny?.length"
                  class="mono rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] text-rose-700"
                >
                  - {{ grant.tools.deny.join(', ') }}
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
            <div class="flex shrink-0 items-center gap-1">
              <Button variant="ghost" size="sm" @click="openEditGrantModal(grant)">
                <Pencil class="h-3.5 w-3.5" />
              </Button>
              <Button variant="ghost" size="sm" class="text-rose-600" @click="revokeGrant(grant)">
                <Trash2 class="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Card>

    <Modal
      :open="permModalMode !== null"
      :title="
        permModalMode === 'pending'
          ? `审批 OAuth 授权：${activePending?.clientName ?? ''}`
          : permModalMode === 'apikey'
            ? `编辑 API Key 权限：${activeApiKey?.name ?? ''}`
            : `编辑 OAuth 权限：${activeGrant?.clientName ?? ''}`
      "
      description="统一通过 scope、出口视图与工具级权限控制客户端访问范围。"
      width="lg"
      @close="closePermModal"
    >
      <PrincipalPermissionEditor
        v-model:scopes="permScopes"
        v-model:endpoints="permEndpoints"
        v-model:tools-allow="permToolsAllow"
        v-model:tools-deny="permToolsDeny"
        :available-endpoints="endpoints"
        :available-servers="servers"
      />
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <Button variant="outline" size="sm" @click="closePermModal">{{ t('common.cancel') }}</Button>
          <template v-if="permModalMode === 'pending'">
            <Button variant="outline" size="sm" :disabled="savingPerm" @click="submitPendingDecision('deny')">
              拒绝
            </Button>
            <Button size="sm" :disabled="savingPerm" @click="submitPendingDecision('approve')">允许并授权</Button>
          </template>
          <Button v-else size="sm" :disabled="savingPerm" @click="savePermissions">
            {{ t('common.save') }}
          </Button>
        </div>
      </template>
    </Modal>
  </div>
</template>
