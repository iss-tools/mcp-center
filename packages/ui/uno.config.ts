import { defineConfig, presetWind3, transformerDirectives, transformerVariantGroup } from 'unocss'
import { mcpCenterUiPreset } from './src/preset'

export default defineConfig({
  content: {
    pipeline: {
      include: [/\.(vue|svelte|[jt]sx|mdx?|astro|elm|php|phtml|html)($|\?)/, 'src/**/*.{js,ts}']
    }
  },
  presets: [
    presetWind3({
      dark: 'class'
    }),
    mcpCenterUiPreset()
  ],
  transformers: [transformerDirectives(), transformerVariantGroup()]
})
