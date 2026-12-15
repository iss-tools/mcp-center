<script setup lang="ts">
import { McpCenterProvider, McpConsole } from '@iss-ai/mcp-center-ui'

const isApprovalOverlay =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('overlay') === 'approval'
</script>

<template>
  <McpCenterProvider :sync-theme="true" :sync-locale="true">
    <McpConsole :sync-hash="!isApprovalOverlay" :overlay="isApprovalOverlay" />
  </McpCenterProvider>
</template>
