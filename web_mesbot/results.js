const paths = {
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

export function resultView({element, data, chart, sql, excel, status}) {
  const rows = data.data || []
  const axis = chart?.axis || {}
  const multi = axis['multi-quota']?.value
  const axes = ['x','y','series'].flatMap(type => [axis[type]].flat()
    .filter(field => typeof field?.value === 'string')
    .map(field => ({...field, type, name:field.name || field.value,
      'multi-quota': Array.isArray(multi) && multi.includes(field.value)})))
  const names = new Map()
  for (const field of [...(Array.isArray(chart?.columns) ? chart.columns : []), ...axes]) {
    if (typeof field?.value === 'string' && field.name?.trim?.()) names.set(field.value, field.name)
  }
  const keys = rows.length ? Object.keys(rows[0]) : (data.fields || []).filter(k => typeof k === 'string')
  const title = chart?.title || '查询结果'
  const group = element('section', null, 'result-panel')
  const header = element('div', null, 'result-header')
  const toolbar = element('div', null, 'result-tools')
  header.append(element('strong', title), toolbar)
  const display = element('div', null, 'result-display')
  group.append(header, display)
  const formats = new Set()
  const numeric = keys.filter(key => {
    const sample = rows.find(row => row[key] != null && row[key] !== '')?.[key]
    return typeof sample === 'number' || /^[+-]?\d+(\.\d+)?$/.test(sample)
  })
  let sorted, direction = 0, labels = false, plot, revision = 0
  const types = chart?.type === 'pie' ? {pie:'饼图'} : {column:'柱状图',bar:'条形图',line:'折线图'}
  const canPlot = rows.length && axes.some(a => a.type === 'y') &&
    axes.some(a => a.type === (chart?.type === 'pie' ? 'series' : 'x'))
  let type = canPlot && Object.hasOwn(types, chart?.type) ? chart.type : 'table'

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
      sort.title = '排序 · ' + key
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
    const hide = () => { popup.hidden = true; trigger.setAttribute('aria-expanded','false') }
    const trigger = tool(label, icon, () => {
      if (!popup.hidden) return hide()
      popup.replaceChildren()
      fill(popup, hide)
      popup.hidden = false
      trigger.setAttribute('aria-expanded','true')
      popup.style.right = '0'
      const left = popup.getBoundingClientRect().left
      if (left < 12) popup.style.right = (left - 12) + 'px'
    })
    box.onfocusout = event => { if (!box.contains(event.relatedTarget)) hide() }
    box.onkeydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); hide(); trigger.focus() }
    }
    box.append(trigger, popup)
    toolbar.append(box)
    return trigger
  }

  let chartButton
  if (canPlot && chart?.type !== 'table') chartButton = menu('图表类型','chart',(popup,hide) => {
    for (const [kind,label] of Object.entries(types)) {
      const button = element('button',label)
      button.onclick = () => { hide(); type = kind; render() }
      popup.append(button)
    }
  })
  const tableButton = tool('表格','table',() => { type = 'table'; render() })
  const toggle = tool('显示标签','label',() => { labels = !labels; render() })
  toolbar.append(tableButton, toggle)
  menu('千分位设置',',000',popup => {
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
  if (sql) toolbar.append(tool('查看 SQL','SQL',() => {
    const dialog = element('dialog',null,'result-sql')
    const close = element('button','关闭')
    const copy = element('button','复制 SQL')
    close.onclick = () => dialog.close()
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(sql); copy.textContent = '已复制' }
      catch { copy.textContent = '请手动复制' }
    }
    dialog.append(element('strong','查看 SQL'),element('pre',sql),copy,close)
    document.body.append(dialog)
    dialog.onclose = () => dialog.remove()
    dialog.showModal()
  }))
  if (excel) menu('导出','export',(popup,hide) => {
    const download = element('button','导出 Excel')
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
    group.replaceWith(marker)
    const exit = tool('退出全屏','shrink',() => dialog.close())
    full.replaceWith(exit)
    dialog.append(group)
    document.body.append(dialog)
    dialog.onclose = () => {
      exit.replaceWith(full)
      marker.replaceWith(group)
      dialog.remove()
      full.focus()
    }
    dialog.showModal()
  })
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
  render()
  return group
}
