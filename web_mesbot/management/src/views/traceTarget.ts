import { nextTick, onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus-secondary'

export function useTraceTarget() {
  const { query } = useRoute()
  const { t } = useI18n()
  const source = typeof query.source === 'string' && /^\d+$/.test(query.source) ? query.source : ''
  const name = source && typeof query.locate === 'string' ? query.locate.trim() : ''
  let mounted = true
  onBeforeUnmount(() => { mounted = false })
  const missing = () => {
    if (mounted) ElMessage.warning(t('datasource.relevant_content_found'))
  }
  return { source, name, missing, active: () => mounted }
}

interface Entry {
  datasource?: string | number
  REPORT_ID?: string
  word?: string
  other_words?: string[]
  question?: string
  specific_ds?: boolean
  datasource_ids?: (string | number)[]
  advanced_application?: string | number | null
}

// Partial keyword hits are not enough to open a record.
export function useTraceList(kind: 'reports' | 'terms' | 'examples') {
  const target = useTraceTarget()
  let pending = Boolean(target.name)
  function matches(row: Entry) {
    if (row.advanced_application != null) return false
    if (kind === 'terms') {
      const applicable = !row.specific_ds || row.datasource_ids?.some(id => String(id) === target.source)
      return applicable && (row.word === target.name || row.other_words?.includes(target.name))
    }
    return String(row.datasource) === target.source &&
      (kind === 'reports' ? String(row.REPORT_ID) === target.name : row.question === target.name)
  }
  function locate(rows: Entry[], page: number, size: number, total: number,
                  load: (page: number) => void, open: (row: Entry) => void) {
    if (!pending || !target.active()) return
    const found = rows.filter(matches)
    if (!found.length && rows.length && page * size < total) {
      load(page + 1)
      return
    }
    pending = false
    if (found.length !== 1) return target.missing()
    nextTick(() => {
      if (!target.active()) return
      document.querySelector('.trace-location')?.scrollIntoView({block:'nearest'})
      open(found[0])
    })
  }
  const rowClass = ({row}: {row: Entry}) => target.name && matches(row) ? 'trace-location' : ''
  return { ...target, locate, rowClass }
}
