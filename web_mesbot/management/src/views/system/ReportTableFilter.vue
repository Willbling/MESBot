<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Close, Plus, Search, Sort, SortUp, SortDown } from '@element-plus/icons-vue'
import FilterIcon from '@/assets/svg/icon-filter_outlined.svg'
import { reportExamplesApi, type TableSelection } from '@/api/report-examples'

const props = defineProps<{ value?: TableSelection; scope: string }>()
const emit = defineEmits<{ apply: [value?: TableSelection] }>()
const { t } = useI18n()
const open = ref(false)
const busy = ref(false)
const search = ref('')
const counts = ref(new Map<string, number>())
const names = computed(() => [...counts.value.keys()])
const order = ref(0)
const sortLabels = ['sort_table_name', 'sort_count_asc', 'sort_count_desc']
const sortIcons = [Sort, SortUp, SortDown]
const checked = ref(new Set<string>())
const rules = ref<TableSelection['rules']>([])
const operators = ['equals', 'unequal', 'starts', 'ends', 'contains', 'excludes']
let generation = 0

watch([open, () => props.scope], ([visible]) => {
  if (visible) start()
  else generation++
}, { flush: 'sync' })

async function start() {
  const request = ++generation
  search.value = ''
  rules.value = props.value?.rules.map(rule => ({ ...rule })) || []
  counts.value.clear()
  order.value = 0
  busy.value = true
  try {
    const options = await reportExamplesApi.tableOptions(new URLSearchParams(props.scope))
    if (request !== generation) return
    counts.value = new Map(options.map(({ name, count }) => [name, count]))
    const selected = new Set(props.value?.names)
    checked.value = new Set(names.value.filter(name => !props.value || selected.has(name) !== props.value.exclude))
  } finally {
    if (request === generation) busy.value = false
  }
}

function matches(name: string, op: string, text: string) {
  if (!text) return true
  const short = name.slice(name.lastIndexOf('.') + 1)
  switch (op) {
    case 'equals': return name === text || short === text
    case 'unequal': return name !== text && short !== text
    case 'starts': return name.startsWith(text) || short.startsWith(text)
    case 'ends': return name.endsWith(text)
    case 'excludes': return !name.includes(text)
    default: return name.includes(text)
  }
}

const visible = computed(() => {
  const query = search.value.trim().toLowerCase()
  const filtered = names.value.filter(name => {
    const lower = name.toLowerCase()
    return lower.includes(query) && rules.value.every(rule => matches(lower, rule.op, rule.text.trim().toLowerCase()))
  })
  // Stable sort retains the API's alphabetical order for equal counts.
  if (order.value) {
    const direction = order.value === 1 ? 1 : -1
    filtered.sort((a, b) => direction * (counts.value.get(a)! - counts.value.get(b)!))
  }
  return filtered
})
const selected = computed(() => visible.value.filter(name => checked.value.has(name)))
function toggle(name: string, on: boolean) {
  if (on) checked.value.add(name)
  else checked.value.delete(name)
}
function apply(reset = false) {
  open.value = false
  if (reset || selected.value.length === names.value.length) {
    emit('apply', undefined)
    return
  }
  const chosen = new Set(selected.value)
  const exclude = chosen.size > names.value.length / 2
  emit('apply', {
    exclude,
    names: exclude ? names.value.filter(name => !chosen.has(name)) : selected.value,
    rules: rules.value.filter(rule => rule.text.trim()).map(rule => ({ ...rule })),
  })
}
</script>

<template>
  <span class="tables-header" @click.stop>
    {{ t('mes_reports.tables') }}
    <el-popover v-model:visible="open" trigger="click" placement="bottom-end" :width="332">
      <template #reference>
        <button type="button" class="trigger" :class="{ active: value }"
          :aria-label="t('mes_reports.filter_tables')" :title="t('mes_reports.filter_tables')">
          <el-icon><FilterIcon /></el-icon>
        </button>
      </template>
      <div class="tables-filter" @keydown.esc="open = false">
        <div class="tools">
          <button class="add" @click="rules.push({ op: 'contains', text: '' })">
            <el-icon><Plus /></el-icon>{{ t(rules.length ? 'mes_reports.add_rule' : 'mes_reports.text_filter') }}
          </button>
          <button @click="apply(true)">{{ t('common.reset') }}</button>
        </div>
        <div v-if="rules.length" class="rules">
          <div v-for="(rule, i) in rules" :key="i" class="rule">
            <select v-model="rule.op" :aria-label="t('mes_reports.text_filter')">
              <option v-for="op in operators" :key="op" :value="op">{{ t('mes_reports.' + op) }}</option>
            </select>
            <el-input v-model="rule.text" size="small" :aria-label="t('mes_reports.' + rule.op)" />
            <button :aria-label="t('mes_reports.remove_rule')" @click="rules.splice(i, 1)">
              <el-icon><Close /></el-icon>
            </button>
          </div>
        </div>
        <el-input v-model="search" clearable :prefix-icon="Search" :placeholder="t('mes_reports.table_search')" />
        <div v-loading="busy" class="choices">
          <div class="option-header">
            <label class="all">
              <input type="checkbox" :checked="!!visible.length && selected.length === visible.length"
                :indeterminate="!!selected.length && selected.length < visible.length" :disabled="!visible.length"
                @change="visible.forEach(name => toggle(name, ($event.target as HTMLInputElement).checked))" />
              {{ t('datasource.select_all') }}
            </label>
            <button type="button" class="trigger sort-count" :class="{ active: order }"
              :title="t('mes_reports.' + sortLabels[order])"
              :aria-label="t('mes_reports.' + sortLabels[order])"
              @click="order = (order + 2) % 3">
              <el-icon><component :is="sortIcons[order]" /></el-icon>
            </button>
          </div>
          <div class="options">
            <label v-for="name in visible" :key="name" :title="name">
              <input type="checkbox" :checked="checked.has(name)"
                @change="toggle(name, ($event.target as HTMLInputElement).checked)" />
              <span class="table-name">{{ name }}</span>
              <span class="table-count">{{ counts.get(name) }}</span>
            </label>
            <div v-if="!visible.length && !busy" class="empty">{{ t('qa.no_data') }}</div>
          </div>
        </div>
        <div class="actions">
          <small>{{ t('mes_reports.selected', { n: selected.length, total: visible.length }) }}</small>
          <el-button type="primary" size="small" :disabled="busy || !selected.length" @click="apply()">{{ t('common.confirm2') }}</el-button>
          <el-button size="small" @click="open = false">{{ t('common.cancel') }}</el-button>
        </div>
      </div>
    </el-popover>
  </span>
</template>

<style scoped>
.tables-header, .tools, .actions, label, .rule, .tools button, .trigger {
  display: flex;
  align-items: center;
  gap: 6px;
}
.tables-filter { display: flex; flex-direction: column; gap: 10px; max-height: calc(100vh - 90px); overflow: auto; }
.tools { justify-content: space-between; }
.trigger, .tools button, .rule button {
  border: 0;
  background: transparent;
  cursor: pointer;
  padding: 4px;
  border-radius: 4px;
  font: inherit;
  color: #586273;
}
.trigger { padding: 5px; }
.trigger:hover, .trigger.active, .tools button:hover, .rule button:hover { background: #e6f7f2; color: #078365; }
.tools .add { color: #16765f; font-weight: 500; }
.rules { max-height: 112px; overflow: auto; flex-shrink: 0; }
.rule + .rule { margin-top: 6px; }
.rule select { width: 110px; height: 26px; border: 1px solid #d7dce3; border-radius: 4px; color: #333b46; }
.choices { border: 1px solid #dfe3e9; border-radius: 5px; display: flex; flex-direction: column; min-height: 94px; }
.options { height: min(240px, 33vh); overflow: auto; }
label { cursor: pointer; padding: 0 9px; height: 28px; white-space: nowrap; width: max-content; min-width: 100%; box-sizing: border-box; font-size: 13px; }
label:hover { background: #f0faf7; }
.option-header { display: flex; align-items: center; padding-right: 6px; }
.all { flex: 1; min-width: 0; }
.sort-count { font-size: 15px; }
.options label { width: 100%; }
.table-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.table-count { color: #526478; font-variant-numeric: tabular-nums; padding-left: 6px; }
.option-header { border-bottom: 1px solid #edf0f4; background: #f7f8fa; flex-shrink: 0; }
input[type=checkbox] { accent-color: #0da57e; margin: 0 3px 0 0; }
.empty { padding: 18px; text-align: center; color: #838b95; }
.actions small { margin-right: auto; color: #687384; }
.actions :deep(.ed-button) { margin-left: 0; min-width: 62px; height: 28px; }
</style>
