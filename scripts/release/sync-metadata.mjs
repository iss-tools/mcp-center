#!/usr/bin/env node
/**
 * 同步所有公开子包的 repository / homepage / bugs 元信息、LICENSE 与精简 README.md。
 */
import fs from 'node:fs'
import path from 'node:path'
import { root } from '../lib/workspaces.mjs'

const PUBLIC_DIRS = [
  'packages/shared',
  'packages/plugin-sdk',
  'packages/mcp-kit',
  'packages/core',
  'packages/client',
  'packages/sdk',
  'packages/ui',
  'mcps/files',
  'mcps/git',
  'mcps/shell',
  'plugins/policy-guard',
  'apps/worker',
  'apps/server'
]

const REPO_URL = ['https:', '', 'github.com', 'iss-tools', 'mcp-center.git'].join('/')
const HOMEPAGE = ['https:', '', 'github.com', 'iss-tools', 'mcp-center#readme'].join('/')
const BUGS_URL = ['https:', '', 'github.com', 'iss-tools', 'mcp-center', 'issues'].join('/')
const REPO_PAGE = ['https:', '', 'github.com', 'iss-tools', 'mcp-center'].join('/')

for (const dir of PUBLIC_DIRS) {
  const absDir = path.join(root, dir)
  const pkgPath = path.join(absDir, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  pkg.repository = { type: 'git', url: REPO_URL, directory: dir }
  pkg.homepage = HOMEPAGE
  pkg.bugs = { url: BUGS_URL }
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)

  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(absDir, 'LICENSE'))

  const readmePath = path.join(absDir, 'README.md')
  if (!fs.existsSync(readmePath)) {
    const content = [
      `# ${pkg.name}`,
      '',
      pkg.description || 'Part of the MCP Center monorepo.',
      '',
      '## Documentation',
      '',
      `See the main repository for full documentation and examples: ${REPO_PAGE}`,
      '',
      '## License',
      '',
      'MIT',
      ''
    ].join('\n')
    fs.writeFileSync(readmePath, content)
  }
}

console.log(`[sync-metadata] 已同步 ${PUBLIC_DIRS.length} 个公开子包的元信息、LICENSE 与 README.md`)
