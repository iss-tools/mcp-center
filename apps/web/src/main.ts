import { createApp } from 'vue'
import '@unocss/reset/tailwind.css'
import './style.css'
import 'virtual:uno.css'
import App from './App.vue'
import { useI18n } from './composables/useI18n'
import { loadLocaleMessages } from './i18n/messages'

async function bootstrap(): Promise<void> {
  await loadLocaleMessages(useI18n().locale.value).catch(() => {
    // fallback to en when locale chunk fails to load
  })
  createApp(App).mount('#app')
}

void bootstrap()
