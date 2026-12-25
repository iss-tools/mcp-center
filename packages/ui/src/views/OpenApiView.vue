<script setup lang="ts">
import ApiEndpointsCard from '@/components/api/ApiEndpointsCard.vue'
import EndpointIntegrationCard from '@/components/api/EndpointIntegrationCard.vue'

const emit = defineEmits<{
  'open-auth': []
}>()
</script>

<template>
  <div class="space-y-6">
    <EndpointIntegrationCard @open-auth="emit('open-auth')" />
    <ApiEndpointsCard />
  </div>
</template>
