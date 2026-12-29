export function createExecutionUI({element, detail, tool, request, visitKnowledge}) {
  const stages = {
    interactions:'字段联动查询记录', understand:'理解问题', knowledge:'检索业务知识', query:'查询数据', chart:'生成图表', total:'统计匹配总数', details:'查询报表明细', other:'其他操作',
  }
  const states = {
    running:'执行中', failed:'失败', success:'已完成', timeout:'超时', interrupted:'已中断',
    cancelled:'已停止', stopping:'正在停止', skipped:'已跳过', unfinished:'状态待确认', disconnected:'连接中断', stopped:'已停止接收',
  }

  function isFieldMapping(step) {
    return step.operate === 'BUILD_RESULT_SCHEMA' || step.tool_name === 'build_result_schema' || step.stage === 'report'
  }

  function phaseOf(step) {
    if (step.error || step.status === 'failed') return 'error'
    if (step.status === 'running') return 'start'
    if (step.status && step.status !== 'success') return 'unfinished'
    return step.finish_time ? 'done' : 'unfinished'
  }

  function stageSummary(rows) {
    const last = rows.at(-1)
    if (last.phase === 'start') return stepName(last) + ' · 执行中'
    if (last.phase === 'unfinished') return states[last.status] || '状态待确认'
    if (last.phase === 'error') return stepName(last) + (last.status === 'timeout' ? ' · 超时' : ' · 失败')
    if (last.stage === 'interactions') return rows.length + ' 次点击 · ' + rows.filter(r=>r.phase==='error').length + ' 次失败'
    if (last.stage === 'total' || last.stage === 'details') return '已完成'
    if (last.stage === 'knowledge') {
      return rows.filter(r => r.table_count != null || r.match_count > 0).map(stepName).join('，') || '已完成'
    }
    if (isLookup(last) && last.row_count != null) return '补列查询返回 ' + last.row_count + ' 行'
    if (last.row_count != null) {
      return (last.attempt_no > 1 ? '第 ' + last.attempt_no + ' 次成功，' : '') + '返回 ' + last.row_count + ' 行'
    }
    return rows.some(r => r.phase === 'error') ? '已继续执行' : '已完成'
  }

  function executionStatus(info, events) {
    const tries = Math.max(0, ...Array.from(events.values(), step => step.attempt_no || 0))
    const retries = info.execution_meta?.retry_count ?? Math.max(0, tries - 1)
    const state = info.execution_status
    return (states[state] || '状态待确认') + (retries ? ' · ' + (state === 'success' ? '修正' : '重试') + ' ' + retries + ' 次' : '')
  }

  function renderProcess(steps, list, events, info) {
    if (info.execution_meta?.trace_version !== 2 && ![...events.values()].some(step => step.trace_version === 2)) return
    steps.firstChild.textContent = '执行过程 · ' + executionStatus(info, events)
    if (!events.size) return
    const groups = new Map()
    for (const step of events.values()) {
      if (isFieldMapping(step)) continue
      const key = step.stage || 'other'
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(step)
    }
    list.replaceChildren()
    for (const [key, rows] of groups) {
      const item = element('li', null, 'process-stage')
      const last = rows.at(-1)
      const state = last.phase === 'done' ? '✓' : last.phase === 'error' ? '×' : last.phase === 'start' ? '◉' : '–'
      item.append(element('span', state), element('span', stages[key] || key), element('small', stageSummary(rows)))
      item.dataset.phase = last.phase
      list.append(item)
    }
  }

  // Keep the recorded payload separate from the display model. Future evidence
  // (ranking, matched words, usage) belongs to individual entries, not the live catalogue.
  function knowledgeResult(step) {
    const raw = step.preset_details?.result ?? step.message
    const rows = []
    const add = (name, summary, fields, target, related = []) => {
      if (typeof name === 'string' && name)
        rows.push({index:rows.length + 1, name, summary, fields, target, related})
    }
    let title, column
    if (step.operate === 'CHOOSE_TABLE' && typeof raw === 'string') {
      title = '数据表'
      column = '表说明'
      for (const part of raw.split(/^# Table: /m).slice(1)) {
        const [head, ...lines] = part.split('\n')
        const [table, ...note] = head.split(',')
        add(table.trim(), note.join(',').trim(), {字段:lines.join('\n').trim()}, 'ds')
      }
    } else if (Array.isArray(raw)) {
      if (step.operate === 'MATCH_REPORT') {
        title = '报表'
        column = '编号 · 命中方式'
        for (const item of raw) {
          if (!item?.编号) continue
          const related = Array.isArray(item.关联表) ? item.关联表.filter(v=>typeof v === 'string') : []
          add(item.报表, [item.编号,item.命中].filter(Boolean).join(' · '), item,'reports',related)
        }
      } else if (step.operate === 'FILTER_TERMS') {
        title = '术语'
        column = '术语说明'
        for (const item of raw) {
          const words = Array.isArray(item?.words) ? item.words.filter(v=>typeof v === 'string') : []
          add(words[0], item?.description, {词组:words,说明:item?.description}, 'terms')
        }
      } else if (step.operate === 'FILTER_SQL_EXAMPLE') {
        title = 'SQL 示例'
        column = '示例 SQL'
        for (const item of raw) add(item?.question,item?.['suggestion-answer'],item,'examples')
      }
    }
    if (title === '数据表' && step.table_count != null && step.table_count !== rows.length) return
    if (!title || (!rows.length && raw.length) || (Array.isArray(raw) && rows.length !== raw.length)) return
    return {title,column,rows}
  }

  function knowledgePanel(box, result, navigate) {
    const raw = box.querySelector('pre')
    const list = element('div',null,'knowledge-list')
    list.hidden = true
    raw.before(list)
    function button(text, label, fn) {
      const el = element('button', text)
      el.type = 'button'
      el.title = label
      el.setAttribute('aria-label',label)
      el.onclick = event => { event.preventDefault(); event.stopPropagation(); fn(el) }
      return el
    }
    function link(page, value, label) {
      return navigate?.allowed(page)
        ? button(label+' ↗','前往'+label, el=>navigate.open(page,value,el))
        : element('span',label === '查看' ? '—' : label)
    }
    const mode = button('▦','切换为表格',()=>{
      if (!list.childElementCount) render()
      list.hidden = !list.hidden
      raw.hidden = !list.hidden
      mode.textContent = list.hidden ? '▦' : '{ }'
      mode.title = list.hidden ? '切换为表格' : '切换为文本'
      mode.setAttribute('aria-label',mode.title)
      box.open = true
    })
    mode.className = 'knowledge-switch'
    box.querySelector('summary').append(mode)
    function expand(row) {
      const cell = element('td')
      cell.colSpan = 4
      const fields = element('dl')
      fields.append(element('dt','名称'),element('dd',row.name))
      for (const [label,value] of Object.entries(row.fields)) {
        if (value == null || value === '' || value === row.name || (label==='关联表' && row.related.length)) continue
        const text = typeof value === 'object' ? JSON.stringify(value,null,2) : String(value)
        if (['{}','[]'].includes(text)) continue
        const dd = element('dd',Array.isArray(value) && value.every(x=>typeof x==='string') ? value.join('、') : text)
        fields.append(element('dt',label),dd)
      }
      if (row.related.length) {
        const dd = element('dd')
        for (const name of row.related) dd.append(link('ds',name,name))
        fields.append(element('dt','关联表'),dd)
      }
      cell.append(fields)
      const tr = element('tr')
      tr.append(cell)
      return tr
    }
    function render() {
      const {title,column,rows} = result
      const table = element('table')
      table.setAttribute('aria-label','检索结果 · '+title)
      const head = table.createTHead().insertRow()
      for (const heading of ['序号',title,column,'定位']) head.append(element('th',heading))
      const body = table.createTBody()
      for (const row of rows) {
        const tr = body.insertRow()
        let extra
        const toggle = button('▸ '+row.name,row.name,()=>{
          if (!extra) {
            extra = expand(row)
            tr.after(extra)
          } else extra.hidden = !extra.hidden
          toggle.textContent = (extra.hidden ? '▸ ' : '▾ ')+row.name
          toggle.setAttribute('aria-expanded',String(!extra.hidden))
        })
        toggle.setAttribute('aria-expanded','false')
        tr.onclick = e=>{if(!e.target.closest('button') && !window.getSelection()?.toString()) toggle.click()}
        tr.insertCell().textContent = row.index
        tr.insertCell().append(toggle)
        tr.insertCell().append(element('span',row.summary || '—','knowledge-excerpt'))
        const value = row.target === 'reports' ? row.fields.编号 : row.name
        const jump = link(row.target,String(value),'查看')
        if (jump.tagName === 'BUTTON') jump.setAttribute('aria-label','定位'+title+' '+row.name)
        tr.insertCell().append(jump)
      }
      list.append(table)
    }
  }

  function stageContainer(view, step) {
    const mapping = isFieldMapping(step)
    if (step.trace_version !== 2 && !mapping) return view.body
    const stage = mapping ? 'query' : step.stage || 'other'
    const key = step.section || stage
    if (!view.stages.has(key)) {
      const body = element('div')
      const group = detail(stages[stage] || stage, body)
      group.className = 'trace-stage'
      group.open = key !== 'query' && step.phase === 'start'
      const summary = element('small')
      group.firstChild.append(summary)
      view.stages.set(key, {group, body, summary, stage})
      view.body.append(group)
    }
    return view.stages.get(key).body
  }

  function publicDescription(step) {
    if (step.status === 'timeout') return '响应超时'
    if (step.phase === 'error') {
      return ({field:'字段引用无效', syntax:'SQL 语法或分组错误', database:'数据库执行失败', timeout:'响应超时'})[step.error_kind] || '步骤未完成'
    }
    if (step.row_count != null) return '查询返回 ' + step.row_count + ' 行'
    if (step.match_count != null || step.table_count != null) return stepName(step)
    return states[step.status] || stepName(step)
  }

  const operations = {
    MATCH_REPORT: '匹配报表', COMPLETE_QUESTION: '问题补全', EXTRACT_KEYWORDS: '提取关键词', FILTER_TERMS: '匹配术语',
    FILTER_SQL_EXAMPLE: '匹配 SQL 示例', FILTER_CUSTOM_PROMPT: '匹配自定义提示词',
    CHOOSE_TABLE: '匹配数据表', CHOOSE_DATASOURCE: '选择数据源', GENERATE_SQL: '生成 SQL',
    GENERATE_SQL_WITH_PERMISSIONS: '应用数据权限', GENERATE_DYNAMIC_SQL: '生成动态 SQL',
    EXECUTE_SQL: '执行 SQL', GENERATE_CHART: '生成图表结构', GENERATE_PICTURE: '渲染图表',
    ANALYSIS: '分析结果', PREDICT_DATA: '预测数据',
  }
  function isLookup(step) {
    return step.tool_name === 'rule_lookup' || (step.operate === 'EXECUTE_SQL' &&
      step.tool_name === 'execute_sql' && !!step.preset_details?.action)
  }
  function stepName(step) {
    if (isLookup(step)) return '补充业务规则'
    if (step.tool_name === 'execute_sql') return '执行 SQL'
    if (isFieldMapping(step)) return '字段映射'
    if (step.tool_name === 'detail_click') return step.preset_details?.action || '查询明细'
    if (step.tool_name === 'count_result') return '统计匹配总数'
    if (step.tool_name === 'report_details') return '查询报表明细'
    let count = step.table_count
    if (count == null && step.operate === 'CHOOSE_TABLE' && typeof step.message === 'string') {
      const headers = step.message.match(/^# Table: .+/gm)
      if (headers) count = headers.length
    }
    const name = operations[step.operate] || step.operate || '历史步骤'
    if (count != null) return name + ' · ' + count + ' 张表'
    const unit = { MATCH_REPORT: '份报表', FILTER_TERMS: '个术语', FILTER_SQL_EXAMPLE: '条示例' }[step.operate]
    const matches = step.match_count ??
      (step.local_operation && Array.isArray(step.message) ? step.message.length : null)
    return unit && matches != null ? name + ' · ' + matches + ' ' + unit : name
  }
  function traceField(container, label, value) {
    if (value == null || value === '') return
    container.append(element('small', label, 'meta'),
      element('pre', typeof value === 'string' ? value : JSON.stringify(value, null, 2)))
  }
  function presetSections(content, step) {
    const data = step.preset_details
    if (!data) return
    function add(key, label, value) {
      if (value == null || value === '') return
      const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
      const box = detail(label, element('pre', text))
      box.className = 'preset-field'
      box.dataset.field = key
      content.append(box)
    }
    const labels = {system:'系统提示词', human:'输入', user:'输入', ai:'上下文回复', assistant:'上下文回复'}
    for (const [index, input] of (data.inputs || []).entries()) {
      add('input-' + index, labels[input.role] || '输入', input.content)
    }
    const model = step.step_type === 'model'
    const finished = step.phase !== 'start'
    add('reasoning', '思考过程', data.reasoning || (model && finished ? '没有记录到模型推理内容' : ''))
    add('output', '模型输出', data.output || (model && finished ? '没有记录到模型输出' : ''))
    add('effective', '实际采用的问题', data.effective_question)
    if (data.completion_reason === 'model_error') add('fallback', '补全说明', '模型调用失败')
    if (data.completion_reason === 'invalid_output') add('fallback', '补全说明', '模型输出未通过校验')
    if (step.operate === 'EXTRACT_KEYWORDS' && finished) {
      const keywords = data.keywords || ('keywords' in data ? '未记录有效关键词' : '请在任务结束后查看已保存的关键词')
      add('keywords', '提取的关键词', keywords)
      if (data.expanded && data.expanded !== data.keywords) add('expanded', '扩展关键词', data.expanded)
    }
    if (isLookup(step)) add('lookup', '补列方式', (step.preset_details?.action || '自动补列') + ' · 程序根据主查询返回的键值批量查询并合并字段，不改写主查询，也不再次调用模型。')
    add('sql', '执行 SQL', data.sql)
    add('result', '运行结果', data.result)
    add('code', '数据库错误码', data.database_code)
    if (data.interaction) {
      const d = data.interaction
      const source = {model:'模型引用',verified:'唯一匹配',field:'字段联动',raw:'主查询原始记录'}
      const lines = [source[d.origin] || '行联动', step.start_time?.replace('T',' ').slice(0,19)]
      if (d.report) lines.push('报表 ' + d.report + ' · 规则版本 ' + d.version)
      if (d.row != null) lines.push('原始第 ' + (d.row + 1) + ' 行 · ' + (d.fields || []).join(', '))
      if (d.failure) lines.push(d.failure === 'unavailable' ? '权限、范围或配置无法确认' : '查询失败')
      else lines.push('展示 ' + d.count + ' 行' + (d.total != null ? ' · 共 ' + d.total + ' 行' : ' · 已截断'))
      add('interaction','明细查询',lines.filter(Boolean).join('\n'))
    } else add('action', '操作', data.action)
    add('note', '步骤说明', data.note)
  }

  function saveSections(row) {
    const expanded = new Map()
    for (const box of row.content.querySelectorAll('.preset-field[open]')) {
      expanded.set(box.dataset.field, box.lastChild.scrollTop)
    }
    return expanded
  }

  function restoreSections(row, expanded) {
    for (const box of row.content.querySelectorAll('.preset-field')) {
      if (!expanded.has(box.dataset.field)) continue
      box.open = true
      box.lastChild.scrollTop = expanded.get(box.dataset.field)
    }
  }

  function executionStepContent(step) {
    const content = element('div')
    if (step.model_name) traceField(content, '使用模型', step.model_name)
    if (isFieldMapping(step) && step.phase === 'done') {
      const fields = step.preset_details?.result ?? step.message
      if (Array.isArray(fields) && fields.length && fields.every(f => typeof f?.value === 'string')) {
        const sources = {custom_comment:'自定义备注', field_comment:'字段注释', model:'模型建议',
          alias:'查询别名', raw:'原始字段', role_join:'关联字段', role_alias:'结果别名', role_model:'模型区分同源字段'}
        const lines = fields.map(f => {
          const source = Object.hasOwn(sources, f.source) ? sources[f.source] : f.source
          return f.value + ' → ' + (f.name || f.value) + (source ? '（' + source + '）' : '')
        })
        content.append(element('pre', lines.join('\n')))
        return content
      }
    }
    if (step.trace_version === 2) {
      traceField(content, '执行结果', publicDescription(step))
      presetSections(content, step)
      if (step.model_diagnosis) traceField(content, '用量说明', '此步骤包含模型错误诊断')
      if (step.recovered_from?.length) traceField(content, '恢复情况', '修正后执行成功')
      if (step.total_tokens == null && step.step_type === 'model' && step.phase !== 'start')
        traceField(content, '模型用量', '未返回用量')
      return content
    }
    if (Array.isArray(step.message) && !step.local_operation) {
      const messages = step.message
      const final = messages[messages.length - 1]
      const role = final?.type || final?.role
      const hasOutput = role === 'ai' || role === 'assistant'
      const inputs = hasOutput ? messages.slice(0, -1) : messages
      const labels = {system: '系统提示词', human: '输入', user: '输入', ai: '上下文回复', assistant: '上下文回复'}
      for (const message of inputs)
        traceField(content, labels[message?.type || message?.role] || '消息', message?.content ?? message)
      traceField(content, '模型推理', step.reasoning_content)
      if (hasOutput) traceField(content, '模型输出', final.content ?? final)
    } else {
      traceField(content, '模型推理', step.reasoning_content)
      traceField(content, '运行结果', step.message)
    }
    traceField(content, '步骤说明', step.summary)
    if (!content.childElementCount) content.textContent = '此步骤没有记录内容。'
    return content
  }
  function describePreset(p) {
    const flags = {business_rules:'业务规则',summary:'文字摘要',metrics:'统计指标',count_total:'补查总数',details:'关联明细',auto_chart:'自动生成图表',completion:'问题补全',keywords:'提取关键词',synonyms:'扩展同义词',
      reports:'报表辅助问数',catalog:'报表目录查询',terms:'匹配术语',examples:'匹配 SQL 示例',
      history:'对话历史',supplement:'补充表结构',diagnosis:'错误诊断'}
    const labels = {auto:'中文优先',comments:'字段备注优先',raw:'大写英文'}
    const lines = ['表头命名 · ' + (labels[p.headers] || '未记录')]
    if (p.mode === 'preset' || p.mode === 'preset_roles') {
      lines.unshift('工作模式 · ' + (p.mode === 'preset' ? '预设工作流（旧）' : '预设工作流'))
    }
    for (const [key,title] of Object.entries(flags)) {
      if (typeof p[key] === 'boolean') lines.push(title + ' · ' + (p[key] ? '开启' : '关闭'))
    }
    if (p.mode === 'preset_roles' && p.main_rows) lines.push('限行开启时主表最多 ' + p.main_rows + ' 行，统计超时 ' + p.count_seconds + ' 秒，明细最多 ' + p.detail_rows + ' 行 / ' + p.detail_mb + ' MB')
    if (p.attempts) lines.push('SQL 最多尝试 ' + p.attempts + ' 次，诊断超时 ' + p.diagnosis_seconds + ' 秒')
    for (const key of ['completion','keywords']) {
      if (p[key + '_seconds']) lines.push(flags[key] + ' · ' + p[key + '_seconds'] +
        ' 秒，估算 Token 预算（思考 / 输出）' + (p[key + '_thinking'] || '不限') + ' / ' + (p[key + '_output'] || '不限'))
    }
    return lines.join('\n')
  }
  const tokenFormat = new Intl.NumberFormat('en-US')
  function executionMonitor(question, saved, steps, list, chatId, datasource) {
    let resultTables
    function mountTables() {
      if (!drawer || !resultTables) return
      if (!drawer.tables) {
        const {beforeRules, ...tables} = resultTables()
        drawer.tables = tables
        if (beforeRules) {
          const content = element('div')
          const original = detail('主表 · 查询结果', content)
          original.className = 'detail-results original-result main-result'
          original.ontoggle = () => {
            if (original.open && !content.childElementCount) content.append(beforeRules())
          }
          drawer.original = original
        }
        if (drawer.tables.query) {
          const main = detail(beforeRules ? '业务规则补充后 · 查询结果' : '主表 · 查询结果', drawer.tables.query)
          main.className = beforeRules ? 'detail-results enriched-result' : 'detail-results main-result'
          main.open = false
          drawer.tables.query = main
        }
        if (drawer.tables.details && drawer.tables.details.tagName !== 'DETAILS') {
          const results = detail('查询结果', drawer.tables.details)
          results.className = 'detail-results'
          results.open = true
          drawer.tables.details = results
        }
      }
      const success = [...events.values()].reverse().find(step =>
        step.tool_name === 'execute_sql' && !isLookup(step) && !step.error &&
        (step.phase === 'done' || step.status === 'success'))
      const executed = success && drawer.rows.get(String(success.id))?.group
      const mapping = [...events.values()].find(isFieldMapping)
      const mapped = mapping && drawer.rows.get(String(mapping.id))?.group
      const anchor = mapped || executed
      const primary = drawer.original || drawer.tables.query
      if (anchor && primary && anchor.nextElementSibling !== primary) anchor.after(primary)
      for (const [stage, table] of Object.entries(drawer.tables)) {
        if (!table || (stage === 'query' && anchor && !drawer.original)) continue
        // Older records can have a saved chart without a staged trace.
        const section = [...drawer.stages.values()].reverse().find(v=>v.stage===stage && !v.click)
        const parent = section?.body || stageContainer(drawer, {trace_version:2, stage})
        if (table.parentNode === parent) continue
        parent.append(table)
        if (table.drawChart) {
          const {group} = section || drawer.stages.get(stage)
          const draw = () => {
            if (!group.open || !table.isConnected) return
            group.removeEventListener('toggle', draw)
            table.drawChart?.()
          }
          group.addEventListener('toggle', draw)
          draw()
        }
      }
    }
    let detailNotice = ''
    function renderIds() {
      if (!drawer?.ids) return
      const ids = drawer.ids
      ids.replaceChildren()
      const lines = []
      for (const [label, value] of [['会话 ID', saved?.chat_id ?? chatId], ['本轮记录 ID', recordId]]) {
        const line = label + '：' + (value ?? (running ? '等待生成' : '未记录'))
        ids.append(element('span', line))
        if (value != null) lines.push(line)
      }
      if (!lines.length) return
      const note = element('span')
      note.setAttribute('role','status')
      ids.append(tool('复制定位信息','copy', async () => {
        try {
          await navigator.clipboard.writeText(lines.join('\n'))
          note.textContent = '已复制'
        } catch {
          note.textContent = '请手动选择 ID 复制'
        }
      }), note)
    }
    const info = {execution_meta:saved?.execution_meta, execution_route:saved?.execution_route,
      usage_partial:saved?.usage_partial, execution_status:saved?.execution_status || (saved ? null : 'running')}
    function renderRules() {
      const usage = info.execution_meta?.rule_usage
      const query = drawer.stages.get('query')
      if (!query) return
      const disabled = info.execution_meta?.preset?.business_rules === false
      if (disabled || !Array.isArray(usage) || !usage.length) return
      const adjacent = [...drawer.stages.values()].find(v=>v.stage === 'knowledge' && v.group === query.group.previousElementSibling)
      const knowledge = adjacent?.body || stageContainer(drawer, {trace_version:2, stage:'knowledge', section:'rule-knowledge'})
      if (!adjacent) query.group.before(drawer.stages.get('rule-knowledge').group)
      let panel = knowledge.querySelector('.rule-picks')
      if (!panel) {
        panel = detail('业务规则', element('div'))
        panel.className = 'rule-picks'
        panel.firstChild.replaceChildren(element('span','业务规则','step-name'))
        knowledge.append(panel)
      }
      const body = panel.lastChild
      if (body.snapshot === usage) return
      body.snapshot = usage
      drawer.body.querySelectorAll(".rule-outcome").forEach(node=>node.remove())
      body.replaceChildren()
      const included = usage.filter(r=>r.included).length
      panel.firstChild.firstChild.textContent = '业务规则 · 传入 SQL 生成 ' + included + ' / ' + usage.length + ' 条'
      body.append(element('p',usage.length
        ? '仅列出本轮数据源的规则。提示内容供模型参考，是否采用需核对 SQL。自动补列的查询与主查询分别记录。'
        : '本轮没有适用于此数据源的规则。','meta'))
      const kinds = {prompt:'自然语言提示',lookup:'自动补列',require:'必带字段',detail:'报表范围明细',link:'字段联动'}
      const states = {disabled:'未启用',off:'明细开关关闭',report:'主报表未匹配',invalid:'配置或权限校验未通过',
        pending:'未完成结果核验',keyword:'关键词未命中',prompt:'已提供给模型',absent:'未输出触发字段',empty:'主表为空',
        checked:'必带字段校验通过',missing:'缺少必带字段',unverified:'未确认字段、权限或明细范围',failed:'补列失败',
        present:'已有该列',added:'已补列',bound:'已生成点击入口'}
      const panels = new Map()
      for (const r of usage) {
        const lines = [kinds[r.kind] + ' · v' + r.version, r.included ? '已传入 SQL 生成' : '未传入 SQL 生成']
        if (r.field) lines.push('触发字段 ' + r.field + (r.output ? ' → ' + r.output : ''))
        if (r.report) lines.push('关联报表 ' + r.report)
        if (r.match) lines.push('命中关键词 ' + r.match)
        if (r.text) lines.push(r.text)
        const label = r.included ? '已提供给模型' : states[r.status] || '未提供'
        const item = detail(r.name + ' · ' + label, element('pre',lines.join('\n')))
        const history = r.events || []
        if (!history.length && r.included && r.kind !== 'prompt') {
          lines.push('结果摘要（无步骤序号） ' + (states[r.status] || '待核实'))
          item.lastChild.textContent = lines.join('\n')
        }
        for (const change of history) {
          const anchor = [...events.values()].find(s=>s.step_index === change.after)
          const parent = drawer.rows.get(String(anchor?.id))?.group
          if (!parent) continue
          const description = change.status === 'added' ? '未匹配 ' + change.missing + ' 行，冲突 ' + change.conflicts + ' 行' : kinds[r.kind]
          const outcome = detail(r.name + ' · ' + (states[change.status] || '待核实'), element('pre',description))
          outcome.className = 'preset-field'
          if (!panels.has(parent)) {
            const group = detail('业务规则处理结果', element('div'))
            group.className = 'preset-field rule-outcome'
            if (isLookup(anchor)) parent.append(group)
            else parent.after(group)
            panels.set(parent, group)
          }
          const group = panels.get(parent)
          group.lastChild.append(outcome)
          group.firstChild.textContent = '业务规则处理结果 · ' + group.lastChild.childElementCount + ' 条'
        }
        item.className = 'preset-field'
        body.append(item)
      }
    }
    function sync() {
      renderProcess(steps, list, events, info)
      if (!drawer) return
      const models = new Set([...events.values()].map(s => s.model_name).filter(Boolean))
      drawer.models.textContent = '使用模型 · ' + ([...models].join('、') || (running ? '等待记录' : '未记录'))
      const preset = info.execution_meta?.preset
      if (preset) {
        if (!drawer.config.parentNode) drawer.stats.after(drawer.config)
        drawer.options.textContent = describePreset(preset)
      } else drawer.config.remove()
      mountTables()
      renderRules()
      if (!drawer.stages.size) return
      const count = [...events.values()].filter(s => s.operate === 'EXECUTE_SQL' && s.tool_name !== 'detail_click').length
      const mode = preset?.mode === 'preset' ? '预设工作流（旧）' : '预设工作流'
      drawer.note.textContent = [mode, info.execution_route === 'report_catalog' ? '报表目录' : '',
        executionStatus(info, events), count ? '执行 SQL ' + count + ' 次' : ''].filter(Boolean).join(' · ')
      for (const [stage, view] of drawer.stages) {
        const rows = [...events.values()].filter(s => !isFieldMapping(s) && (s.section || s.stage || 'other') === stage)
        if (rows.length) view.summary.textContent = stageSummary(rows)
      }
    }
    const bar = element('div', null, 'usage-bar')
    const tokens = element('span')
    const time = element('span')
    const inspect = tool('执行详情', 'log', open)
    inspect.dataset.tip = '执行详情'
    bar.append(tokens, time, inspect)
    const started = performance.now()
    const events = new Map()
    let previewFrame
    const preview = element('div', null, 'preset-preview')
    const tail = element('div')
    preview.append(tail)

    function hidePreview() {
      cancelAnimationFrame(previewFrame)
      previewFrame = null
      preview.remove()
      tail.textContent = ''
    }

    function streamPreset(step, event) {
      if (!step || event.execution_mode !== 'preset' || step.execution_mode !== 'preset') return
      const data = step.preset_details ??= {}
      if (event.reasoning) data.reasoning = (data.reasoning || '') + event.reasoning
      if (event.output) {
        step.outputStarted = true
        data.output = (data.output || '') + event.output
      }
      if (previewFrame != null) return
      previewFrame = requestAnimationFrame(() => {
        previewFrame = null
        if (!running || step.phase !== 'start') return
        if (step.outputStarted || !data.reasoning) preview.remove()
        else {
          tail.textContent = data.reasoning.slice(-4096).trimEnd().split(/\r?\n/).slice(-3).join('\n')
          if (tail.textContent && !preview.isConnected) steps.append(preview)
        }
        const row = drawer?.rows.get(step.id)
        if (!row?.group.open) return
        for (const name of ['reasoning','output']) {
          if (!data[name]) continue
          const box = row.content.querySelector('[data-field="' + name + '"]')
          if (!box) {
            row.refresh()
            break
          }
          const pane = box.lastChild
          const follow = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 12
          pane.textContent = data[name]
          if (box.open && follow) pane.scrollTop = pane.scrollHeight
        }
      })
    }
    let running = !saved, recordId = saved?.id, total = saved?.total_tokens ?? 0
    let duration = saved?.duration, drawer, timer
    const seconds = value => value == null ? '—' : Number(value).toFixed(2) + ' s'
    const elapsed = since => (performance.now() - since) / 1000

    function tick() {
      if (running) duration = elapsed(started)
      const value = info.usage_partial && !total ? '未知' : tokenFormat.format(total) + (info.usage_partial ? '（部分）' : '')
      tokens.textContent = '消耗 Tokens ' + value
      time.textContent = '耗时 ' + (duration == null ? '—' : Math.floor(duration) + ' s')
      if (!drawer) return
      drawer.tokens.textContent = value
      drawer.time.textContent = seconds(duration)
      for (const [key, step] of events) {
        const row = drawer.rows.get(key)
        if (row && step.phase === 'start') row.time.textContent = seconds(elapsed(step.started))
      }
    }

    function paint(key, step) {
      if (!drawer) return
      let row = drawer.rows.get(key)
      if (!row) {
        const name = element('span', null, 'step-name')
        const usage = element('span', null, 'step-usage')
        const time = element('span')
        const icon = element('span', null, 'step-state')
        const content = element('div')
        const group = detail('', content)
        group.firstChild.append(name, usage, time, icon)
        group.dataset.stepId = key
        const stage = isFieldMapping(step) ? 'query' : step.stage || 'other'
        const last = drawer.lastStep
        const click = step.tool_name === 'detail_click'
        if (step.trace_version === 2 || isFieldMapping(step)) {
          if (isFieldMapping(step) && drawer.stages.has('query')) step.section = 'query'
          else if (last?.stage === stage && last.click === click) step.section = last.section
          else step.section = drawer.stages.has(stage) && (last || click) ? stage + '-' + key : stage
          if (!isFieldMapping(step) || !last) drawer.lastStep = {stage,click,section:step.section}
        }
        const parent = stageContainer(drawer, step)
        if (isLookup(step) && step.section !== 'query' && step.section) {
          drawer.stages.get(step.section).group.firstChild.firstChild.textContent = '应用业务规则'
        }
        if (step.section) drawer.stages.get(step.section).click = click
        const lookup = isFieldMapping(step) && [...events.values()].find(s=>isLookup(s) && s.section === step.section)
        const firstLookup = lookup && drawer.rows.get(String(lookup.id))?.group
        if (firstLookup) firstLookup.before(group)
        else parent.append(group)
        row = {group, name, usage, time, icon, content}
        drawer.rows.set(key, row)
      }
      row.name.textContent = (!isLookup(step) && step.attempt_no ? '第 ' + step.attempt_no + ' 次 · ' : '') + stepName(step)
      row.usage.textContent = step.total_tokens > 0 ? tokenFormat.format(step.total_tokens) + ' tokens' : ''
      row.time.textContent = seconds(step.phase === 'start' ? elapsed(step.started) : step.duration)
      const [symbol, state] = {done:['✓','完成'], error:['×','失败'], start:['','执行中']}[step.phase] || ['–','未完成']
      row.icon.textContent = symbol
      row.icon.setAttribute('role','img')
      row.icon.setAttribute('aria-label',step.status === 'cancelled' ? '已停止' : state)
      row.icon.title = row.icon.getAttribute('aria-label')
      row.icon.dataset.phase = step.phase
      const refresh = () => {
        if (!row.group.open) return
        const expanded = saveSections(row)
        row.content.replaceChildren(executionStepContent(step.trace
          ? {...step, reasoning_content:step.trace.thought.textContent, message:step.trace.output.textContent}
          : step))
        if (step.stage === 'knowledge' && step.phase === 'done') {
          const box = row.content.querySelector('[data-field="result"]')
          const result = box && knowledgeResult(step)
          if (result?.rows.length) knowledgePanel(box,result,drawer.navigate)
        }
        restoreSections(row, expanded)
      }
      row.refresh = refresh
      row.group.ontoggle = refresh
      refresh()
    }

    let loading
    async function loadDetails(view) {
      if (!recordId) return
      try {
        loading ??= request('/chat/record/' + encodeURIComponent(recordId) + '/log')
        const log = await loading
        if (view && drawer !== view) return
        if (!log.steps?.length) {
          if (!events.size && !total) {
            info.usage_partial = true
            tick()
          }
          if (!events.size && drawer) drawer.note.textContent = '暂无步骤日志。'
          if (!events.size && !list.querySelector('.trace-empty')) list.append(element('li','暂无步骤日志。','trace-empty'))
          return
        }
        total = log.total_tokens ?? total
        duration = log.duration ?? duration
        for (const key of ['execution_mode','execution_route','execution_meta','execution_status','usage_partial']) {
          if (log[key] != null) info[key] = log[key]
        }
        const expanded = new Map()
        const groups = new Map()
        if (drawer) {
          drawer.note.textContent = ''
          for (const [key, row] of drawer.rows) {
            if (row.group.open) expanded.set(key, saveSections(row))
            row.group.remove()
          }
          for (const [key, stage] of drawer.stages) {
            groups.set(key, stage.group.open)
            stage.group.remove()
          }
          drawer.lastStep = null
          drawer.stages.clear()
          drawer.rows.clear()
        }
        events.clear()
        for (const [index, step] of log.steps.entries()) {
          const key = String(step.id ?? 'legacy-' + index)
          const row = {...step, id:key, phase:phaseOf(step), started:performance.now()}
          if (row.tool_name === "detail_click" && row.preset_details?.interaction?.origin === "raw") continue
          events.set(key, row)
          paint(key, row)
          if (drawer && expanded.has(key)) {
            const view = drawer.rows.get(key)
            view.group.open = true
            view.refresh()
            restoreSections(view, expanded.get(key))
          }
        }
        if (drawer) for (const [key, stage] of drawer.stages) {
          if (groups.has(key)) stage.group.open = groups.get(key)
        }
        sync()
        tick()
        return events
      } catch (err) {
        loading = null
        if (drawer) drawer.note.textContent = err.message
        else throw err
      } finally {
        if (!info.execution_status || info.execution_status === 'running') loading = null
      }
    }

    function open() {
      const dialog = element('dialog', null, 'execution-dialog')
      dialog.setAttribute('aria-label','执行详情')
      const header = element('header')
      const close = element('button','关闭')
      let closing = false
      function dismiss() {
        if (closing) return
        closing = true
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return dialog.close()
        const slide = dialog.animate(
          [{transform:getComputedStyle(dialog).transform}, {transform:'translateX(100%)'}],
          {duration:200, easing:'ease-in', fill:'forwards'},
        )
        slide.onfinish = slide.oncancel = () => dialog.close()
      }
      close.onclick = dismiss
      dialog.oncancel = event => { event.preventDefault(); dismiss() }
      dialog.onclick = event => {
        if (event.target === dialog && event.clientX < dialog.getBoundingClientRect().left) dismiss()
      }
      header.append(element('strong','执行详情'),close)
      const body = element('section',null,'execution-dialog-body')
      body.tabIndex = 0
      const stats = element('div',null,'execution-stats')
      const note = element('p',null,'meta')
      const options = element('pre')
      const config = detail('本轮工作流配置', options)
      config.className = 'preset-field'
      drawer = {body, note, stats, options, config, stages:new Map(), rows:new Map(), tokens:element('strong'), time:element('strong')}
      for (const [label, value] of [['消耗 Tokens',drawer.tokens],['耗时',drawer.time]]) {
        const stat = element('div')
        stat.append(element('small',label,'meta'),value)
        stats.append(stat)
      }
      traceField(body,'本轮问题',question)
      drawer.ids = element('div', null, 'execution-ids')
      renderIds()
      drawer.detailNote = element('p', detailNotice, 'meta')
      drawer.detailNote.hidden = !detailNotice
      const heading = element('div', null, 'execution-heading')
      heading.append(element('strong','执行详情'), note, drawer.detailNote)
      drawer.models = element('p', null, 'meta')
      body.append(drawer.ids, drawer.models, stats, heading)
      dialog.append(header,body)
      document.body.append(dialog)
      let suspended = false
      drawer.navigate = {
        allowed: page => Boolean(datasource && visitKnowledge && !document.getElementById(page === 'ds' ? 'ds-tab' : 'knowledge-tab').hidden),
        open(page, target, trigger) {
          if (suspended || closing || !this.allowed(page)) return
          const top = body.scrollTop
          suspended = true
          dialog.close()
          visitKnowledge(page, datasource, target, question, resume => {
            suspended = false
            if (!resume || !inspect.isConnected) return dispose()
            dialog.showModal()
            trigger.focus({preventScroll:true})
            body.scrollTop = top
          })
        }
      }
      dialog.onclose = () => {
        if (!suspended && !dialog.open) dispose()
      }
      function dispose() {
        for (const panel of dialog.querySelectorAll('.result-panel')) panel.dispose()
        drawer = null
        dialog.remove()
      }
      dialog.showModal()
      events.forEach((event,key) => paint(key,event))
      sync()
      tick()
      if (!running) {
        if (!events.size && recordId) note.textContent = '正在读取日志…'
        loadDetails(drawer)
      }
    }

    sync()
    tick()
    if (running) timer = setInterval(tick, 200)
    return {
      bar, loadDetails,
      invalidate() { loading = null; if (drawer) void loadDetails(drawer) },
      setTables(build) {
        resultTables = build
        mountTables()
      },
      detailNotice(message) {
        detailNotice = message
        if (drawer) {
          drawer.detailNote.hidden = false
          drawer.detailNote.textContent = message
        }
      },
      identify(id) { if (id != null && recordId !== id) { recordId = id; renderIds() } },
      update(event, trace) {
        if (!running) return
        const previous = events.get(event.id)
        if (previous && previous.phase !== 'start' && ['start','delta'].includes(event.phase)) return
        if (previous?.phase === 'error' && event.phase === 'done') return
        if (event.trace_version === 2 && event.phase === 'delta') return streamPreset(previous, event)
        if (event.trace_version === 2) hidePreview()
        const step = previous || {started:performance.now(), phase:'start', operate:event.operate}
        if (event.phase !== 'delta') {
          total -= step.total_tokens || 0
          Object.assign(step, event)
          total += step.total_tokens || 0
          step.summary = event.result
          if (step.phase !== 'start') step.duration ??= elapsed(step.started)
        }
        events.set(event.id, step)
        step.trace = trace
        if (!previous || event.phase !== 'delta') { paint(event.id,step); sync(); tick() }
      },
      flush() {
        if (!drawer) return
        for (const [id,step] of events) {
          if (step.phase === 'start') drawer.rows.get(id)?.refresh()
        }
      },
      stopping(value = true) {
        if (value) hidePreview()
        info.execution_status = value ? 'stopping' : 'running'
        steps.firstChild.textContent = '执行过程 · ' + states[info.execution_status]
        sync()
      },
      async stop(final, state) {
        info.execution_status = state
        hidePreview()
        clearInterval(timer)
        tick()
        running = false
        for (const [id,step] of events) {
          if (step.phase === 'start') {
            step.phase = 'unfinished'
            step.status = state === 'cancelled' ? 'cancelled' : 'unfinished'
            step.duration = elapsed(step.started)
            paint(id,step)
          }
        }
        sync()
        if (!recordId || !final) return
        if (drawer) return loadDetails(drawer)
        try {
          const usage = await request('/chat/record/' + encodeURIComponent(recordId) + '/usage')
          total = usage.total_tokens ?? total
          duration = usage.duration ?? duration
          Object.assign(info, usage)
          sync()
          tick()
        } catch { /* The streamed totals remain available. */ }
      },
    }
  }
  return { executionMonitor, stepName, isFieldMapping }
}
