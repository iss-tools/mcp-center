import { createApp } from 'vue'
import App from './App.vue'
import { useI18n } from './composables/useI18n'
import { loadLocaleMessages } from './i18n/messages'
import './style.css'

async function bootstrap(): Promise<void> {
  await loadLocaleMessages(useI18n().locale.value).catch(() => {
    // fallback to en when locale chunk fails to load
  })
  createApp(App).mount('#app')
}

void bootstrap()
