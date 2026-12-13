// 提交信息规范：Conventional Commits + 本仓库的 type / scope 白名单。
// scope 直接从 pnpm-workspace.yaml 的工作区目录生成：新增目录自动可用，删掉目录自动失效。
// 规则说明见 docs/conventions.md。
import { workspaceScopes } from './scripts/lib/workspaces.mjs'

const repoScopes = [
  'docs', // 文档
  'scripts', // scripts/ 下的工具脚本
  'deps', // 依赖升级
  'tooling', // 工程配置（tsconfig / lint / 钩子）
  'release', // 版本与发布
  'repo' // 仓库级杂项
]

export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'type-enum': [
      2,
      'always',
      [
        'feat', // 新功能
        'fix', // 修缺陷
        'perf', // 性能
        'refactor', // 重构（不改行为）
        'docs', // 文档
        'style', // 格式（不影响逻辑）
        'test', // 测试
        'build', // 构建 / 依赖 / 产物
        'ci', // 流水线与钩子
        'chore', // 杂项
        'revert', // 回滚
        'release' // 发布（版本号 / 变更日志）
      ]
    ],
    // 支持一次写多个 scope：feat(mcp,ui): ...（commitlint 会逐段校验）
    'scope-enum': [2, 'always', [...workspaceScopes(), ...repoScopes]],
    'scope-empty': [1, 'never'], // 想不起 scope 时给警告，不拦提交
    'subject-empty': [2, 'never'],
    'subject-full-stop': [2, 'never', '。'],
    'header-max-length': [2, 'always', 120],
    // 中文正文一行常常超过 100 字符，不限制正文与页脚的换行宽度。
    'body-max-line-length': [0, 'always'],
    'footer-max-line-length': [0, 'always'],
    // 中文标题没有大小写概念，避免英文标题被误判。
    'subject-case': [0, 'always']
  }
}
