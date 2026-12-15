import { shallowReactive } from 'vue'
import type { LocaleCode } from '@/types'
import { en } from './en'
import type { MessageKey } from './zh-CN'

export { en, type MessageKey }
export type MessageDict = Record<MessageKey, string>

type LocaleLoader = () => Promise<MessageDict>

const LOCALE_LOADERS: Record<LocaleCode, LocaleLoader> = {
  en: async () => en,
  'zh-CN': () => import('./zh-CN').then((m) => m.zhCN),
  ko: () => import('./langs/ko').then((m) => m.ko),
  ja: () => import('./langs/ja').then((m) => m.ja),
  fr: () => import('./langs/fr').then((m) => m.fr),
  ru: () => import('./langs/ru').then((m) => m.ru),
  de: () => import('./langs/de').then((m) => m.de),
  id: () => import('./langs/id').then((m) => m.id),
  tl: () => import('./langs/tl').then((m) => m.tl),
  sq: () => import('./langs/sq').then((m) => m.sq),
  tr: () => import('./langs/tr').then((m) => m.tr),
  my: () => import('./langs/my').then((m) => m.my),
  th: () => import('./langs/th').then((m) => m.th),
  vi: () => import('./langs/vi').then((m) => m.vi),
  pl: () => import('./langs/pl').then((m) => m.pl),
  pt: () => import('./langs/pt').then((m) => m.pt)
}

export const LOADED_MESSAGES = shallowReactive<Partial<Record<LocaleCode, MessageDict>>>({
  en
})

const inflight = new Map<LocaleCode, Promise<MessageDict>>()

export async function loadLocaleMessages(code: LocaleCode): Promise<MessageDict> {
  const cached = LOADED_MESSAGES[code]
  if (cached) return cached
  const pending = inflight.get(code)
  if (pending) return pending

  const promise = LOCALE_LOADERS[code]()
    .then((dict) => {
      LOADED_MESSAGES[code] = dict
      inflight.delete(code)
      return dict
    })
    .catch((err) => {
      inflight.delete(code)
      throw err
    })

  inflight.set(code, promise)
  return promise
}
