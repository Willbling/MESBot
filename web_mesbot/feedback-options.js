const scenes = ['生产过站','品质不良','维修记录','工单管理'].map(name => ({name}))
const reportWarnings = {
  disabled_table:'依赖表已禁用', missing_table:'表不可访问或未找到',
  unconfigured_table:'依赖表未配置', unreachable:'数据源不可达', field_issue:'字段结构异常',
}
const fold = value => value.trim().toLowerCase()
const splitNames = value => value.split(/[\n,，;；]+/).map(v => v.trim()).filter(Boolean)

// Keep the user's text unless they explicitly choose a suggestion.
function combo(element, input, choices, choose, custom) {
  const box = element('div', null, 'fb-combo')
  const menu = element('div', null, 'fb-menu')
  menu.id = input.id + '-options'
  menu.setAttribute('role','listbox')
  input.setAttribute('role','combobox')
  input.setAttribute('aria-controls',menu.id)
  input.setAttribute('aria-autocomplete','list')
  input.after(box)
  box.append(input,menu)
  let index, matches
  function hide() {
    menu.hidden = true
    input.setAttribute('aria-expanded','false')
    input.removeAttribute('aria-activedescendant')
  }
  hide()
  function render() {
    index = -1
    input.removeAttribute('aria-activedescendant')
    const query = fold(input.value)
    matches = choices().filter(item => fold(item.name+' '+(item.detail || '')).includes(query))
    if (query && custom && !matches.some(item => fold(item.name) === query))
      matches.push({name:input.value.trim(), detail:'自定义'})
    menu.replaceChildren()
    if (!matches.length) menu.append(element('div',query ? '无匹配项，可直接填写' : '暂无候选，可直接填写','fb-empty'))
    matches.forEach((item,i) => {
      const row = element('div', null, 'fb-option')
      row.id = menu.id+'-'+i
      row.setAttribute('role','option')
      row.setAttribute('aria-selected','false')
      const name = element('span',item.name)
      name.dataset.health = item.status || ''
      row.append(name)
      if (item.detail) {
        const detail = element('small',item.detail)
        if (item.warning) {
          detail.dataset.health = 'abnormal'
          row.title = item.warning
        }
        row.append(detail)
      }
      row.onmousedown = e => e.preventDefault()
      row.onclick = () => { choose(item); hide() }
      menu.append(row)
    })
    const rect = input.getBoundingClientRect()
    const bounds = input.form.getBoundingClientRect()
    const above = rect.top - bounds.top
    const below = bounds.bottom - rect.bottom
    const up = below < 175 && above > below
    menu.classList.toggle('above',up)
    menu.style.maxHeight = Math.max(64,Math.min(210,(up ? above : below)-8))+'px'
    menu.hidden = false
    menu.scrollTop = 0
    input.setAttribute('aria-expanded','true')
  }
  input.onfocus = input.onclick = input.oninput = render
  input.onblur = hide
  input.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape' && !menu.hidden) {
      e.stopPropagation()
      hide()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (!menu.hidden && index >= 0) choose(matches[index])
      else if (custom && input.value.trim()) choose({name:input.value.trim()})
      hide()
    } else if (['ArrowDown','ArrowUp'].includes(e.key)) {
      e.preventDefault()
      if (menu.hidden) render()
      if (!matches.length) return
      if (index >= 0) menu.children[index].setAttribute('aria-selected','false')
      index = e.key === 'ArrowDown' ? (index+1)%matches.length : index <= 0 ? matches.length-1 : index-1
      const row = menu.children[index]
      row.setAttribute('aria-selected','true')
      input.setAttribute('aria-activedescendant',row.id)
      row.scrollIntoView({block:'nearest'})
    }
  }
  return {hide, refresh:() => { if (!menu.hidden) render() }}
}

export function feedbackOptions(form, element) {
  const {category, report_name:name, report_id:id} = form.elements
  const search = document.getElementById('fb-table-search')
  const tags = document.getElementById('fb-tags')
  let reports = [], tables = [], selected = [], linked
  const code = document.getElementById('fb-report-code')
  function showCode() {
    const match = reports.find(item => item.detail === id.value.trim() &&
      (!name.value.trim() || item.name === name.value.trim()))
    const warning = match?.warning
    code.textContent = id.value.trim() ? '编号 ' + id.value.trim() + (warning ? ' · ' + warning : '') : ''
    for (const node of [name,id,code]) node.dataset.health = match?.status || ''
  }
  const changed = () => form.dispatchEvent(new Event('input',{bubbles:true}))
  const chooseReport = item => {
    name.value = item.name
    id.value = item.detail
    showCode()
    linked = item
    changed()
  }
  for (const input of [name,id]) input.addEventListener('input',() => {
    if (linked) {
      const other = input === name ? id : name
      other.value = ''
      linked = null
    }
    showCode()
  })
  function resolveReport() {
    showCode()
    linked = reports.find(item => item.name === name.value && item.detail === id.value)
  }
  function paint() {
    tags.replaceChildren()
    for (const value of selected) {
      const item = tables.find(table => table.name === value)
      const chip = element('span',null,'fb-tag')
      const text = element('span',value)
      text.dataset.health = item?.status || 'pending'
      chip.title = ({normal:'正常', abnormal:'异常'}[item?.status] || '状态未知') + ' · ' + value
      const remove = element('button','×')
      remove.type = 'button'
      remove.setAttribute('aria-label','移除数据表 '+value)
      remove.onclick = () => {
        selected = selected.filter(other => other !== value)
        paint()
        changed()
      }
      chip.append(text,remove)
      tags.append(chip)
    }
  }
  function merged() {
    const names = splitNames(search.value).map(v => {
      const matches = tables.filter(t => fold(t.name) === fold(v))
      return matches.length === 1 ? matches[0].name : v
    })
    return [...new Set([...selected,...names])]
  }
  const controls = [
    combo(element,category,() => scenes,item => {category.value = item.name; changed()},true),
    combo(element,name,() => reports,chooseReport),
    combo(element,id,() => reports,chooseReport),
    combo(element,search,() => tables.filter(t => !selected.includes(t.name)),item => {
      search.value = item.name
      selected = merged()
      search.value = ''
      paint()
      changed()
    },true),
  ]
  return {
    setOptions(data) {
      reports = (data.reports || []).map(r => ({
        name:r.name, detail:String(r.id), status:r.status,
        warning:r.status === 'abnormal' ? reportWarnings[r.code] || '依赖异常' : '',
      }))
      tables = data.tables || []
      resolveReport()
      paint()
      controls.forEach(control => control.refresh())
    },
    reset(value = '') {
      controls.forEach(control => control.hide())
      search.value = ''
      selected = [...new Set(splitNames(value))]
      resolveReport()
      paint()
    },
    value:() => merged().join('\n'),
  }
}
