<script setup lang="ts">
import { Check } from '@element-plus/icons-vue'
import FilterIcon from '@/assets/svg/icon-filter_outlined.svg'

defineProps<{
  label: string
  filterLabel: string
  allLabel: string
  modelValue: string
  options: { label: string; value: string }[]
}>()
defineEmits<{ 'update:modelValue': [value: string] }>()
</script>

<template>
  <span class="column-filter" @click.stop>
    {{ label }}
    <el-dropdown trigger="click" placement="bottom-start" @command="$emit('update:modelValue', $event)">
      <button
        type="button" class="filter-icon" :class="{ active: modelValue !== '' }"
        :aria-label="filterLabel" :title="filterLabel"
      >
        <el-icon><FilterIcon /></el-icon>
      </button>
      <template #dropdown>
        <el-dropdown-menu class="filter-options">
          <el-dropdown-item
            v-for="option in [{ label: allLabel, value: '' }, ...options]"
            :key="option.value" :command="option.value"
          >
            <span>{{ option.label }}</span>
            <el-icon v-if="option.value === modelValue"><Check /></el-icon>
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </span>
</template>

<style scoped>
.column-filter {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.filter-icon {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ed-text-color-secondary);
  cursor: pointer;
}
.filter-icon:hover,
.filter-icon.active {
  color: var(--ed-color-primary);
  background: var(--ed-color-primary-1a, #1cba901a);
}
.filter-options {
  max-height: 300px;
  overflow: auto;
}
</style>
