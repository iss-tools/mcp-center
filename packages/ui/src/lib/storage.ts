/**
 * 通用前端偏好存储契约：
 * - 同步实现可直接适配 localStorage / sessionStorage / 内存对象；
 * - 异步实现可适配 IndexedDB / Electron IPC / 远端用户配置接口。
 */
export interface StorageAdapter<T extends string = string> {
  get: () => T | null | undefined | Promise<T | null | undefined>
  set: (value: T) => void | Promise<void>
}

export type LocaleStorageAdapter = StorageAdapter<string>
export type ThemeStorageAdapter = StorageAdapter<string>

export function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as PromiseLike<T>).then === 'function'
  )
}
