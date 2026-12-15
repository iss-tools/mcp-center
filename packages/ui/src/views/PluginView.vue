<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { ArrowRight, Blocks, ShieldCheck } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Modal } from '@/components/ui/modal'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { localizedPluginDesc, localizedPluginSummary } from '@/lib/i18n-entities'
import { pluginConfig, type PluginInfo, type PolicyConfig } from '@/types'

const PolicyGuardPanel = defineAsyncComponent(() => import('@/views/plugins/PolicyGuardPanel.vue'))

const center = useCenter()
const { t } = useI18n()
const plugins = center.plugins
const selected = ref('')
const saving = ref(false)
const panel = ref<{ save: () => Promise<boolean> } | null>(null)

const panels: Record<string, unknown> = { 'policy-guard': PolicyGuardPanel }

const current = computed(() => plugins.value.find((item) => item.name === selected.value))

function hasPanelFor(name: string): boolean {
  return Boolean(panels[name])
}

const hasPanel = computed(() => hasPanelFor(selected.value))

const icons: Record<string, typeof Blocks> = { 'policy-guard': ShieldCheck }

function iconOf(name: string): typeof Blocks {
  return icons[name] ?? Blocks
}

function configOf(name: string): Record<string, unknown> | undefined {
  const config = center.config.value?.plugins?.[name]
  return config && typeof config === 'object' ? (config as Record<string, unknown>) : undefined
}

function canToggle(name: string): boolean {
  return typeof configOf(name)?.enabled === 'boolean'
}

function isEnabled(plugin: PluginInfo): boolean {
  const config = configOf(plugin.name)
  return typeof config?.enabled === 'boolean' ? Boolean(config.enabled) : plugin.enabled
}

async function toggle(plugin: PluginInfo, value: boolean): Promise<void> {
  await center.saveConfig({
    plugins: { [plugin.name]: { enabled: value } }
  })
}

function open(name: string): void {
  selected.value = name
}

function close(): void {
  selected.value = ''
  void center.refresh()
}

function goTo(tab: string): void {
  close()
  window.location.hash = tab
}

async function savePanel(): Promise<void> {
  saving.value = true
  try {
    if (await panel.value?.save()) close()
  } finally {
    saving.value = false
  }
}

function descriptionOf(plugin: PluginInfo): string {
  return localizedPluginDesc(plugin)
}

function summaryOf(plugin: PluginInfo): string | undefined {
  const cfg =
    plugin.name === 'policy-guard' ? pluginConfig<PolicyConfig>(center.config.value, 'policy-guard') : undefined
  return localizedPluginSummary(plugin, cfg)
}

function prettyConfig(name: string): string {
  return JSON.stringify(configOf(name) ?? {}, null, 2)
}
</script>

<template>
  <div class="space-y-6">
    <Card class="overflow-hidden">
      <div class="flex flex-col gap-4 border-b p-5 lg:flex-row lg:items-center lg:justify-between">
        <div class="flex gap-4">
          <div
            class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border bg-emerald-50 text-emerald-600"
          >
            <Blocks class="h-5 w-5" />
          </div>
          <div class="min-w-0">
            <h2 class="text-base font-semibold">{{ t('plugins.title') }}</h2>
            <p class="mt-1 max-w-2xl text-sm text-muted-foreground">{{ t('plugins.desc') }}</p>
            <p class="mt-2 text-xs text-muted-foreground">
              {{
                t('plugins.summary', {
                  total: plugins.length,
                  enabled: plugins.filter((item) => isEnabled(item)).length
                })
              }}
            </p>
          </div>
        </div>
      </div>

      <div v-if="!plugins.length" class="p-10 text-center text-sm text-muted-foreground">{{ t('plugins.empty') }}</div>

      <div v-else class="divide-y">
        <div
          v-for="plugin in plugins"
          :key="plugin.name"
          class="grid gap-4 p-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start"
        >
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <component :is="iconOf(plugin.name)" class="h-4 w-4 shrink-0 text-muted-foreground" />
              <span class="text-sm font-semibold">{{ plugin.name }}</span>
              <span class="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground"
                >v{{ plugin.version }}</span
              >
              <span
                class="rounded-full border px-2 py-0.5 text-[10px]"
                :class="
                  isEnabled(plugin)
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                "
              >
                {{ isEnabled(plugin) ? t('common.enabled') : t('common.disabled') }}
              </span>
            </div>
            <p class="mt-1.5 text-xs text-muted-foreground">{{ descriptionOf(plugin) }}</p>
            <p v-if="summaryOf(plugin)" class="mt-1 text-[11px] text-muted-foreground">{{ summaryOf(plugin) }}</p>
          </div>

          <div class="flex flex-wrap items-center gap-2 lg:justify-end">
            <label v-if="canToggle(plugin.name)" class="mr-1 flex items-center gap-2 text-xs">
              <Switch
                :model-value="isEnabled(plugin)"
                :disabled="center.busy.value"
                @update:model-value="(value: boolean) => toggle(plugin, value)"
              />
              <span>{{ isEnabled(plugin) ? t('common.enabled') : t('common.disabled') }}</span>
            </label>
            <Button variant="outline" size="sm" @click="open(plugin.name)">
              {{ hasPanelFor(plugin.name) ? t('common.configure') : t('common.detail') }}
              <ArrowRight class="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </Card>

    <Card class="p-5 text-xs text-muted-foreground">{{ t('plugins.footerTip') }}</Card>

    <Modal
      :open="Boolean(selected)"
      :title="current ? t('plugins.modal.title', { name: current.name }) : t('plugins.modal.defaultTitle')"
      :description="current ? descriptionOf(current) : undefined"
      width="xl"
      @close="close"
    >
      <template v-if="current">
        <PolicyGuardPanel v-if="selected === 'policy-guard'" ref="panel" @navigate="goTo" />

        <div v-else class="space-y-4">
          <div class="rounded-lg border bg-secondary/30 px-4 py-3">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-xs font-medium">v{{ current.version }}</span>
              <span
                class="rounded-full border px-2 py-0.5 text-[10px]"
                :class="
                  isEnabled(current)
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                "
              >
                {{ isEnabled(current) ? t('common.enabled') : t('common.disabled') }}
              </span>
            </div>
            <p v-if="summaryOf(current)" class="mt-1.5 text-[11px] text-muted-foreground">{{ summaryOf(current) }}</p>
            <p class="mt-2 text-[11px] text-muted-foreground">{{ t('plugins.modal.noPanel') }}</p>
          </div>
          <pre class="mono max-h-[420px] overflow-auto rounded-lg bg-secondary/60 p-3 text-[11px]">{{
            prettyConfig(current.name)
          }}</pre>
        </div>
      </template>

      <template #footer>
        <p class="text-[11px] text-muted-foreground">
          {{ hasPanel ? t('plugins.modal.footerPanel') : t('plugins.modal.footerReadonly') }}
        </p>
        <div class="flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" @click="close">
            {{ hasPanel ? t('common.cancel') : t('common.close') }}
          </Button>
          <Button v-if="hasPanel" size="sm" :disabled="saving" @click="savePanel">{{ t('plugins.modal.save') }}</Button>
        </div>
      </template>
    </Modal>
  </div>
</template>
