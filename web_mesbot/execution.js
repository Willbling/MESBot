export function createExecutionUI({element, detail, tool, request}) {
  const stages = {
    understand:'理解问题', knowledge:'检索业务知识', query:'查询数据', chart:'生成图表', total:'统计匹配总数', details:'查询报表明细', other:'其他操作',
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
    if (last.stage === 'total' || last.stage === 'details') return '已完成'
    if (last.stage === 'knowledge') {
      return rows.filter(r => r.table_count != null || r.match_count > 0).map(stepName).join('，') || '已完成'
    }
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

  function stageContainer(view, step) {
    const mapping = isFieldMapping(step)
    if (step.trace_version !== 2 && !mapping) return view.body
    const key = mapping ? 'query' : step.stage || 'other'
    if (!view.stages.has(key)) {
      const body = element('div')
      const group = detail(stages[key] || key, body)
      group.className = 'trace-stage'
      group.open = key !== 'query' && step.phase === 'start'
      const summary = element('small')
      group.firstChild.append(summary)
      view.stages.set(key, {group, body, summary})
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
  function stepName(step) {
    if (isFieldMapping(step)) return '字段映射'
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
    add('sql', '执行 SQL', data.sql)
    add('result', '运行结果', data.result)
    add('code', '数据库错误码', data.database_code)
    add('action', '恢复操作', data.action)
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
    const flags = {summary:'文字摘要',metrics:'统计指标',count_total:'补查总数',details:'关联明细',auto_chart:'自动生成图表',completion:'问题补全',keywords:'提取关键词',synonyms:'扩展同义词',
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
  function executionMonitor(question, saved, steps, list, chatId) {
    let resultTables
    function mountTables() {
      if (!drawer || !resultTables) return
      if (!drawer.tables) {
        drawer.tables = resultTables()
        if (drawer.tables.details) {
          const results = detail('查询结果', drawer.tables.details)
          results.className = 'detail-results'
          results.open = true
          drawer.tables.details = results
        }
      }
      for (const [stage, table] of Object.entries(drawer.tables)) {
        if (!table) continue
        // Older records can have a saved chart without a staged trace.
        const parent = stage === 'chart'
          ? stageContainer(drawer, {trace_version:2, stage})
          : drawer.stages.get(stage)?.body || drawer.body
        if (table.parentNode === parent) continue
        parent.append(table)
        if (table.drawChart) {
          const {group} = drawer.stages.get(stage)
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
    function sync() {
      renderProcess(steps, list, events, info)
      if (!drawer) return
      const preset = info.execution_meta?.preset
      if (preset) {
        if (!drawer.config.parentNode) drawer.stats.after(drawer.config)
        drawer.options.textContent = describePreset(preset)
      } else drawer.config.remove()
      mountTables()
      if (!drawer.stages.size) return
      const count = [...events.values()].filter(s => s.operate === 'EXECUTE_SQL').length
      const mode = preset?.mode === 'preset' ? '预设工作流（旧）' : '预设工作流'
      drawer.note.textContent = [mode, info.execution_route === 'report_catalog' ? '报表目录' : '',
        executionStatus(info, events), count ? '执行 SQL ' + count + ' 次' : ''].filter(Boolean).join(' · ')
      for (const [stage, view] of drawer.stages) {
        const rows = [...events.values()].filter(s => !isFieldMapping(s) && (s.stage || 'other') === stage)
        if (rows.length) view.summary.textContent = stageSummary(rows)
      }
    }
    const bar = element('div', null, 'usage-bar')
    const tokens = element('span')
    const time = element('span')
    const inspect = tool('执行详情', 'log', open)
    inspect.append('执行详情')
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
        stageContainer(drawer, step).append(group)
        row = {group, name, usage, time, icon, content}
        drawer.rows.set(key, row)
      }
      row.name.textContent = (step.attempt_no ? '第 ' + step.attempt_no + ' 次 · ' : '') + stepName(step)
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
          drawer.stages.clear()
          drawer.rows.clear()
        }
        events.clear()
        for (const [index, step] of log.steps.entries()) {
          const key = String(step.id ?? 'legacy-' + index)
          const row = {...step, id:key, phase:phaseOf(step), started:performance.now()}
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
      body.append(drawer.ids, stats, heading)
      dialog.append(header,body)
      document.body.append(dialog)
      dialog.onclose = () => {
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
