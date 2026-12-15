<script setup lang="ts">
import ApiEndpointsCard from '@/components/api/ApiEndpointsCard.vue'
import ApiKeysCard from '@/components/settings/ApiKeysCard.vue'
</script>

<template>
  <div class="space-y-6">
    <ApiKeysCard />
    <ApiEndpointsCard />
  </div>
</template>
