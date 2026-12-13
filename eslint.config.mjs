// 代码检查：只保留「可能出错」的规则，格式交给 prettier。
// 规则说明见 docs/conventions.md。
import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import pluginVue from 'eslint-plugin-vue'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/out/**',
      'apps/electron/resources/**',
      'apps/electron/release/**',
      '**/.tmp/**',
      '**/.pnpm-store/**',
      '**/.workbuddy/**',
      '**/*.d.ts',
      'CHANGELOG.md'
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // essential 只带正确性问题，不引入会与 prettier 打架的排版规则。
  ...pluginVue.configs['flat/essential'],
  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: { parser: tseslint.parser }
    }
  },
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser }
    },
    rules: {
      // 与上游 MCP 的 JSON Schema / 任意插件配置打交道，any 是刻意的选择。
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }
      ],
      // 单文件组件的文件名不是单词组合（OverviewView 之外的简写）不值得报错。
      'vue/multi-word-component-names': 'off',
      eqeqeq: ['error', 'smart'],
      'no-console': 'off'
    }
  },
  {
    files: ['apps/web/**/*.{ts,vue}'],
    languageOptions: { globals: { ...globals.browser } }
  },
  prettier
)
