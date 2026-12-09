<script setup lang="ts">
import type { HealthStatus } from '@/api/datasource'
defineProps<{ result?: HealthStatus }>()
</script>

<template>
  <span :class="result?.status || 'pending'">{{ $t('schema_health.' + (result?.code || 'pending')) }}</span>
</template>

<style scoped>
.normal { color: #087b61; }
.abnormal { color: #b42318; }
.pending { color: #626d7b; }
</style>
