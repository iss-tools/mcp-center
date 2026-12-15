import { createApp } from 'vue'
import '@unocss/reset/tailwind.css'
import '@iss-ai/mcp-center-ui/style.css'
import './style.css'
import { configureI18n, configureTheme, loadLocaleMessages, useI18n } from '@iss-ai/mcp-center-ui'
import App from './App.vue'

async function bootstrap(): Promise<void> {
  configureTheme({ syncDocument: true, persist: true })
  configureI18n({ syncDocumentLang: true, persist: true })
  await loadLocaleMessages(useI18n().locale.value).catch(() => {
    // fallback to en when locale chunk fails to load
  })
  createApp(App).mount('#app')
}

void bootstrap()
