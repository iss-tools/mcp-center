import { ApiRouter } from '../router.js'
import { registerApiKeyRoutes } from './api-keys.js'
import { registerConfigRoutes } from './config.js'
import { registerEndpointRoutes } from './endpoints.js'
import { registerIngressRoutes } from './ingress.js'
import { registerOAuthRoutes } from './oauth.js'
import { registerPolicyRoutes } from './policy.js'
import { registerRelayRoutes } from './relay.js'
import { registerServerRoutes } from './servers.js'
import { registerStateRoutes } from './state.js'
import { registerTempFileRoutes } from './temp-files.js'
import { registerToolRoutes } from './tools.js'

/** 组装控制台 API 路由。新增接口时只在对应领域文件里加一条。 */
export function createApiRouter(): ApiRouter {
  const router = new ApiRouter()
  registerStateRoutes(router)
  registerServerRoutes(router)
  registerToolRoutes(router)
  registerTempFileRoutes(router)
  registerPolicyRoutes(router)
  registerEndpointRoutes(router)
  registerApiKeyRoutes(router)
  registerOAuthRoutes(router)
  registerConfigRoutes(router)
  registerRelayRoutes(router)
  registerIngressRoutes(router)
  return router
}
