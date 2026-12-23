<script setup lang="ts">
import { Check } from '@element-plus/icons-vue'
import FilterIcon from '@/assets/svg/icon-filter_outlined.svg'

const props = defineProps<{
  label: string
  filterLabel: string
  allLabel: string
  modelValue: string | string[]
  options: { label: string; value: string }[]
}>()
const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:selection': [value: string[]]
}>()

function selected(value: string) {
  const current = props.modelValue
  if (!Array.isArray(current)) return current === value
  return value ? current.includes(value) : current.length === 0
}

function choose(value: string) {
  const current = props.modelValue
  if (!Array.isArray(current)) return emit('update:modelValue', value)
  if (!value) return emit('update:selection', [])
  emit('update:selection', current.includes(value)
    ? current.filter(id => id !== value)
    : [...current, value])
}
</script>

<template>
  <span class="column-filter" @click.stop>
    {{ label }}
    <el-dropdown trigger="click" placement="bottom-start" :hide-on-click="!Array.isArray(modelValue)" @command="choose">
      <button
        type="button" class="filter-icon" :class="{ active: modelValue.length > 0 }"
        :aria-label="filterLabel" :title="filterLabel"
      >
        <el-icon><FilterIcon /></el-icon>
      </button>
      <template #dropdown>
        <el-dropdown-menu class="filter-options">
          <el-dropdown-item
            v-for="option in [{ label: allLabel, value: '' }, ...options]"
            :key="option.value" :command="option.value"
            :role="Array.isArray(modelValue) ? 'menuitemcheckbox' : 'menuitemradio'"
            :aria-checked="selected(option.value)"
          >
            <span class="option-label">{{ option.label }}</span>
            <el-icon v-if="selected(option.value)"><Check /></el-icon>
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
.option-label { flex: 1; padding-right: 12px; }
.filter-options {
  max-height: 300px;
  overflow: auto;
}
</style>
