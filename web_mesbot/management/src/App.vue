<script setup lang="ts">
import { computed } from 'vue'
import { ElConfigProvider } from 'element-plus-secondary'
import { getElementLocale } from '@/i18n'
const elLanguage = computed(() => {
  return getElementLocale()
})
</script>

<template>
  <el-config-provider :locale="elLanguage">
    <main class="system-layout"><div class="right-main"><div class="content"><router-view /></div></div></main>
  </el-config-provider>
</template>

<style scoped>
.system-layout { height: 100vh; background: #f1f4f3; }
.right-main { height: 100%; padding: 8px; }
.content {
  height: 100%; padding: 16px 24px 0; background: white; border-radius: 12px;
  box-shadow: 0 2px 4px #1f23291f; overflow: auto;
}
.content:has(.no-padding) { padding: 0; }
</style>
