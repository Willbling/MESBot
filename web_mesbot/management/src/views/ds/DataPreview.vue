<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { datasourceApi } from '@/api/datasource'

const props = defineProps<{
  table: { id: number | string; ds_id: number | string }
  fields: { field_name: string; custom_comment?: string; field_comment?: string }[]
}>()
const { t } = useI18n()
const comments = computed(() => new Map(props.fields.map(f =>
  [f.field_name.toLowerCase(), f.custom_comment?.trim() || f.field_comment?.trim()]
)))
const page = ref(1)
const size = ref(100)
const draftSize = ref(100)
const jump = ref(1)
const total = ref<number | null>(null)
const lastKnown = ref(1)
const loading = ref(false)
const counting = ref(false)
const result = shallowRef<Awaited<ReturnType<typeof datasourceApi.previewPage>>>()
const pageCount = computed(() => total.value === null ? lastKnown.value : Math.max(1, Math.ceil(total.value / size.value)))

async function load(target: number, limit = size.value) {
  if (loading.value) return
  loading.value = true
  try {
    const res = await datasourceApi.previewPage(props.table.ds_id, props.table, target, limit)
    if (target > 1 && !res.data.length) {
      // An arbitrary jump can overshoot. Keep the previous rows and resolve the actual range.
      await countRows()
      return
    }
    if (limit !== size.value) lastKnown.value = 1
    result.value = res
    size.value = limit
    page.value = target
    lastKnown.value = Math.max(lastKnown.value, target + Number(res.has_more))
    const end = (target - 1) * limit + res.data.length
    if (!res.has_more) total.value = end
    else if (total.value !== null && end >= total.value) total.value = null
  } finally {
    loading.value = false
    draftSize.value = size.value
    jump.value = page.value
  }
}

async function countRows() {
  if (counting.value) return
  counting.value = true
  try {
    total.value = (await datasourceApi.previewPage(props.table.ds_id, props.table, 1, size.value, true)).total
  } finally {
    counting.value = false
  }
}

function resize() {
  if (!Number.isInteger(draftSize.value)) draftSize.value = size.value
  if (draftSize.value !== size.value) load(1, draftSize.value)
}
function go() {
  if (!Number.isInteger(jump.value)) jump.value = page.value
  if (jump.value !== page.value) load(jump.value)
}
load(1)
</script>

<template>
  <section v-loading="loading" class="data-preview">
    <div class="preview-options">
      <label>{{ t('ds.preview_size') }}
        <el-input-number v-model="draftSize" :controls="false" :min="1" :max="1000"
          :precision="0" @change="resize" @keyup.enter="resize" />
      </label>
      <span>{{ t('ds.preview_rows', { n: result?.data.length ?? 0 }) }}</span>
      <el-button v-if="total === null" text :loading="counting" @click="countRows">
        {{ t('ds.preview_count') }}
      </el-button>
    </div>
    <div class="preview-grid">
      <el-table :key="page + '-' + size" :data="result?.data || []" height="100%">
        <el-table-column v-for="c in result?.fields" :key="c" :prop="c" min-width="160">
          <template #header>
            <div>{{ c }}</div>
            <div class="field-explanation" :title="comments.get(c.toLowerCase())">
              {{ comments.get(c.toLowerCase()) }}
            </div>
          </template>
        </el-table-column>
      </el-table>
    </div>
    <footer>
      <el-pagination :current-page="page" :page-size="size" :pager-count="5"
        :total="total ?? undefined" :page-count="total === null ? pageCount : undefined"
        :layout="total === null ? 'prev, pager, next' : 'total, prev, pager, next'"
        :disabled="loading" @current-change="load($event)" />
      <label>{{ t('ds.preview_jump') }}
        <el-input-number v-model="jump" :controls="false" :precision="0" :min="1"
          :max="total === null ? 2147483647 : pageCount" @change="go" @keyup.enter="go" />
        {{ t('ds.preview_page') }}
      </label>
    </footer>
  </section>
</template>

<style scoped lang="less">
.data-preview {
  display: flex;
  flex-direction: column;
  height: 100%;
  gap: 12px;
  font-size: 14px;
  color: #646a73;
}
.preview-options, footer, label {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
footer { justify-content: flex-end; }
label :deep(.ed-input-number) { width: 86px; }
.preview-grid { flex: 1; min-height: 0; }
.field-explanation {
  color: #808894;
  font-size: 12px;
  line-height: 17px;
  font-weight: 400;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
</style>
