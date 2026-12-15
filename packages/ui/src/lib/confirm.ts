import { useI18n } from '@/composables/useI18n'

/** 删除确认：浏览器原生 confirm 比「点两次按钮」明确，也少一处易忘的状态。 */
export function confirmDelete(label: string, detail: string): boolean {
  const { t } = useI18n()
  return window.confirm(t('common.confirmDelete', { label, detail }))
}
