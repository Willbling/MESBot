const paths = {
  multi:'M9 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0M13 7h8m-8 10h8',
  copy:'M9 9h11v12H9z M15 6V3H4v12h2',
  close:'M6 6l12 12M6 18L18 6',
  table:'M3 4h18v16H3z M3 9h18M3 14h18M9 9v11M15 9v11',
  chart:'M3 3v18h18M7 17v-6m5 6V5m5 12V8',
  export:'M13 4H4v16h9m-2-8h10m-4-4 4 4-4 4',
  expand:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  shrink:'M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5',
  log:'M5 2h10l4 4v16H5z M14 2v5h5M9 12h6m-6 4h4',
  label:'M4 5h16v4M12 5v14M8 19h8',
}
export function tool(label, icon, action) {
  const button = document.createElement('button')
  button.title = label
  button.setAttribute('aria-label', label)
  button.className = 'result-tool'
  button.onclick = action
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('aria-hidden','true')
  const shape = document.createElementNS(svg.namespaceURI, paths[icon] ? 'path' : 'text')
  if (paths[icon]) shape.setAttribute('d', paths[icon])
  else {
    shape.setAttribute('x','12')
    shape.setAttribute('y','16')
    shape.textContent = icon
  }
  svg.append(shape)
  button.append(svg)
  return button
}

function save(blob, filename) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function formatted(value) {
  return String(value).replace(/^([+-]?)(\d+)(\.\d+)?$/, (_, sign, digits, fraction) =>
    sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction || ''))
}

// All panels share a single immutable row order. Each table sorts a private copy.
export function reportViews({element, data, chart, status, showSql}) {
  const {report, data: rows} = data
  if (report?.version !== 1 || !Array.isArray(rows)) return {}
  const names = new Map((Array.isArray(chart?.columns) ? chart.columns : []).map(c => [c.value, c.name]))
  const fmt = n => Number(n).toLocaleString('zh-CN',{maximumFractionDigits:2})
  const reached = report.reached || (report.shown == null && rows.length === 1000)
  const known = Number.isSafeInteger(report.total) && report.total >= rows.length
  let text = rows.length ? '主表返回 ' + fmt(rows.length) + ' 行。' : '本次查询没有返回记录。'
  if (known) {
    text = '共匹配 ' + fmt(report.total) + ' 行。' + (report.total > rows.length
      ? '当前仅展示前 ' + fmt(rows.length) + ' 行，另有 ' + fmt(report.total - rows.length) + ' 行未展示。'
      : '已全部展示。')
  } else if (reached) {
    const reasons = {timeout:'总数查询超时',failed:'总数查询未成功',disabled:'未开启总数查询',
      limited:'保留原查询范围，未额外统计'}
    text += (reasons[report.reason] || '此记录未保存总数') + '，无法确认是否还有更多记录。'
  }
  if (rows.length === 1 && !reached) {
    const facts = Object.entries(rows[0]).filter(([,v]) => v != null && v !== '').slice(0,4)
      .map(([k,v]) => (names.get(k) || k) + ' ' + String(v).slice(0,64))
    if (facts.length) text += facts.join('，') + '。'
  }
  if (report.metrics && rows.length > 1) {
    const stats = report.statistics || {}
    const pieces = []
    for (const [key,label,aliases] of [['n_wo','个工单',['work_order']],['n_sn','个不同的 SN',['serial_number','sn']],
      ['n_process','个工序',['process_id']]]) {
      const field = Object.keys(rows[0]).find(k => aliases.includes(k.toLowerCase()))
      const count = stats[key] ?? (!reached && field ? new Set(rows.map(r => r[field]).filter(v => v != null)).size : 0)
      if (+count) pieces.push(fmt(count) + ' ' + label)
    }
    if (pieces.length) text += (known ? '全部匹配记录' : '返回记录') + '涉及 ' + pieces.join('、') + '。'
    for (const [unit,label] of [['minutes','分钟'],['seconds','秒']]) {
      const field = Object.keys(rows[0]).find(k => ['elapsed_'+unit,'duration_'+unit].includes(k.toLowerCase()))
      const values = !reached && field ? rows.map(r => r[field]).filter(v => v != null && v !== '').map(Number).filter(Number.isFinite) : []
      const mean = stats['avg_'+unit] ?? (values.length ? values.reduce((a,b)=>a+b,0)/values.length : null)
      const max = stats['max_'+unit] ?? values.reduce((a,b)=>Math.max(a,b),-Infinity)
      if (mean != null && Number.isFinite(+max)) text += '平均耗时 ' + fmt(mean) + ' ' + label + '，最长 ' + fmt(max) + ' ' + label + '。'
    }
  }
  const summary = element('p',text,'report-summary')
  summary.hidden = report.summary === false && !reached
  const details = element('section', null, 'report-details')
  if (!Array.isArray(report.groups) || !Array.isArray(report.rows) || !Array.isArray(report.columns)) {
    return {summary, details}
  }
  const n = report.rows.length
  const joined = report.groups.length > 1
  let scope = report.aggregate ? '按原筛选条件另查的分组前记录' : '按原筛选条件另查的记录'
  scope += report.truncated ? '，仅展示前 ' + n + ' 行，结果已截断。' : '，共 ' + n + ' 行。'
  if (report.metrics !== false && Number.isSafeInteger(report.count) && report.count_key) {
    const key = Object.keys(rows[0] || {}).find(k => k.toLowerCase() === report.count_key)
    if (rows.length > 1 && key) {
      const largest = rows.reduce((max,row) => Math.max(max,Number(row[key])),0)
      const top = rows.filter(row => Number(row[key]) === largest)
      summary.textContent += '主表各组计数合计 ' + report.count + '，最高为 ' + largest +
        (top.length > 1 ? '（' + top.length + ' 组并列）' : '') + '。'
    }
  }
  if (Number.isSafeInteger(report.count) && !report.truncated) {
    scope += report.count === n ? '明细行数与统计合计一致。' : '明细行数与统计合计不一致，请核对查询时间与范围。'
  }
  if (joined) scope += '各表初始行序一致，重复记录已保留。'
  details.append(element('p', scope, 'meta'))
  if (!n) return {summary, details}
  const panels = report.groups.map((g,i) => ({...g,title:(i ? '关联表 · ' : '主对象 · ') + g.title}))
  if (joined) panels.unshift({start:0,end:report.columns.length,title:'全部关联字段',combined:true})
  let expanded
  panels.forEach((panel,i) => {
    const block = element('details')
    const title = panel.title
    const columns = report.columns.slice(panel.start,panel.end).map((c,index) => {
      if (!panel.combined) return c
      const source = report.groups.find(g => index >= g.start && index < g.end)
      return {...c,name:source.title + ' · ' + c.name,zh:source.title + ' · ' + (c.zh || c.name),
        raw:c.raw && source.table ? source.title + ' · ' + c.raw : c.raw}
    })
    const label = element('summary')
    label.append(element('span', title + ' · ' + columns.length + ' 列'))
    block.append(label)
    let content
    function materialize() {
      if (!content) {
        const items = report.rows.map(values => Object.fromEntries(
          columns.map((c,j) => [c.value,values[panel.start+j]])))
        content = {data:{data:items}, chart:{type:'table', title, schema_version:1, columns}, detail:true}
      }
      return content
    }
    if (!i && columns.length) expanded = () => ({
      ...materialize(), chart:{...materialize().chart, title:'全部关联字段'},
    })
    const show = () => {
      if (!block.open || block.querySelector('.result-panel')) return
      block.append(resultView({element,...materialize(),status,sql:showSql && report.sql}))
    }
    block.ontoggle = show
    block.open = !i && report.aggregate && !joined
    details.append(block)
    show()
  })
  return {summary, details, expanded}
}

// Keep the two independent row sets separate, including sorting and selection.
export function answerView(options, expanded) {
  const {element} = options
  const host = element('div', null, 'answer-view')
  let wide = false
  const panels = new Map()
  const compact = {
    available: !!expanded,
    host,
    switchView() {
      if (compact.exit) compact.exit.replaceWith(host.firstChild.expandButton)
      wide = !wide
      show()
      host.querySelector('.density-switch').focus()
    },
  }
  function show() {
    if (!panels.has(wide)) {
      const config = wide ? expanded() : {}
      panels.set(wide, resultView({...options, ...config, compact}))
    }
    host.replaceChildren(panels.get(wide))
    if (compact.exit) host.querySelector('.answer-expand').replaceWith(compact.exit)
  }
  show()
  return host
}

export function resultView({element, data, chart, sql, excel, status, detail=false, compact, chartMode="auto"}) {
  const rows = data.data || []
  const axis = chart?.axis || {}
  const multi = axis['multi-quota']?.value
  const axes = ['x','y','series'].flatMap(type => [axis[type]].flat()
    .filter(field => typeof field?.value === 'string')
    .map(field => ({...field, type, name:field.name || field.value,
      'multi-quota': Array.isArray(multi) && multi.includes(field.value)})))
  const names = new Map()
  const origins = new Map()
  const sources = {role_join:'关联字段', role_alias:'结果别名', role_model:'模型区分同源字段'}
  for (const field of [...(Array.isArray(chart?.columns) ? chart.columns : []), ...(chart?.schema_version ? [] : axes)]) {
    if (typeof field?.value === 'string' && field.name?.trim?.()) names.set(field.value, field.name)
    if (chart?.schema_version && Object.hasOwn(sources, field?.source)) {
      const lines = ['命名依据 · ' + sources[field.source]]
      if (sql && field.origin) lines.push('来源字段 · ' + field.origin)
      if (sql && field.via) lines.push('关联字段 · ' + field.via)
      origins.set(field.value, lines)
    }
  }
  const fields = new Map(detail ? chart.columns.map(c => [c.value,c]) : [])
  const keys = rows.length ? Object.keys(rows[0]) : (data.fields || []).filter(k => typeof k === 'string')
  if (!detail) for (const key of keys) {
    const label = names.get(key) || key
    fields.set(key, {name:label,zh:label,raw:key.toUpperCase()})
  }
  const title = chart?.title || '查询结果'
  const group = element('section', null, 'result-panel')
  const header = element('div', null, 'result-header')
  const toolbar = element('div', null, 'result-tools')
  header.append(element('strong', title), toolbar)
  const display = element('div', null, 'result-display')
  group.append(header, display)
  group.append(element('small', rows.length + ' 行 × ' + keys.length + ' 列' +
    (Number.isSafeInteger(data.report?.total) ? ' · 共 ' + data.report.total.toLocaleString('zh-CN') + ' 行' : ''), 'result-shape'))
  const formats = new Set()
  const numeric = keys.filter(key => {
    const sample = rows.find(row => row[key] != null && row[key] !== '')?.[key]
    return typeof sample === 'number' || /^[+-]?\d+(\.\d+)?$/.test(sample)
  })
  let sorted, direction = 0, labels = false, plot, revision = 0
  const types = chart?.type === 'pie' ? {pie:'饼图'} : {column:'柱状图',bar:'条形图',line:'折线图'}
  const canPlot = rows.length && axes.some(a => a.type === 'y') &&
    axes.some(a => a.type === (chart?.type === 'pie' ? 'series' : 'x'))
  const generated = chartMode !== 'query' && canPlot && !!chart?.type && chart.type !== 'table'
  if (chartMode === 'chart' && !generated) return null
  let type = chartMode === 'chart' && Object.hasOwn(types,chart.type) ? chart.type : 'table'

  function tableView() {
    const wrap = element('div', null, 'table-wrap')
    const table = element('table')
    table.setAttribute('aria-label', title + ' · ' + rows.length + ' 行')
    const head = table.createTHead().insertRow()
    const body = table.createTBody()
    let list, offset
    const more = element('button','显示更多行')
    function next() {
      for (const row of list.slice(offset, offset + 100)) {
        const tr = body.insertRow()
        for (const key of keys) {
          const cell = tr.insertCell()
          const value = row[key]
          cell.title = cell.textContent = value == null ? '—' : formats.has(key) ? formatted(value) : value
        }
      }
      offset += 100
      more.hidden = offset >= rows.length
    }
    more.onclick = next
    function refresh() {
      for (const [i,th] of [...head.cells].entries())
        th.setAttribute('aria-sort', keys[i] !== sorted || !direction ? 'none' : direction < 0 ? 'descending' : 'ascending')
      list = rows
      if (direction) {
        const collator = new Intl.Collator('zh-CN',{numeric:true})
        list = [...rows].sort((a,b) => {
          const x = a[sorted] ?? '', y = b[sorted] ?? ''
          const diff = x !== '' && y !== '' && Number.isFinite(+x) && Number.isFinite(+y)
            ? x-y || collator.compare(x,y) : collator.compare(x,y)
          return direction * diff
        })
      }
      offset = wrap.scrollTop = 0
      clearSelection()
      body.replaceChildren()
      next()
    }
    for (const key of keys) {
      const th = element('th')
      const sort = element('button', names.get(key) || key)
      const field = fields.get(key)
      const hint = [...new Set([field?.zh || field?.name, field?.raw || key, ...(origins.get(key) || [])])].filter(Boolean).join('\n')
      sort.setAttribute('aria-description',hint)
      const hideHint = () => {
        document.removeEventListener('scroll',moveHint,true)
        const tip = group.querySelector('.column-hint')
        tip?.hidePopover()
        tip?.remove()
      }
      const showHint = () => {
        hideHint()
        const tip = element('div',hint,'column-hint')
        tip.popover = 'manual'
        tip.setAttribute('role','tooltip')
        group.append(tip)
        tip.showPopover()
        document.addEventListener('scroll',moveHint,true)
        moveHint()
      }
      const moveHint = () => {
        const tip = group.querySelector('.column-hint')
        if (!tip || !group.isConnected) return hideHint()
        const rect = th.getBoundingClientRect()
        const x = rect.left + (rect.width - tip.offsetWidth) / 2
        tip.style.left = Math.max(6,Math.min(x,innerWidth - tip.offsetWidth - 6)) + 'px'
        tip.style.top = (rect.top > tip.offsetHeight + 8 ? rect.top - tip.offsetHeight - 7 : rect.bottom + 7) + 'px'
      }
      th.onpointerenter = showHint
      th.onpointerleave = sort.onblur = sort.onpointerdown = hideHint
      sort.onfocus = () => { if (sort.matches(':focus-visible')) showHint() }
      sort.onkeydown = e => { if (e.key === 'Escape') hideHint() }
      wrap.onscroll = hideHint
      sort.setAttribute('aria-label', sort.textContent)
      sort.onclick = () => {
        direction = sorted !== key || !direction ? -1 : direction === -1 ? 1 : 0
        sorted = key
        refresh()
      }
      th.append(sort)
      head.append(th)
    }
    let anchor, range, dragging
    table.tabIndex = 0
    function clearSelection() {
      for (const cell of body.querySelectorAll('.picked')) cell.classList.remove('picked')
      anchor = range = null
    }
    function select(cell) {
      const start = anchor
      clearSelection()
      anchor = start
      const top = Math.min(start.sectionRowIndex, cell.parentNode.sectionRowIndex)
      const bottom = Math.max(start.sectionRowIndex, cell.parentNode.sectionRowIndex)
      const left = Math.min(start.column, cell.cellIndex)
      const right = Math.max(start.column, cell.cellIndex)
      range = {top,bottom,left,right}
      for (let r = top; r <= bottom; r++)
        for (let c = left; c <= right; c++) body.rows[r].cells[c].classList.add('picked')
    }
    function copyText() {
      const {top,bottom,left,right} = range
      return list.slice(top,bottom+1).map(row =>
        keys.slice(left,right+1).map(key => row[key] ?? '').join('\t')).join('\n')
    }
    body.onmousedown = event => {
      const cell = event.target
      if (cell.tagName !== 'TD' || event.button !== 0) return
      event.preventDefault()
      table.focus({preventScroll:true})
      dragging = true
      if (!event.shiftKey || !anchor) anchor = {sectionRowIndex:cell.parentNode.sectionRowIndex,column:cell.cellIndex}
      select(cell)
    }
    body.onmouseover = event => {
      if (dragging && event.buttons === 1 && event.target.tagName === 'TD') select(event.target)
    }
    body.onmouseup = () => { dragging = false }
    table.onkeydown = event => { if (event.key === 'Escape') clearSelection() }
    table.oncopy = event => {
      if (!range) return
      event.preventDefault()
      event.clipboardData.setData('text/plain',copyText())
    }
    body.oncontextmenu = async event => {
      const cell = event.target
      if (cell.tagName !== 'TD') return
      event.preventDefault()
      const value = cell.classList.contains('picked') ? copyText() : list[cell.parentNode.sectionRowIndex][keys[cell.cellIndex]]
      try { await navigator.clipboard.writeText(String(value ?? '')); status('已复制') }
      catch { status('复制失败，请选中单元格后按 Ctrl+C。') }
    }
    wrap.append(table, more)
    wrap.onscroll = () => {
      if (!more.hidden && wrap.scrollHeight - wrap.clientHeight - wrap.scrollTop < 64) next()
    }
    if (!rows.length) wrap.append(element('p','暂无数据','meta'))
    refresh()
    return wrap
  }

  function menu(label, icon, fill) {
    const box = element('div',null,'result-menu')
    const popup = element('div',null,'result-options')
    popup.hidden = true
    const outside = e => { if (!box.contains(e.target)) hide() }
    const hide = () => {
      document.removeEventListener('pointerdown',outside,true)
      popup.hidden = true
      trigger.setAttribute('aria-expanded','false')
    }
    const trigger = tool(label, icon, () => {
      if (!popup.hidden) return hide()
      popup.replaceChildren()
      fill(popup, hide)
      popup.hidden = false
      document.addEventListener('pointerdown',outside,true)
      trigger.setAttribute('aria-expanded','true')
      popup.style.right = '0'
      const left = popup.getBoundingClientRect().left
      if (left < 12) popup.style.right = (left - 12) + 'px'
    })
    box.onfocusout = event => { if (event.relatedTarget && !box.contains(event.relatedTarget)) hide() }
    box.onkeydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); hide(); trigger.focus() }
    }
    box.append(trigger, popup)
    toolbar.append(box)
    return trigger
  }

  const tableButton = tool('表格','table',() => { type = 'table'; render() })
  if (compact) {
    const switcher = tool(detail ? '切换为略（主表）' : '切换为详（全部关联字段）',
      detail ? '略' : '详', compact.switchView)
    switcher.classList.add('density-switch')
    if (!compact.available) {
      switcher.disabled = true
      switcher.title = '本次查询没有可展示的关联明细'
    }
    toolbar.append(switcher)
  }
  if (!compact || generated) toolbar.append(tableButton)
  const headers = [...fields.values()]
  if (headers.length && headers.every(c => c.raw)) {
    let english = headers.every(c => c.name === c.raw) && headers.some(c => c.zh && c.zh !== c.raw)
    const switcher = tool('切换表头','EN',() => {
      english = !english
      const buttons = display.querySelectorAll('thead th button')
      keys.forEach((key,i) => {
        const button = buttons[i]
        const c = fields.get(keys[i])
        const label = english ? c.raw : c.zh || c.name
        names.set(keys[i], label)
        if (!button) return
        button.textContent = label
        button.setAttribute('aria-label',label)
      })
      updateSwitch()
    })
    function updateSwitch() {
      switcher.title = english ? '切换为中文表头' : '切换为英文表头'
      switcher.setAttribute('aria-label',switcher.title)
      switcher.querySelector('text').textContent = english ? '中' : 'EN'
    }
    updateSwitch()
    toolbar.append(switcher)
  }
  let chartButton
  if (generated) chartButton = menu('图表类型','chart',(popup,hide) => {
    for (const [kind,label] of Object.entries(types)) {
      const button = element('button',label)
      button.onclick = () => { hide(); type = kind; render() }
      popup.append(button)
    }
  })
  const toggle = tool('显示标签','label',() => { labels = !labels; render() })
  if (!compact) toolbar.append(toggle)
  if (!compact) menu('千分位设置',',000',popup => {
    popup.append(element('strong','千分位显示'))
    if (!numeric.length) popup.append(element('span','无数值列','meta'))
    for (const key of numeric) {
      const label = element('label')
      const check = element('input')
      check.type = 'checkbox'
      check.checked = formats.has(key)
      check.onchange = () => {
        if (check.checked) formats.add(key)
        else formats.delete(key)
        render()
      }
      label.append(check, names.get(key) || key)
      popup.append(label)
    }
  })
  if (!compact && sql) {
    const trigger = tool('查看 SQL','SQL',null)
    const dialog = element('section',null,'result-sql')
    dialog.popover = 'auto'
    dialog.setAttribute('role','dialog')
    dialog.setAttribute('aria-label','查看 SQL')
    trigger.popoverTargetElement = dialog
    const bar = element('div',null,'sql-actions')
    const feedback = element('small',null,'meta')
    feedback.setAttribute('role','status')
    const close = tool('关闭','close',() => dialog.hidePopover())
    const copy = tool('复制 SQL','copy',async () => {
      try { await navigator.clipboard.writeText(sql); feedback.textContent = '已复制' }
      catch { feedback.textContent = '请手动复制' }
    })
    bar.append(element('strong',detail ? '明细 SQL（各详情表共用）' : '查看 SQL'),feedback,copy,close)
    dialog.append(bar,element('pre',sql))
    group.append(dialog)
    toolbar.append(trigger)
    dialog.onbeforetoggle = e => {
      if (e.newState !== 'open') return
      feedback.textContent = ''
      const rect = trigger.getBoundingClientRect()
      const below = rect.bottom < innerHeight / 2
      dialog.style.top = below ? rect.bottom + 6 + 'px' : 'auto'
      dialog.style.bottom = below ? 'auto' : innerHeight - rect.top + 6 + 'px'
      dialog.style.maxHeight = (below ? innerHeight - rect.bottom : rect.top) - 16 + 'px'
      const width = Math.min(768, innerWidth - 24)
      dialog.style.left = Math.max(12, Math.min(rect.right, innerWidth - 12) - width) + 'px'
    }
  }
  if (excel) menu('导出','export',(popup,hide) => {
    const download = element('button',data.report?.rows?.length ? '导出 Excel（含明细）' : '导出 Excel')
    download.onclick = async () => {
      download.disabled = true
      try { save(await excel(), title + '.xlsx') }
      catch (err) { status(err.message) }
      finally { hide() }
    }
    popup.append(download)
    if (type !== 'table') {
      const png = element('button','导出图片')
      png.onclick = () => {
        hide()
        display.querySelector('canvas')?.toBlob(blob => blob && save(blob, title + '.png'))
      }
      popup.append(png)
    }
  })
  const full = tool('全屏','expand',() => {
    const dialog = element('dialog',null,'result-full')
    const marker = document.createComment('result')
    const target = compact?.host || group
    target.replaceWith(marker)
    const exit = tool('退出全屏','shrink',() => dialog.close())
    if (compact) compact.exit = exit
    full.replaceWith(exit)
    dialog.append(target)
    document.body.append(dialog)
    dialog.onclose = () => {
      if (compact) {
        compact.exit = null
        exit.replaceWith(target.firstChild.expandButton)
      } else exit.replaceWith(full)
      marker.replaceWith(target)
      dialog.remove()
      if (compact) target.firstChild.expandButton.focus()
      else full.focus()
    }
    dialog.showModal()
  })
  if (compact) {
    full.classList.add('answer-expand')
    group.expandButton = full
  }
  toolbar.append(full)
  async function render() {
    const version = ++revision
    plot?.destroy()
    plot = null
    toggle.hidden = type === 'table'
    toggle.title = labels ? '隐藏标签' : '显示标签'
    toggle.setAttribute('aria-label', toggle.title)
    toggle.setAttribute('aria-pressed', labels)
    chartButton?.setAttribute('aria-pressed', !toggle.hidden)
    tableButton.setAttribute('aria-pressed', toggle.hidden)
    if (toggle.hidden) return display.replaceChildren(tableView())
    const host = element('div',null,'result-plot')
    display.replaceChildren(host)
    try {
      const module = await import('./plots.js')
      if (revision !== version || !host.isConnected) return
      plot = module.plot(host, type, axes.map(a => ({...a, formatNumber:formats.has(a.value)})), rows, [...formats], labels)
    } catch {
      type = 'table'
      render()
      status('图表加载失败，已显示数据表。')
    }
  }
  group.dispose = () => { revision++; plot?.destroy() }
  if (chartMode === 'chart') {
    // A closed stage has no plot dimensions. Draw on the first expansion.
    group.drawChart = () => {
      group.drawChart = null
      render()
    }
  } else render()
  return group
}
