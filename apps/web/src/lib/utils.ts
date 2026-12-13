import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { useI18n } from '@/composables/useI18n'

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>()
const timeFormatters = new Map<string, Intl.DateTimeFormat>()

function getDateTimeFormatter(locale: string): Intl.DateTimeFormat {
  let formatter = dateTimeFormatters.get(locale)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    })
    dateTimeFormatters.set(locale, formatter)
  }
  return formatter
}

function getTimeFormatter(locale: string): Intl.DateTimeFormat {
  let formatter = timeFormatters.get(locale)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    })
    timeFormatters.set(locale, formatter)
  }
  return formatter
}

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatTime(value: string | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const { locale } = useI18n()
  return getDateTimeFormatter(locale.value).format(date)
}

export function shortTime(value: string | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const { locale } = useI18n()
  return getTimeFormatter(locale.value).format(date)
}

export function decisionLabel(value: string | undefined): string {
  const { t } = useI18n()
  if (value === 'allow') return t('common.allow')
  if (value === 'deny') return t('common.deny')
  if (value === 'ask') return t('common.ask')
  return value ?? '—'
}
