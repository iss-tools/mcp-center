import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

// 控制台端口与中继 MCP 地址都可用环境变量覆盖，便于在别的端口上验证。
const API = `http://127.0.0.1:${process.env.MCP_CENTER_UI_PORT ?? 8899}`
const MCP = process.env.MCP_CENTER_E2E_MCP ?? 'http://127.0.0.1:8787/mcp?channel=testchannel123'
const HERE = path.dirname(fileURLToPath(import.meta.url))

const WRITE_HEADERS = { 'content-type': 'application/json', 'x-mcp-center': '1' }

// 中继出口恒视作远端访问，未携带凭证时应返回 401。
const unauthRelay = await fetch(MCP, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
})
assert.equal(unauthRelay.status, 401, '未携带凭证通过中继访问应返回 401')
console.log('✓ 中继出口未携带凭证时返回 401')

const createdKey = await fetch(`${API}/api/api-keys`, {
  method: 'POST',
  headers: WRITE_HEADERS,
  body: JSON.stringify({ name: 'e2e' })
})
const createdKeyText = await createdKey.text()
assert.equal(createdKey.status, 201, createdKeyText)
const { key: e2eKey, token: e2eToken } = JSON.parse(createdKeyText)
assert.ok(e2eKey?.id && e2eToken, '创建 E2E API Key 应返回 id 与 token')
const RELAY_AUTH_HEADERS = { authorization: `Bearer ${e2eToken}` }
console.log('✓ 已创建 E2E 专用 API Key')

const transport = new StreamableHTTPClientTransport(new URL(MCP), {
  requestInit: { headers: RELAY_AUTH_HEADERS }
})
const client = new Client({ name: 'mcp-center-e2e', version: '1.0.0' })
await client.connect(transport)

function text(result) {
  return (
    result.content
      ?.map((item) => item.text)
      .filter(Boolean)
      .join('\n') ?? ''
  )
}

async function toolNames() {
  const tools = await client.listTools()
  return tools.tools.map((tool) => tool.name)
}

const names = await toolNames()
for (const expected of [
  'files__fs_list',
  'files__fs_read',
  'files__fs_write',
  'shell__sh_run',
  'git__git_status',
  'center__policy_check'
]) {
  assert.ok(names.includes(expected), `缺少工具 ${expected}`)
}
console.log(`✓ 通过中继聚合 ${names.length} 个工具，前缀按工具集拆分（files__ / shell__ / git__ / center__）`)

const echo = await client.callTool({ name: 'center__probe_echo', arguments: { msg: 'hello center' } })
assert.equal(text(echo), 'hello center')
console.log('✓ probe_echo 回显正常')

const writeResult = await client.callTool({
  name: 'files__fs_write',
  arguments: { path: 'hello.txt', content: 'hello center\nsecond line\n' }
})
assert.ok(!writeResult.isError, text(writeResult))
console.log('✓ fs_write 写入工作区')

const readResult = await client.callTool({
  name: 'files__fs_read',
  arguments: { path: 'hello.txt', numbered: true }
})
assert.ok(text(readResult).includes('hello center'))
console.log('✓ fs_read 读取文件')

const editResult = await client.callTool({
  name: 'files__fs_edit',
  arguments: { path: 'hello.txt', oldText: 'hello center', newText: 'hello gateway' }
})
assert.ok(!editResult.isError, text(editResult))
const reread = await client.callTool({ name: 'files__fs_read', arguments: { path: 'hello.txt' } })
assert.ok(text(reread).includes('hello gateway'))
console.log('✓ fs_edit 精确替换')

const listResult = await client.callTool({ name: 'files__fs_list', arguments: {} })
assert.ok(text(listResult).includes('hello.txt'))
console.log('✓ fs_list 列出目录')

const safePolicy = await client.callTool({
  name: 'center__policy_check',
  arguments: { command: 'ls -la' }
})
assert.ok(text(safePolicy).includes('"allow"'))
const dangerPolicy = await client.callTool({
  name: 'center__policy_check',
  arguments: { command: 'rm -rf /' }
})
assert.ok(text(dangerPolicy).includes('"deny"'))
console.log('✓ policy_check 正确判定 allow / deny')

const denied = await client.callTool({ name: 'shell__sh_run', arguments: { command: 'rm -rf /' } })
assert.ok(denied.isError, '危险命令应被拒绝')
assert.ok(text(denied).includes('策略拒绝'))
console.log('✓ 危险命令被策略直接拒绝')

// ---- 策略试算与统一规则：内置源同样吃 MCP 级规则 ----
const simulateDanger = await fetch(`${API}/api/policy/evaluate`, {
  method: 'POST',
  headers: WRITE_HEADERS,
  body: JSON.stringify({ serverId: 'shell', tool: 'sh_run', command: 'rm -rf /' })
})
const simulatedDanger = await simulateDanger.json()
assert.equal(simulatedDanger.decision, 'deny', '试算应判定为拒绝')
assert.ok(simulatedDanger.ruleId, '试算应给出命中的规则 id')
assert.ok(Array.isArray(simulatedDanger.steps) && simulatedDanger.steps.length > 0, '试算应返回判定过程')
console.log(`✓ 策略试算给出结论与命中规则（${simulatedDanger.ruleId}）`)

const simulateSafe = await (
  await fetch(`${API}/api/policy/evaluate`, {
    method: 'POST',
    headers: WRITE_HEADERS,
    body: JSON.stringify({ serverId: 'shell', tool: 'sh_run', command: 'ls -la' })
  })
).json()
assert.equal(simulateSafe.decision, 'allow', '只读命令应放行')

const simulateExternal = await (
  await fetch(`${API}/api/policy/evaluate`, {
    method: 'POST',
    headers: WRITE_HEADERS,
    body: JSON.stringify({ tool: 'delete_file' })
  })
).json()
assert.equal(simulateExternal.decision, 'allow', '外部 MCP 没有命中规则时应放行')
console.log('✓ 试算对放行 / 拒绝两种结论都成立')

const stats = await (await fetch(`${API}/api/policy/stats`)).json()
assert.ok(Array.isArray(stats.rules), '统计接口应返回规则命中列表')
console.log(`✓ 规则命中统计可用（${stats.rules.length} 条规则有命中记录）`)

// 内置源以前完全不吃 serverRules，现在与非内置走同一条判定。
const policyBefore = (await (await fetch(`${API}/api/state`)).json()).config.plugins['policy-guard']
try {
  const patched = await fetch(`${API}/api/config`, {
    method: 'PUT',
    headers: WRITE_HEADERS,
    body: JSON.stringify({
      plugins: {
        'policy-guard': {
          rules: [
            ...policyBefore.rules,
            {
              id: 'e2e-deny-shell',
              note: 'e2e：内置源也要被 MCP 规则拦住',
              match: { mcp: ['shell'], tool: ['sh_run'] },
              decision: 'deny'
            }
          ]
        }
      }
    })
  })
  assert.equal(patched.status, 200, await patched.text())

  const blocked = await (
    await fetch(`${API}/api/tools/call`, {
      method: 'POST',
      headers: WRITE_HEADERS,
      body: JSON.stringify({ server: 'shell', tool: 'sh_run', arguments: { command: 'ls -la' } })
    })
  ).json()
  assert.equal(blocked.ok, false, '内置调用应被 MCP 级规则拒绝')
  assert.ok(String(blocked.result?.content?.[0]?.text ?? '').includes('策略拒绝'), '应透出策略拒绝原因')
  console.log('✓ 内置源同样被 MCP 级规则拦住')
} finally {
  await fetch(`${API}/api/config`, {
    method: 'PUT',
    headers: WRITE_HEADERS,
    body: JSON.stringify({ plugins: { 'policy-guard': { rules: policyBefore.rules } } })
  })
}

const restored = await (
  await fetch(`${API}/api/tools/call`, {
    method: 'POST',
    headers: WRITE_HEADERS,
    body: JSON.stringify({ server: 'shell', tool: 'sh_run', arguments: { command: 'ls -la' } })
  })
).json()
assert.equal(restored.ok, true, '撤掉规则后应恢复放行')
console.log('✓ 撤掉规则后恢复放行')

// ---- 连接设置里的授权目录：增 / 改 / 删，且不冲掉规则表 ----
const beforeDirs = (await (await fetch(`${API}/api/state`)).json()).config
const rootsBefore = beforeDirs.plugins['policy-guard'].roots
const rulesBefore = beforeDirs.plugins['policy-guard'].rules
const extraDir = path.join(HERE, '..', '..', 'docs')
try {
  const edited = [
    ...rootsBefore.map((root, index) => (index === 0 ? { ...root, mode: 'ro' } : root)),
    { path: extraDir, mode: 'rw' }
  ]
  const saved = await fetch(`${API}/api/config`, {
    method: 'PUT',
    headers: WRITE_HEADERS,
    // 模拟连接设置页：只提交 roots + 顶层字段，规则表由服务端 fallback 兜底。
    body: JSON.stringify({ uiPort: beforeDirs.uiPort, plugins: { 'policy-guard': { roots: edited } } })
  })
  assert.equal(saved.status, 200, await saved.text())
  const after = (await (await fetch(`${API}/api/state`)).json()).config.plugins['policy-guard']
  assert.equal(after.roots.length, rootsBefore.length + 1, '新增目录应写入')
  assert.equal(after.roots[0].mode, 'ro', '修改目录读写模式应写入')
  assert.equal(after.roots.at(-1).path, extraDir, '新增目录路径应写入')
  assert.deepEqual(
    after.rules.map((rule) => rule.id),
    rulesBefore.map((rule) => rule.id),
    '规则表不应被 roots 补丁冲掉'
  )
  console.log('✓ 连接设置可增改授权目录，且规则表不受影响')

  const emptied = await fetch(`${API}/api/config`, {
    method: 'PUT',
    headers: WRITE_HEADERS,
    body: JSON.stringify({ plugins: { 'policy-guard': { roots: [] } } })
  })
  assert.equal(emptied.status, 200, await emptied.text())
  const emptyState = (await (await fetch(`${API}/api/state`)).json()).config.plugins['policy-guard']
  assert.deepEqual(emptyState.roots, [], '删光目录应保持为空，而不是被默认工作区根顶回来')
  console.log('✓ 删光授权目录后保持为空')

  const outside = await (
    await fetch(`${API}/api/policy/evaluate`, {
      method: 'POST',
      headers: WRITE_HEADERS,
      body: JSON.stringify({ serverId: 'files', tool: 'fs_read', targetPath: '/tmp/outside-e2e.txt' })
    })
  ).json()
  assert.equal(outside.decision, 'ask', '没有授权目录时路径应判为目录外并走 outsideRoots')
  console.log('✓ 目录删空后试算按「目录外」判定')
} finally {
  await fetch(`${API}/api/config`, {
    method: 'PUT',
    headers: WRITE_HEADERS,
    body: JSON.stringify({
      uiPort: beforeDirs.uiPort,
      plugins: { 'policy-guard': { roots: rootsBefore } }
    })
  })
}

// ---- 注册一个外部 stdio MCP，验证「注册 → 目录 → 调用 → 删除」闭环 ----
const fixture = path.join(HERE, 'fixtures', 'echo-mcp.mjs')
const created = await fetch(`${API}/api/servers`, {
  method: 'POST',
  headers: WRITE_HEADERS,
  body: JSON.stringify({
    id: 'echo',
    name: '回显 MCP',
    transport: 'stdio',
    command: process.execPath,
    args: [fixture],
    enabled: true,
    expose: true,
    timeoutMs: 15000
  })
})
assert.equal(created.status, 201, await created.text())
console.log('✓ 注册 stdio MCP echo')

let registered = []
for (let attempt = 0; attempt < 50; attempt += 1) {
  registered = await toolNames()
  if (registered.includes('echo__echo')) break
  await new Promise((resolve) => setTimeout(resolve, 200))
}
assert.ok(registered.includes('echo__echo'), '注册后目录里应出现 echo__echo')
assert.ok(registered.includes('echo__add'), '注册后目录里应出现 echo__add')

// 每个 MCP 自带一个出口：/mcp/<id> 只有这一条，且工具名是裸名
const listed = await (await fetch(`${API}/api/servers`)).json()
const echoEntry = listed.servers.find((item) => item.id === 'echo')
assert.ok(echoEntry, '列表里应出现 echo')
assert.equal(echoEntry.endpoint.path, '/mcp/echo')
assert.ok(echoEntry.endpoint.enabled, 'echo 的自带出口应可用')
assert.ok(echoEntry.toolNames.includes('echo'), '自带出口应带上这个 MCP 的工具名')

const direct = new Client({ name: 'mcp-center-e2e-direct', version: '1.0.0' })
await direct.connect(new StreamableHTTPClientTransport(new URL(`${API}/mcp/echo`)))
const directTools = (await direct.listTools()).tools.map((tool) => tool.name)
assert.ok(directTools.includes('echo'), `自带出口应是裸工具名，实际：${directTools.join(',')}`)
assert.ok(!directTools.some((name) => name.includes('__')), '单 MCP 出口不该带前缀')
const directSum = await direct.callTool({ name: 'add', arguments: { a: 20, b: 22 } })
assert.equal(text(directSum), '42')
await direct.close()
console.log('✓ /mcp/echo 只暴露这一条 MCP，工具名为裸名')

// 同一个频道承载多个出口：公网地址靠 &endpoint= 区分，不必为每条 MCP 开一条隧道
const viaRelay = new Client({ name: 'mcp-center-e2e-relay-endpoint', version: '1.0.0' })
await viaRelay.connect(
  new StreamableHTTPClientTransport(new URL(`${MCP}&endpoint=echo`), {
    requestInit: { headers: RELAY_AUTH_HEADERS }
  })
)
const relayTools = (await viaRelay.listTools()).tools.map((tool) => tool.name)
assert.ok(relayTools.includes('echo'), `中继的 echo 出口应拿到裸工具名，实际：${relayTools.join(',')}`)
assert.ok(!relayTools.some((name) => name.includes('__')), '单 MCP 出口经中继也不该带前缀')
const relaySum = await viaRelay.callTool({ name: 'add', arguments: { a: 40, b: 2 } })
assert.equal(text(relaySum), '42')
await viaRelay.close()
console.log('✓ 中继按 endpoint 路由：同一频道可挂多个出口')

// 不存在的出口要明确报错，而不是等到超时
const missing = await fetch(`${MCP}&endpoint=nope`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...RELAY_AUTH_HEADERS
  },
  body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list' })
})
const missingBody = await missing.text()
assert.ok(missingBody.includes('-32602'), `不存在的出口应回 -32602，实际：${missingBody.slice(0, 200)}`)
console.log('✓ 不存在的出口返回 -32602')

const endpointList = await (await fetch(`${API}/api/endpoints`)).json()
const kinds = new Map(endpointList.endpoints.map((item) => [item.id, item.kind]))
assert.equal(kinds.get('echo'), 'mcp', 'MCP 自带出口的 kind 应为 mcp')
assert.equal(kinds.get('all'), 'group', '默认全量出口的 kind 应为 group')

const addResult = await client.callTool({ name: 'echo__add', arguments: { a: 2, b: 40 } })
assert.equal(text(addResult), '42')
console.log('✓ 调用外部 MCP 工具 echo__add → 42')

// MCP 在运行中新增工具并上报 tools/list_changed：中心应自动刷新目录
await client.callTool({ name: 'echo__add_tool', arguments: {} })
let dynamic = []
for (let attempt = 0; attempt < 50; attempt += 1) {
  dynamic = await toolNames()
  if (dynamic.includes('echo__dynamic')) break
  await new Promise((resolve) => setTimeout(resolve, 100))
}
assert.ok(dynamic.includes('echo__dynamic'), 'tools/list_changed 后目录应自动出现 echo__dynamic')
const dynamicResult = await client.callTool({ name: 'echo__dynamic', arguments: {} })
assert.equal(text(dynamicResult), 'dynamic ok')
console.log('✓ MCP tools/list_changed 触发目录自动刷新（无需手动刷新）')

const removed = await fetch(`${API}/api/servers/echo`, { method: 'DELETE', headers: WRITE_HEADERS })
assert.equal(removed.status, 200, await removed.text())
const afterDelete = await toolNames()
assert.ok(!afterDelete.includes('echo__echo'), '删除后工具应从目录消失')
console.log('✓ 删除 MCP 后工具从目录消失')

// 配置接口拒收注册表字段：MCP 列表只能走 /api/servers
const guarded = await fetch(`${API}/api/config`, {
  method: 'PUT',
  headers: WRITE_HEADERS,
  body: JSON.stringify({ servers: [] })
})
assert.equal(guarded.status, 400, '配置接口不应接受 servers 字段')
console.log('✓ 配置接口拒绝直接改注册表（400）')

// ---- 审批链路 ----
const pendingCall = client.callTool({
  name: 'shell__sh_run',
  arguments: { command: 'git push --dry-run' }
})

let approval
for (let attempt = 0; attempt < 60; attempt += 1) {
  const response = await fetch(`${API}/api/approvals`)
  const data = await response.json()
  approval = data.pending.find((item) => item.command?.includes('git push'))
  if (approval) break
  await new Promise((resolve) => setTimeout(resolve, 200))
}
assert.ok(approval, '未生成待审批请求')
console.log(`✓ 需要确认的命令进入审批队列（${approval.id.slice(0, 8)}）`)

const approve = await fetch(`${API}/api/approvals/${approval.id}`, {
  method: 'POST',
  headers: WRITE_HEADERS,
  body: JSON.stringify({ decision: 'allow' })
})
assert.equal(approve.status, 200)
console.log('✓ 通过控制 API 批准操作')

const approvedResult = await pendingCall
assert.ok(!text(approvedResult).includes('用户拒绝了该操作'), text(approvedResult))
console.log('✓ 审批通过后工具继续执行')

const state = await (await fetch(`${API}/api/state`)).json()
assert.ok(state.logs.length >= 6, '审计日志数量不足')
assert.ok(state.logs.some((entry) => entry.decision === 'deny'))
assert.ok(state.logs.some((entry) => entry.approvalId === approval.id))
for (const source of ['files', 'git', 'shell', 'center']) {
  assert.ok(
    state.catalog.some((tool) => tool.serverId === source),
    `目录里应有内置源 ${source}`
  )
}
assert.ok(
  state.endpoints.some((item) => item.id === 'all' && item.kind === 'group'),
  '应有一个默认全量出口'
)
assert.ok(
  state.endpoints.some((item) => item.id === 'files' && item.kind === 'mcp'),
  '内置工具集也应有一条自带出口'
)
console.log(
  `✓ 控制 API 状态正常：${state.logs.length} 条日志，${state.status.toolCount} 个工具，${state.endpoints.length} 个出口`
)

// ---- 批量注册：整批成功 / 整批失败（不留半条） ----
const imported = await fetch(`${API}/api/servers/import`, {
  method: 'POST',
  headers: WRITE_HEADERS,
  body: JSON.stringify({
    servers: [{ id: 'echo2', name: '回显 MCP', transport: 'stdio', command: process.execPath, args: [fixture] }]
  })
})
assert.equal(imported.status, 201, await imported.text())
let idsAfterImport = (await (await fetch(`${API}/api/servers`)).json()).servers.map((item) => item.id)
assert.ok(idsAfterImport.includes('echo2'), '批量注册后应出现 echo2')
console.log('✓ 批量注册一条 MCP')

const badImport = await fetch(`${API}/api/servers/import`, {
  method: 'POST',
  headers: WRITE_HEADERS,
  body: JSON.stringify({
    servers: [
      { id: 'echo3', transport: 'stdio', command: process.execPath, args: [fixture] },
      { id: 'Bad Id', transport: 'stdio', command: process.execPath, args: [fixture] }
    ]
  })
})
assert.equal(badImport.status, 400, '非法 id 应让整批失败')
const idsAfterBad = (await (await fetch(`${API}/api/servers`)).json()).servers.map((item) => item.id)
assert.ok(!idsAfterBad.includes('echo3'), '整批失败时不该写入任何一条')
console.log('✓ 批量注册任一条非法则整批不写入')

// ---- 能力面：resources / prompts 也要被发现层采集到 ----
const rich = path.join(HERE, 'fixtures', 'rich-mcp.mjs')
const richCreated = await fetch(`${API}/api/servers`, {
  method: 'POST',
  headers: WRITE_HEADERS,
  body: JSON.stringify({
    id: 'rich',
    name: '多能力 MCP',
    transport: 'stdio',
    command: process.execPath,
    args: [rich],
    timeoutMs: 15000
  })
})
assert.equal(richCreated.status, 201, await richCreated.text())

let richEntry
for (let attempt = 0; attempt < 50; attempt += 1) {
  const list = (await (await fetch(`${API}/api/servers`)).json()).servers
  richEntry = list.find((item) => item.id === 'rich')
  if (richEntry?.capabilities?.resources?.length) break
  await new Promise((resolve) => setTimeout(resolve, 200))
}
assert.equal(richEntry?.capabilities?.tools?.length, 1, '应采集到 1 个工具')
assert.equal(richEntry?.capabilities?.resources?.length, 2, '应采集到 2 个资源')
assert.equal(richEntry?.capabilities?.prompts?.length, 1, '应采集到 1 个提示词')
assert.ok(richEntry.capabilities.tools[0].inputSchema.properties?.query, '工具明细应带参数结构，供详情页展示')
assert.equal(richEntry.capabilities.prompts[0].arguments[0].name, 'text', '提示词参数应带名字')
console.log('✓ 详情能力面：工具带参数结构，资源与提示词被采集')

// 策略面板按 guard 字段裁剪每个来源的规则表单，不能凭前端猜来源类型。
const guardList = (await (await fetch(`${API}/api/servers`)).json()).servers
const guardOf = (id) => guardList.find((item) => item.id === id)?.capabilities?.guard
assert.ok(guardOf('shell')?.includes('command'), 'shell 应上报命令字段')
assert.ok(guardOf('git')?.includes('command'), 'git 应上报命令字段')
assert.ok(guardOf('files')?.includes('path'), 'files 应上报路径字段')
assert.ok(!guardOf('files')?.includes('command'), 'files 不上报命令，其分组不该出现命令正则')
assert.deepEqual(guardOf('rich'), [], '外部 MCP 不上报操作级字段')
console.log('✓ 每个来源可上报的判定字段由运行时给出，files 无命令、外部源为空')

const richRemoved = await fetch(`${API}/api/servers/rich`, { method: 'DELETE', headers: WRITE_HEADERS })
assert.equal(richRemoved.status, 200, await richRemoved.text())

// 工具调试接口：既是控制台「工具调试」页的后端，也是用 HTTP 直接调工具的正式入口。
const debugTools = await (await fetch(`${API}/api/tools`)).json()
assert.ok(
  debugTools.tools.some((tool) => tool.qualified === 'files__fs_list'),
  '全量清单应包含 files__fs_list'
)

const directCall = await (
  await fetch(`${API}/api/tools/call`, {
    method: 'POST',
    headers: WRITE_HEADERS,
    body: JSON.stringify({ server: 'files', tool: 'fs_list', arguments: {} })
  })
).json()
assert.equal(directCall.ok, true)
assert.ok(text(directCall.result).includes('hello.txt'), '直调应返回目录内容')
console.log('✓ 调试接口按源直调工具（不需要 MCP 会话）')

const scoped = await (await fetch(`${API}/api/tools?endpoint=files`)).json()
assert.deepEqual(
  scoped.tools.map((tool) => tool.qualified),
  [
    'fs_list',
    'fs_tree',
    'fs_stat',
    'fs_find',
    'fs_search',
    'fs_read',
    'fs_write',
    'fs_append',
    'fs_edit',
    'fs_mkdir',
    'fs_move',
    'fs_copy',
    'fs_delete'
  ]
)
console.log('✓ 出口视角的工具清单用裸名（flat）')

const scopedCall = await (
  await fetch(`${API}/api/tools/call`, {
    method: 'POST',
    headers: WRITE_HEADERS,
    body: JSON.stringify({ endpoint: 'files', tool: 'fs_read', arguments: { path: 'hello.txt' } })
  })
).json()
assert.equal(scopedCall.ok, true)
assert.ok(text(scopedCall.result).includes('hello gateway'))
console.log('✓ 按出口视角调用与客户端同规则')

const missingTarget = await fetch(`${API}/api/tools/call`, {
  method: 'POST',
  headers: WRITE_HEADERS,
  body: JSON.stringify({ server: 'nope', tool: 'x' })
})
assert.equal(missingTarget.status, 404)
console.log('✓ 调试接口对不存在的 MCP 返回 404')

const cleaned = await fetch(`${API}/api/servers/echo2`, { method: 'DELETE', headers: WRITE_HEADERS })
assert.equal(cleaned.status, 200, await cleaned.text())

const keyCleaned = await fetch(`${API}/api/api-keys/${e2eKey.id}`, { method: 'DELETE', headers: WRITE_HEADERS })
assert.equal(keyCleaned.status, 200, await keyCleaned.text())

await client.close()
console.log('\nE2E 全部通过')
