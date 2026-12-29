<script lang="ts" setup>
const mesReview = document.documentElement.dataset.review === 'true'
import { computed, nextTick, onMounted, reactive, ref, unref } from 'vue'
import icon_export_outlined from '@/assets/svg/icon_export_outlined.svg'
import { reportExamplesApi } from '@/api/report-examples'
import SchemaHealthText from '@/components/SchemaHealthText.vue'
import ReportTableFilter from './ReportTableFilter.vue'
import type { TableSelection } from '@/api/report-examples'
import ReportColumnFilter from './ReportColumnFilter.vue'
import { Refresh } from '@element-plus/icons-vue'
import { datasourceApi } from '@/api/datasource'
import icon_add_outlined from '@/assets/svg/icon_add_outlined.svg'
import IconOpeEdit from '@/assets/svg/icon_edit_outlined.svg'
import icon_copy_outlined from '@/assets/embedded/icon_copy_outlined.svg'
import IconOpeDelete from '@/assets/svg/icon_delete.svg'
import icon_searchOutline_outlined from '@/assets/svg/icon_search-outline_outlined.svg'
import EmptyBackground from '@/components/EmptyBackground.vue'
import { useClipboard } from '@vueuse/core'
import { useTraceList } from '@/views/traceTarget'
import { useI18n } from 'vue-i18n'
import { cloneDeep } from 'lodash-es'
import Uploader from '@/views/system/excel-upload/Uploader.vue'

interface Form {
  id?: string | null
  REPORT_ID: string
  REPORT_NAME: string
  REPORT_TYPE_NAME: string
  BUSINESS_CATEGORY: string
  REPORT_SQL_NOTE: string
  DETAIL_SQL_NOTE: string
  REPORT_SQL: string
  DETAIL_SQL: string
  MASTER_DETAIL: string
  REPORT_DESC: string
  AI_DESCRIPTION: string
  health?: { tables?: string[] }
  MAPPED_TABLES: string
  datasource: string | null
  datasource_name?: string
  enabled: boolean
}
const { t } = useI18n()
const multipleSelectionAll = ref<any[]>([])
const trace = useTraceList('reports')
const keywords = ref(trace.name)
const oldKeywords = ref(trace.name)
const searchLoading = ref(false)
const healthFilter = ref('')
const enabledFilter = ref('')
const categoryFilters = reactive({ original: [] as string[], business: [] as string[] })
const categoryLists = ref<{ original: string[]; business: string[] }>({ original: [], business: [] })
const categoryColumns = [
  { key: 'original', field: 'REPORT_TYPE_NAME', label: '原始分类' },
  { key: 'business', field: 'BUSINESS_CATEGORY', label: '业务分类' },
] as const
const sourceFilter = ref<string[]>(trace.name ? [trace.source] : [])
const tableSelection = ref<TableSelection>()
const checkingReport = ref('')
const checkingFiltered = ref(false)
const healthOptions = computed(() =>
  ['normal', 'abnormal', 'pending', 'missing_table', 'disabled_table', 'unconfigured_table', 'field_issue', 'unreachable']
    .map(code => ({ value: code, label: t('schema_health.' + code) }))
)
const enabledOptions = computed(() => [
  { value: 'true', label: t('mes_reports.enabled') },
  { value: 'false', label: t('mes_reports.disabled') },
])
const checkDependencies = async (id: string) => {
  checkingReport.value = id
  try {
    const result = await reportExamplesApi.checkDependencies(id)
    if (healthFilter.value) {
      loadReports()
    } else {
      const row = fieldList.value.find((item: Form) => item.id === id)
      if (row) row.health = result
    }
  } finally {
    checkingReport.value = ''
  }
}
const checkFilteredDependencies = async () => {
  checkingFiltered.value = true
  try {
    const result = await reportExamplesApi.checkFilteredDependencies(configParams())
    ElMessage.success(t('mes_reports.checked_count', { count: result.count }))
    loadReports()
  } finally {
    checkingFiltered.value = false
  }
}
const { copy } = useClipboard({ legacy: true })
const options = ref<any[]>([])
const selectable = () => {
  return true
}
onMounted(() => {
  datasourceApi.list().then((sources: { id: string | number; name: string }[]) => {
    options.value = sources.map(source => ({ ...source, id: String(source.id) }))
  })
  search()
})

const dialogFormVisible = ref<boolean>(false)
const multipleTableRef = ref()
const isIndeterminate = ref(false)
const checkAll = ref(false)
const fieldList = ref<any>([])
const pageInfo = reactive({
  currentPage: 1,
  pageSize: 10,
  total: 0,
})

const dialogTitle = ref('')
const updateLoading = ref(false)
const defaultForm: Form = {
  REPORT_ID: '',
  REPORT_NAME: '',
  REPORT_TYPE_NAME: '',
  BUSINESS_CATEGORY: '',
  REPORT_SQL_NOTE: '',
  DETAIL_SQL_NOTE: '',
  REPORT_SQL: '',
  DETAIL_SQL: '',
  MASTER_DETAIL: 'N',
  REPORT_DESC: '',
  AI_DESCRIPTION: '',
  MAPPED_TABLES: '',
  datasource: null,
  enabled: true,
}
const pageForm = ref<Form>(cloneDeep(defaultForm))
const copyCode = () => {
  copy(pageForm.value.REPORT_SQL)
    .then(function () {
      ElMessage.success(t('embedded.copy_successful'))
    })
    .catch(function () {
      ElMessage.error(t('embedded.copy_failed'))
    })
}
const cancelDelete = () => {
  handleToggleRowSelection(false)
  multipleSelectionAll.value = []
  checkAll.value = false
  isIndeterminate.value = false
}

const exportExcel = () => {
  ElMessageBox.confirm(t('training.export_hint', { msg: pageInfo.total }), {
    confirmButtonType: 'primary',
    confirmButtonText: t('professional.export'),
    cancelButtonText: t('common.cancel'),
    customClass: 'confirm-no_icon',
    autofocus: false,
  }).then(() => {
    searchLoading.value = true
    reportExamplesApi
      .export2Excel(configParams())
      .then((res) => {
        const blob = new Blob([res], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        })
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        link.download = `${t('mes_reports.title')}.xlsx`
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
      })
      .catch(async (error) => {
        if (error.response) {
          try {
            let text = await error.response.data.text()
            try {
              text = JSON.parse(text)
            } finally {
              ElMessage({
                message: text,
                type: 'error',
                showClose: true,
              })
            }
          } catch (e) {
            console.error('Error processing error response:', e)
          }
        } else {
          console.error('Other error:', error)
          ElMessage({
            message: error,
            type: 'error',
            showClose: true,
          })
        }
      })
      .finally(() => {
        searchLoading.value = false
      })
  })
}

const deleteBatchUser = () => {
  ElMessageBox.confirm(
    t('mes_reports.delete_selected', { msg: multipleSelectionAll.value.length }),
    {
      confirmButtonType: 'danger',
      confirmButtonText: t('dashboard.delete'),
      cancelButtonText: t('common.cancel'),
      customClass: 'confirm-no_icon',
      autofocus: false,
    }
  ).then(() => {
    reportExamplesApi.deleteEmbedded(multipleSelectionAll.value.map((ele) => ele.id)).then(() => {
      ElMessage({
        type: 'success',
        message: t('dashboard.delete_success'),
      })
      multipleSelectionAll.value = []
      search()
    })
  })
}
const deleteHandler = (row: any) => {
  ElMessageBox.confirm(t('mes_reports.delete_one', { msg: row.REPORT_NAME }), {
    confirmButtonType: 'danger',
    confirmButtonText: t('dashboard.delete'),
    cancelButtonText: t('common.cancel'),
    customClass: 'confirm-no_icon',
    autofocus: false,
  }).then(() => {
    reportExamplesApi.deleteEmbedded([row.id]).then(() => {
      multipleSelectionAll.value = multipleSelectionAll.value.filter((ele) => row.id !== ele.id)
      ElMessage({
        type: 'success',
        message: t('dashboard.delete_success'),
      })
      search()
    })
  })
}
const handleSelectionChange = (val: any[]) => {
  if (toggleRowLoading.value) return
  const arr = fieldList.value.filter(selectable)
  const ids = arr.map((ele: any) => ele.id)
  multipleSelectionAll.value = [
    ...multipleSelectionAll.value.filter((ele: any) => !ids.includes(ele.id)),
    ...val,
  ]
  isIndeterminate.value = !(val.length === 0 || val.length === arr.length)
  checkAll.value = val.length === arr.length
}
const handleCheckAllChange = (val: any) => {
  isIndeterminate.value = false
  handleSelectionChange(val ? fieldList.value.filter(selectable) : [])
  if (val) {
    handleToggleRowSelection()
  } else {
    multipleTableRef.value?.clearSelection()
  }
}

const toggleRowLoading = ref(false)

const handleToggleRowSelection = (check: boolean = true) => {
  toggleRowLoading.value = true
  const arr = fieldList.value.filter(selectable)
  let i = 0
  const ids = multipleSelectionAll.value.map((ele: any) => ele.id)
  for (const key in arr) {
    if (ids.includes((arr[key] as any).id)) {
      i += 1
      multipleTableRef.value?.toggleRowSelection(arr[key], check)
    }
  }
  toggleRowLoading.value = false
  checkAll.value = arr.length > 0 && i === arr.length
  isIndeterminate.value = !(i === 0 || i === arr.length)
}

const applyColumnFilter = () => {
  pageInfo.currentPage = 1
  cancelDelete()
  search()
}
const sortOrder = ref('')
const tableScope = computed(() => {
  const params = new URLSearchParams()
  if (oldKeywords.value.trim()) params.set('keyword', oldKeywords.value.trim())
  if (healthFilter.value) params.set('health', healthFilter.value)
  if (enabledFilter.value) params.set('enabled', enabledFilter.value)
  for (const id of sourceFilter.value) params.append('ds_list', id)
  for (const { key } of categoryColumns) {
    for (const name of categoryFilters[key]) params.append(key, name)
  }
  return params.toString()
})
const configParams = () => {
  const params = new URLSearchParams(tableScope.value)
  if (sortOrder.value) params.set('sort', sortOrder.value)
  if (tableSelection.value) {
    const { names, exclude } = tableSelection.value
    for (const name of names) params.append('table_name', name)
    if (exclude) params.set('exclude_tables', 'true')
  }
  return params
}

let searchGeneration = 0
const loadReports = () => {
  const version = ++searchGeneration
  searchLoading.value = true
  reportExamplesApi
    .getList(pageInfo.currentPage, pageInfo.pageSize, configParams())
    .then((res) => {
      if (version !== searchGeneration) return
      toggleRowLoading.value = true
      if (res.categories) categoryLists.value = res.categories
      fieldList.value = res.data
      pageInfo.total = res.total_count
      pageInfo.currentPage = res.current_page
      trace.locate(res.data, res.current_page ?? pageInfo.currentPage, pageInfo.pageSize, res.total_count,
        page => { pageInfo.currentPage = page; loadReports() }, handleRowClick)
      searchLoading.value = false
      nextTick(() => handleToggleRowSelection())
    })
    .finally(() => {
      if (version === searchGeneration) searchLoading.value = false
    })
}
const search = () => {
  if (oldKeywords.value !== keywords.value) {
    pageInfo.currentPage = 1
    cancelDelete()
    oldKeywords.value = keywords.value
  }
  loadReports()
}
const searchFromInput = (event: KeyboardEvent) => {
  if (!event.isComposing) search()
}
const sortReports = ({ order }: { order: string | null }) => {
  sortOrder.value = order ?? ''
  pageInfo.currentPage = 1
  search()
}

const termFormRef = ref()

const rules = computed(() => ({
  REPORT_NAME: [{ required: true, whitespace: true, message: t('mes_reports.required') }],
  REPORT_ID: [{ required: true, whitespace: true, max: 64, message: t('mes_reports.required') }],
  datasource: [{ required: true, message: t('mes_reports.source') }],
}))

const saveHandler = () => {
  if (updateLoading.value) return
  termFormRef.value.validate((res: any) => {
    if (res) {
      const { id, datasource, enabled, datasource_name: _name, health: _health, ...payload } = unref(pageForm)
      const obj = { id, datasource, enabled, payload }
      updateLoading.value = true
      reportExamplesApi
        .updateEmbedded(obj)
        .then(() => {
          ElMessage({
            type: 'success',
            message: t('common.save_success'),
          })
          search()
          onFormClose()
        })
        .finally(() => {
          updateLoading.value = false
        })
    }
  })
}

const editHandler = (row: Form | null) => {
  pageForm.value = row ? cloneDeep(row) : cloneDeep(defaultForm)
  dialogTitle.value = t(row?.id ? 'mes_reports.edit' : 'mes_reports.add')
  dialogFormVisible.value = true
}

const onFormClose = () => {
  pageForm.value = cloneDeep(defaultForm)
  dialogFormVisible.value = false
}

const handleSizeChange = (val: number) => {
  pageInfo.currentPage = 1
  pageInfo.pageSize = val
  search()
}

const handleCurrentChange = (val: number) => {
  pageInfo.currentPage = val
  search()
}
const rowInfoDialog = ref(false)

const handleRowClick = (row: any) => {
  pageForm.value = cloneDeep(row)
  rowInfoDialog.value = true
}

const changeStatus = (id: any, val: any) => {
  reportExamplesApi
    .enable(id, Boolean(val))
    .then(() => {
      ElMessage({
        message: t('common.save_success'),
        type: 'success',
      })
    })
    .finally(() => {
      search()
    })
}

const onRowFormClose = () => {
  pageForm.value = cloneDeep(defaultForm)
  rowInfoDialog.value = false
}
</script>

<template>
  <div v-loading="searchLoading" class="training report-examples">
    <div class="tool-left">
      <div class="knowledge-heading">
        <span class="page-title">{{ $t('mes_reports.title') }}</span>
        <el-input
          v-model="keywords"
          style="width: clamp(145px, calc(50vw - 305px), 240px)"
          :placeholder="$t('mes_reports.search')"
          clearable
          @keydown.enter.exact.prevent="searchFromInput"
          @clear="search"
        >
          <template #prefix>
            <el-icon>
              <icon_searchOutline_outlined />
            </el-icon>
          </template>
        </el-input>
      </div>
      <div class="tool-row flex-gap-fallback">
        <el-button secondary data-mes-write @click="exportExcel">
          <template #icon>
            <icon_export_outlined />
          </template>
          {{ $t('professional.export_all') }}
        </el-button>
        <Uploader
          upload-path="/mes/reports/uploadExcel"
          template-path="/mes/reports/template"
          :template-name="`${t('mes_reports.title')}.xlsx`"
          @upload-finished="search"
        />
        <el-button class="no-margin" type="primary" data-mes-write @click="editHandler(null)">
          <template #icon>
            <icon_add_outlined></icon_add_outlined>
          </template>
          {{ $t('mes_reports.add') }}
        </el-button>
      </div>
    </div>
    <div
      class="table-content"
      :class="multipleSelectionAll?.length ? 'show-pagination_height' : ''"
    >
      <div class="preview-or-schema">
        <el-table
          ref="multipleTableRef"
          :row-class-name="trace.rowClass"
          height="100%"
          scrollbar-always-on
          :data="fieldList"
          style="width: 100%"
          @row-click="handleRowClick"
          @selection-change="handleSelectionChange"
          @sort-change="sortReports"
        >
          <el-table-column :selectable="selectable" type="selection" width="55" />
          <el-table-column prop="REPORT_NAME" :label="$t('mes_reports.name')" width="210">
            <template #default="{ row }">
              <div>{{ row.REPORT_NAME }}</div>
              <small class="report-number">{{ row.REPORT_ID }}</small>
            </template>
          </el-table-column>
          <el-table-column v-for="col in categoryColumns" :key="col.field" :prop="col.field"
            :label="col.label" width="140" show-overflow-tooltip>
            <template #header>
              <ReportColumnFilter
                :model-value="categoryFilters[col.key]" :label="col.label"
                :filter-label="'筛选' + col.label" :all-label="'全部' + col.label"
                :options="[{ value: '__none__', label: '未分类' }, ...categoryLists[col.key].map(name => ({ value: name, label: name }))]"
                @update:selection="value => { categoryFilters[col.key] = value; tableSelection = undefined; applyColumnFilter() }"
              />
            </template>
            <template #default="{ row }">{{ row[col.field] || '未分类' }}</template>
          </el-table-column>
          <el-table-column prop="REPORT_SQL" :label="$t('mes_reports.main_sql')" min-width="195">
            <template #default="scope">
              <div class="field-comment_d">
                <span :title="scope.row.REPORT_SQL" class="notes-in_table">{{
                  scope.row.REPORT_SQL
                }}</span>
              </div>
            </template>
          </el-table-column>
          <el-table-column prop="datasource_name" :label="$t('ds.title')" min-width="180">
            <template #header>
              <ReportColumnFilter
                :model-value="sourceFilter" :label="t('ds.title')"
                :filter-label="t('mes_reports.filter_source')" :all-label="t('mes_reports.all_sources')"
                :options="options.map(item => ({ value: item.id, label: item.name }))"
                @update:selection="value => { sourceFilter = value; categoryFilters.original = []; categoryFilters.business = []; tableSelection = undefined; applyColumnFilter() }"
              />
            </template>
          </el-table-column>
          <el-table-column :label="t('ds.status')" width="100">
            <template #header>
              <ReportColumnFilter
                :model-value="enabledFilter" :label="t('ds.status')"
                :filter-label="t('mes_reports.filter_enabled')" :all-label="t('mes_reports.all_statuses')"
                :options="enabledOptions"
                @update:model-value="value => { enabledFilter = value; applyColumnFilter() }"
              />
            </template>
            <template #default="scope">
              <div style="display: flex; align-items: center" @click.stop>
                <el-switch data-mes-write
                  v-model="scope.row.enabled"
                  :aria-label="t('ds.status')"
                  size="small"
                  @change="(val: any) => changeStatus(scope.row.id, val)"
                />
              </div>
            </template>
          </el-table-column>
          <el-table-column
            :label="t('schema_health.dependency')" width="164"
          >
            <template #header>
              <div class="report-health-actions">
                <el-tooltip :content="t('mes_reports.check_filtered')" placement="top">
                  <button
                    type="button" class="action-btn health-refresh"
                    :aria-label="t('mes_reports.check_filtered')"
                    :aria-busy="checkingFiltered"
                    :disabled="checkingFiltered || searchLoading || !!checkingReport || !pageInfo.total"
                    data-mes-write @click.stop="checkFilteredDependencies"
                  ><el-icon size="16" :class="{ 'is-loading': checkingFiltered }"><Refresh /></el-icon></button>
                </el-tooltip>
                <ReportColumnFilter
                  :model-value="healthFilter" :label="t('schema_health.dependency')"
                  :filter-label="t('mes_reports.filter_dependency')" :all-label="t('schema_health.all_dependencies')"
                  :options="healthOptions"
                  @update:model-value="value => { healthFilter = value; applyColumnFilter() }"
                />
              </div>
            </template>
            <template #default="{ row }">
              <div class="report-health-actions" @click.stop>
                <el-tooltip :content="t('schema_health.check_report')" placement="top">
                  <button
                    type="button" class="action-btn health-refresh"
                    :aria-label="t('schema_health.check_report')"
                    :disabled="checkingFiltered || !!checkingReport"
                    :aria-busy="checkingReport === row.id"
                    data-mes-write @click.stop="checkDependencies(row.id)"
                  ><el-icon size="16" :class="{ 'is-loading': checkingReport === row.id }"><Refresh /></el-icon></button>
                </el-tooltip>
                <el-popover trigger="click" width="360" placement="bottom-start">
                  <template #reference>
                    <el-button link><SchemaHealthText :result="row.health" /></el-button>
                  </template>
                  <p v-if="row.health?.checked_at">{{ new Date(row.health.checked_at).toLocaleString() }}</p>
                  <div v-for="(issue, index) in row.health?.issues" :key="index">
                    <strong v-if="issue.table">{{ issue.table }} · </strong>{{ t('schema_health.' + issue.code) }}
                    <span v-if="issue.part"> · {{ t(issue.part === 'REPORT_SQL' ? 'mes_reports.main_sql' : 'mes_reports.detail_sql') }}</span>
                  </div>
                  <p v-if="row.health?.status === 'abnormal'">{{ t('schema_health.review_enabled') }}</p>
                </el-popover>
              </div>
            </template>
          </el-table-column>
          <el-table-column min-width="206" :label="t('mes_reports.tables')">
            <template #header>
              <ReportTableFilter :value="tableSelection" :scope="tableScope"
                @apply="value => { tableSelection = value; applyColumnFilter() }" />
            </template>
            <template #default="{ row }">
              <div class="tables-list" :title="row.health?.tables?.join('\n')">
                {{ row.health?.tables?.join(', ') || '—' }}
              </div>
            </template>
          </el-table-column>
          <el-table-column
            prop="UPDATE_TIME"
            sortable="custom"
            :label="$t('mes_reports.updated')"
            width="174"
          >
            <template #default="scope">
              <span>{{ scope.row.UPDATE_TIME || '—' }}</span>
            </template>
          </el-table-column>
          <el-table-column fixed="right" width="80" :label="t('ds.actions')">
            <template #default="scope">
              <div class="field-comment">
                <el-tooltip
                  :offset="14"
                  effect="dark"
                  :content="$t(mesReview ? 'ds.preview' : 'datasource.edit')"
                  placement="top"
                >
                  <el-icon class="action-btn" size="16" role="button" tabindex="0" :aria-label="t(mesReview ? 'ds.preview' : 'datasource.edit')" @keydown.enter.stop="editHandler(scope.row)" @click.stop="editHandler(scope.row)">
                    <IconOpeEdit></IconOpeEdit>
                  </el-icon>
                </el-tooltip>
                <el-tooltip
                  :offset="14"
                  effect="dark"
                  :content="$t('dashboard.delete')"
                  placement="top"
                >
                  <el-icon class="action-btn" size="16" role="button" tabindex="0" :aria-label="t('dashboard.delete')" @keydown.enter.stop="deleteHandler(scope.row)" data-mes-write @click.stop="deleteHandler(scope.row)">
                    <IconOpeDelete></IconOpeDelete>
                  </el-icon>
                </el-tooltip>
              </div>
            </template>
          </el-table-column>
          <template #empty>
            <template v-if="!oldKeywords && !tableSelection && !fieldList.length">
              <EmptyBackground
                class="datasource-yet"
                :description="$t('qa.no_data')"
                img-type="noneWhite"
              />

              <div style="text-align: center; margin-top: -23px">
                <el-button type="primary" data-mes-write @click="editHandler(null)">
                  <template #icon>
                    <icon_add_outlined></icon_add_outlined>
                  </template>
                  {{ $t('mes_reports.add') }}
                </el-button>
              </div>
            </template>

            <EmptyBackground
              v-if="(!!oldKeywords || !!tableSelection) && !fieldList.length"
              :description="$t('datasource.relevant_content_found')"
              img-type="tree"
            />
          </template>
        </el-table>
      </div>
    </div>

    <div v-if="fieldList.length" class="pagination-container">
      <el-pagination
        v-model:current-page="pageInfo.currentPage"
        v-model:page-size="pageInfo.pageSize"
        :page-sizes="[10, 20, 30]"
        :background="true"
        layout="total, sizes, prev, pager, next, jumper"
        :total="pageInfo.total"
        @size-change="handleSizeChange"
        @current-change="handleCurrentChange"
      />
    </div>
    <div v-if="multipleSelectionAll.length" class="bottom-select">
      <el-checkbox
        v-model="checkAll"
        :indeterminate="isIndeterminate"
        @change="handleCheckAllChange"
      >
        {{ $t('datasource.select_all') }}
      </el-checkbox>

      <button class="danger-button" data-mes-write @click="deleteBatchUser">{{ $t('dashboard.delete') }}</button>

      <span class="selected">{{
        $t('user.selected_2_items', { msg: multipleSelectionAll.length })
      }}</span>

      <el-button text @click="cancelDelete">
        {{ $t('common.cancel') }}
      </el-button>
    </div>
  </div>

  <el-drawer
    v-model="dialogFormVisible"
    :title="dialogTitle"
    destroy-on-close
    size="600px"
    :before-close="onFormClose"
    modal-class="training-add_drawer"
  >
    <el-form :disabled="mesReview"
      ref="termFormRef"
      :model="pageForm"
      label-width="180px"
      label-position="top"
      :rules="rules"
      class="form-content_error"
      @submit.prevent
    >
      <el-form-item prop="REPORT_NAME" :label="t('mes_reports.name')">
        <el-input v-model="pageForm.REPORT_NAME" autocomplete="off" clearable />
      </el-form-item>
      <el-form-item v-for="col in categoryColumns" :key="col.key" :label="col.label">
        <el-input v-model="pageForm[col.field]" clearable :placeholder="col.key === 'business' ? '多个分类用顿号分隔' : '原 MES 分类名称'" />
      </el-form-item>
      <el-form-item prop="REPORT_ID" :label="t('mes_reports.number')">
        <el-input v-model="pageForm.REPORT_ID" maxlength="64" autocomplete="off" clearable />
      </el-form-item>
      <el-form-item :label="t('mes_reports.main_sql')">
        <details style="width:100%;line-height:1.65;margin-bottom:6px;color:var(--ed-text-color-secondary)">
          <summary style="cursor:pointer">{{ t('business_rules.syntaxTitle') }}</summary>
          {{ t('business_rules.syntax') }}
        </details>
        <el-input v-model="pageForm.REPORT_SQL" :autosize="{ minRows: 4, maxRows: 11 }" type="textarea" />
      </el-form-item>
      <el-form-item label="主查询补充说明">
        <el-input v-model="pageForm.REPORT_SQL_NOTE" :autosize="{ minRows: 2, maxRows: 7 }" type="textarea"
          placeholder="参数含义、使用表及关联关系、统计口径与注意事项" />
      </el-form-item>
      <el-form-item :label="t('mes_reports.master_detail')">
        <el-switch v-model="pageForm.MASTER_DETAIL" active-value="Y" inactive-value="N" />
      </el-form-item>
      <el-form-item :label="t('mes_reports.detail_sql')">
        <el-input v-model="pageForm.DETAIL_SQL" :autosize="{ minRows: 3, maxRows: 11 }" type="textarea" />
      </el-form-item>
      <el-form-item label="明细查询补充说明">
        <el-input v-model="pageForm.DETAIL_SQL_NOTE" :autosize="{ minRows: 2, maxRows: 7 }" type="textarea"
          placeholder="参数含义、使用表及关联关系、统计口径与注意事项" />
      </el-form-item>
      <el-form-item prop="datasource" :label="t('ds.title')">
        <el-select
          v-model="pageForm.datasource"
          filterable
          clearable
          :placeholder="t('mes_reports.source')"
          style="width: 100%"
        >
          <el-option v-for="item in options" :key="item.id" :label="item.name" :value="item.id" />
        </el-select>
      </el-form-item>

      <el-form-item :label="t('mes_reports.description')">
        <el-input v-model="pageForm.REPORT_DESC" type="textarea" />
      </el-form-item>
      <el-form-item :label="t('mes_reports.ai_description')">
        <el-input v-model="pageForm.AI_DESCRIPTION" type="textarea" />
      </el-form-item>
      <el-form-item :label="t('schema_health.related_tables')">
        <el-input v-model="pageForm.MAPPED_TABLES" type="textarea" />
      </el-form-item>
      <el-form-item :label="t('ds.status')">
        <el-switch data-mes-write v-model="pageForm.enabled" />
      </el-form-item>
    </el-form>
    <template #footer>
      <div v-loading="updateLoading" class="dialog-footer">
        <el-button secondary @click="onFormClose">{{ $t('common.cancel') }}</el-button>
        <el-button type="primary" data-mes-write @click="saveHandler">
          {{ $t('common.save') }}
        </el-button>
      </div>
    </template>
  </el-drawer>
  <el-drawer
    v-model="rowInfoDialog"
    :title="$t('mes_reports.title')"
    destroy-on-close
    size="600px"
    :before-close="onRowFormClose"
    modal-class="training-term_drawer"
  >
    <el-form :disabled="mesReview" label-width="180px" label-position="top" class="form-content_error" @submit.prevent>
      <el-form-item :label="t('mes_reports.name')">
        <div class="content">
          {{ pageForm.REPORT_NAME }}
        </div>
      </el-form-item>
      <el-form-item :label="t('mes_reports.main_sql')">
        <div style="white-space: pre-wrap" class="content">
          {{ pageForm.REPORT_SQL }}
        </div>
        <div class="copy-icon">
          <el-tooltip :offset="12" effect="dark" :content="t('datasource.copy')" placement="top">
            <el-icon class="hover-icon_with_bg" style="cursor: pointer" size="16" @click="copyCode">
              <icon_copy_outlined></icon_copy_outlined>
            </el-icon>
          </el-tooltip>
        </div>
      </el-form-item>
      <el-form-item :label="t('ds.title')">
        <div class="content">
          {{ pageForm.datasource_name }}
        </div>
      </el-form-item>
      <el-form-item v-if="pageForm.health?.tables?.length" :label="t('schema_health.related_tables')">
        <div class="content sql-text">{{ pageForm.health.tables.join('\n') }}</div>
      </el-form-item>
      <el-form-item v-if="pageForm.REPORT_SQL_NOTE" label="主查询补充说明">
        <div style="white-space: pre-wrap" class="content">{{ pageForm.REPORT_SQL_NOTE }}</div>
      </el-form-item>
      <el-form-item v-if="pageForm.DETAIL_SQL" :label="t('mes_reports.detail_sql')">
        <div class="content sql-text">{{ pageForm.DETAIL_SQL }}</div>
      </el-form-item>
      <el-form-item v-if="pageForm.DETAIL_SQL_NOTE" label="明细查询补充说明">
        <div style="white-space: pre-wrap" class="content">{{ pageForm.DETAIL_SQL_NOTE }}</div>
      </el-form-item>
      <el-form-item v-if="pageForm.REPORT_DESC" :label="t('mes_reports.description')">
        <div class="content">{{ pageForm.REPORT_DESC }}</div>
      </el-form-item>
      <el-form-item v-if="pageForm.AI_DESCRIPTION" :label="t('mes_reports.ai_description')">
        <div class="content">{{ pageForm.AI_DESCRIPTION }}</div>
      </el-form-item>
    </el-form>
  </el-drawer>
</template>

<style lang="less" scoped>
.no-margin {
  margin: 0;
}
.report-number { color: var(--ed-text-color-secondary); }
.sql-text { white-space: pre-wrap; }
.tables-list {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  overflow-wrap: anywhere;
  white-space: normal;
  font-size: 13px;
  line-height: 20px;
}
.report-health-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.health-refresh {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ed-text-color-secondary);
  cursor: pointer;
}
.health-refresh:hover:not(:disabled) { background: var(--ed-fill-color-darker); }
.health-refresh:disabled { opacity: 0.55; cursor: default; }
.training {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  position: relative;

  .datasource-yet {
    padding-bottom: 0;
    height: auto;
    padding-top: 80px;
  }

  :deep(.ed-table__cell) {
    cursor: pointer;
  }

  .knowledge-heading {
    display: flex;
    align-items: center;
    gap: 16px;
    white-space: nowrap;
  }

  .tool-left {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 16px;

    .page-title {
      font-weight: 500;
      font-size: 20px;
      line-height: 28px;
    }
  }

  .tool-row {
    display: flex;
    align-items: center;
    flex-direction: row;
    flex-wrap: wrap;
    margin-left: auto;
    --gap-size: 8px;
    gap: 8px;
  }

  .pagination-container {
    display: flex;
    justify-content: end;
    align-items: center;
    margin-top: 16px;
  }

  :deep(.trace-location > td) {
    background: var(--ed-color-primary-light-9, #e3f6ef);
  }

  .table-content {
    flex: 1;
    min-height: 0;
    min-width: 0;

    &.show-pagination_height {
      margin-bottom: 64px;
    }

    :deep(.ed-scrollbar__bar.is-horizontal) {
      height: 10px;
      z-index: 5;
    }
    :deep(.ed-scrollbar__bar.is-horizontal .ed-scrollbar__thumb) {
      background: #87909c;
      opacity: .75;
    }

    .preview-or-schema {
      height: 100%;
      .field-comment_d {
        display: flex;
        align-items: center;
        min-height: 24px;
      }
      .notes-in_table {
        max-width: 100%;
        display: -webkit-box;
        max-height: 66px;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 3; /* 限制行数为3 */
        overflow: hidden;
        text-overflow: ellipsis;
        word-break: break-word;
        white-space: pre-wrap;
      }
      .ed-icon {
        color: #646a73;
      }

      .user-status-container {
        display: flex;
        align-items: center;
        font-weight: 400;
        font-size: 14px;
        line-height: 22px;
        height: 24px;

        .ed-icon {
          margin-left: 8px;
        }
      }

      .field-comment {
        height: 24px;

        .ed-icon {
          position: relative;
          cursor: pointer;
          margin-top: 4px;

          &::after {
            content: '';
            background-color: #1f23291a;
            position: absolute;
            border-radius: 6px;
            width: 24px;
            height: 24px;
            transform: translate(-50%, -50%);
            top: 50%;
            left: 50%;
            display: none;
          }

          &:not(.not-allow):hover {
            &::after {
              display: block;
            }
          }

          &.not-allow {
            cursor: not-allowed;
          }
        }
        .ed-icon + .ed-icon {
          margin-left: 12px;
        }
      }

      .preview-num {
        margin: 12px 0;
        font-weight: 400;
        font-size: 14px;
        line-height: 22px;
        color: #646a73;
      }
    }
  }

  .bottom-select {
    position: absolute;
    height: 64px;
    width: calc(100% + 48px);
    left: -24px;
    bottom: 0;
    border-top: 1px solid #1f232926;
    display: flex;
    background-color: #fff;
    align-items: center;
    padding-left: 24px;
    background-color: #fff;
    z-index: 10;

    .danger-button {
      border: 1px solid var(--ed-color-danger);
      color: var(--ed-color-danger);
      border-radius: var(--ed-border-radius-base);
      min-width: 80px;
      height: 32px;
      line-height: 32px;
      text-align: center;
      cursor: pointer;
      margin: 0 16px;
      background-color: transparent;
    }

    .primary-button {
      border: 1px solid var(--ed-color-primary);
      color: var(--ed-color-primary);
      border-radius: var(--ed-border-radius-base);
      min-width: 80px;
      height: 32px;
      line-height: 32px;
      text-align: center;
      cursor: pointer;
      margin: 0 16px;
      background-color: transparent;
    }

    .selected {
      font-weight: 400;
      font-size: 14px;
      line-height: 22px;
      color: #646a73;
      margin-right: 12px;
    }
  }
}
</style>
<style lang="less">
.training-term_drawer {
  .ed-form-item--label-top .ed-form-item__label {
    margin-bottom: 4px;
  }

  .ed-form-item__label {
    color: #646a73;
  }

  .content {
    width: 100%;
    line-height: 22px;
    word-break: break-all;
  }

  .copy-icon {
    position: absolute;
    right: 0;
    top: -27px;
  }
}

.training-add_drawer {
  .ed-textarea__inner {
    line-height: 22px;
  }
}
.upload-user {
  height: 32px;
  .ed-upload {
    width: 100% !important;
  }
}
</style>
