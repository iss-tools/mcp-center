import type { ApiRouter } from '../router.js'

/** 临时文件存储状态与手动清理接口。 */
export function registerTempFileRoutes(router: ApiRouter): void {
  router.add('GET', '/api/temp-files', ({ runtime, send }) => {
    send(200, runtime.tempFiles.stats())
  })

  router.add('POST', '/api/temp-files/cleanup', ({ runtime, send }) => {
    const report = runtime.tempFiles.cleanup()
    send(200, { ok: true, report, stats: runtime.tempFiles.stats() })
  })
}
