import { initLayout, fillPicker, profile, resetView, showPage } from './workspace.js'
initLayout()
const $ = (id) => document.getElementById(id)
const base = '/api/v1'
const storageKey = 'mesbot.session'
let token = sessionStorage.getItem(storageKey)
let current = null
let history = []
let sources = []
let models = []
let controller = null
let busy = false
let sdkReady
const chatScroll = $('chat-scroll')
let followStream = false
chatScroll.addEventListener('scroll', () => {
  followStream = chatScroll.scrollHeight - chatScroll.clientHeight - chatScroll.scrollTop < 8
})
const followLayout = new ResizeObserver(() => {
  if (controller && followStream) chatScroll.scrollTop = chatScroll.scrollHeight
})
followLayout.observe($('thread'))
followLayout.observe($('composer'))

function element(tag, text, cls) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = String(text)
  if (cls) node.className = cls
  return node
}
function parse(text) {
  // Current Edge and Chrome expose the original JSON token for snowflake IDs.
  return JSON.parse(text, (key, value, context) =>
    typeof value === 'number' &&
    Number.isInteger(value) &&
    !Number.isSafeInteger(value)
      ? context.source
      : value,
  )
}
function showQuestionError(card, value) {
  let detail
  if (typeof value === 'string' && value.startsWith('{')) {
    try {
      detail = parse(value)
    } catch {
      // Older records can contain plain database output.
    }
  }
  const message = detail?.message || value || '后端执行失败'
  card.add(message.startsWith('需要补充信息：') ? '等待补充信息' : '执行失败')
  card.box.append(element('p', message, 'error'))
  if (detail?.analysis) card.box.append(element('p', '原因分析　' + detail.analysis, 'error-explanation'))
  if (detail?.advice) card.box.append(element('p', '处理建议　' + detail.advice, 'error-explanation'))
}
function status(message = '') {
  $('notice').textContent = message
}
function logout() {
  resetView()
  sessionStorage.removeItem(storageKey)
  sessionStorage.removeItem('mesbot.models')
  token = null
  current = null
  history = []
  models = []
  sources = []
  $('thread').replaceChildren()
  $('history').replaceChildren()
  $('question').value = ''
  $('workspace').hidden = true
  $('login').hidden = false
  $('password').value = ''
}
async function request(path, options = {}) {
  const headers = new Headers(options.headers)
  if (token) headers.set('X-SQLBOT-TOKEN', 'Bearer ' + token)
  headers.set('Accept-Language', 'zh-CN')
  const res = await fetch(base + path, { ...options, headers })
  if (res.status === 401 && token) {
    logout()
    throw Error('登录已过期，请重新登录。')
  }
  if (
    res.ok &&
    options.stream &&
    res.headers.get('content-type')?.includes('text/event-stream')
  )
    return res
  if (
    res.ok &&
    options.download &&
    !res.headers.get('content-type')?.includes('json')
  )
    return res.blob()
  const body = parse(await res.text())
  if (!res.ok || body.code !== 0)
    throw Error(body.msg || body.detail || '请求失败（' + res.status + '）')
  if (options.stream) throw Error('服务器没有返回问数事件流。')
  return body.data
}
const post = (body, extra = {}) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
  ...extra,
})
function authenticateSDK() {
  if (!sdkReady)
    sdkReady = new Promise((resolve, reject) => {
      const script = element('script')
      script.src = '/xpack_static/license-generator.umd.js'
      script.onload = resolve
      script.onerror = () => reject(Error('登录组件加载失败，请检查后端服务。'))
      document.head.append(script)
    })
      .then(() => window.LicenseGenerator.init(base))
      .catch((err) => {
        sdkReady = null
        throw err
      })
  return sdkReady
}
$('credentials').onsubmit = async (e) => {
  e.preventDefault()
  $('sign-in').disabled = true
  $('login-error').textContent = ''
  try {
    await authenticateSDK()
    const encrypt = (value) => window.LicenseGenerator.sqlbotEncrypt(value)
    const credentials = new URLSearchParams({
      username: encrypt($('account').value),
      password: encrypt($('password').value),
    })
    const result = await request('/login/access-token', {
      method: 'POST',
      body: credentials,
    })
    if (!result.access_token)
      throw Error(
        result.need_change_pwd
          ? '请先在原版控制台修改初始密码，然后重新登录。'
          : '登录失败。',
      )
    token = result.access_token
    sessionStorage.setItem(storageKey, token)
    $('password').value = ''
    await openWorkspace()
  } catch (err) {
    $('login-error').textContent = err.message
  } finally {
    $('sign-in').disabled = false
  }
}
function lock(value) {
  busy = value
  for (const id of ['new', 'reload', 'logout', 'model', 'send'])
    $(id).disabled = value
  $('datasource').disabled = value || Boolean(current)
  $('stop').hidden = !controller
  $('send').hidden = Boolean(controller)
  for (const button of $('history').querySelectorAll('button')) button.disabled = value
}
let historyMenu
function closeHistoryMenu() {
  if (historyMenu) {
    historyMenu.trigger.setAttribute('aria-expanded', 'false')
    historyMenu.menu.remove()
    historyMenu = null
  }
}
document.addEventListener('click', e => {
  if (historyMenu && !historyMenu.menu.contains(e.target) && !historyMenu.trigger.contains(e.target)) closeHistoryMenu()
})
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && historyMenu) {
    historyMenu.trigger.focus()
    closeHistoryMenu()
  }
})
window.addEventListener('resize', closeHistoryMenu)
$('history').addEventListener('scroll', closeHistoryMenu)
function openHistoryMenu(trigger, chat) {
  const same = historyMenu?.trigger === trigger
  closeHistoryMenu()
  if (same || busy) return
  const menu = element('div', null, 'history-menu')
  const rename = element('button', '重命名')
  const remove = element('button', '删除')
  rename.onclick = () => {
    closeHistoryMenu()
    const brief = window.prompt('重命名会话（最多 20 个字）', chat.brief || '')?.trim()
    if (!brief || brief === chat.brief) return
    if (Array.from(brief).length > 20) return status('会话名称最多 20 个字。')
    void guarded(async () => {
      const saved = await request('/chat/rename', post({id: chat.id, brief}))
      chat.brief = saved
      if (String(current?.id) === String(chat.id)) {
        current.brief = saved
        $('title').textContent = saved
      }
      renderHistory()
    })
  }
  remove.onclick = () => {
    closeHistoryMenu()
    if (!window.confirm('删除“' + (chat.brief || '新会话') + '”？两个页面的这段会话都会删除。')) return
    void guarded(async () => {
      await request('/chat/' + encodeURIComponent(chat.id), post({id: chat.id, brief: chat.brief || ''}, {method: 'DELETE'}))
      history = history.filter(item => String(item.id) !== String(chat.id))
      const memory = modelMemory()
      delete memory[chat.id]
      sessionStorage.setItem('mesbot.models', JSON.stringify(memory))
      if (String(current?.id) === String(chat.id)) welcome()
      else renderHistory()
    })
  }
  menu.append(rename, remove)
  document.body.append(menu)
  const rect = trigger.getBoundingClientRect()
  menu.style.left = Math.max(4, Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 4)) + 'px'
  menu.style.top = (rect.bottom + menu.offsetHeight > innerHeight ? rect.top - menu.offsetHeight : rect.bottom) + 'px'
  historyMenu = {menu, trigger}
  trigger.setAttribute('aria-expanded', 'true')
  rename.focus()
}
function renderHistory() {
  closeHistoryMenu()
  $('history').replaceChildren()
  for (const chat of history) {
    const button = element(
      'button',
      chat.brief || '新会话',
      String(chat.id) === String(current?.id) ? 'active' : '',
    )
    button.disabled = busy
    button.onclick = () => guarded(() => selectChat(chat.id))
    const row = element('div', null, 'history-row')
    const more = element('button', '···', 'history-more')
    more.title = '会话操作'
    more.setAttribute('aria-label', '会话操作：' + (chat.brief || '新会话'))
    more.setAttribute('aria-expanded', 'false')
    more.disabled = busy
    more.onclick = () => openHistoryMenu(more, chat)
    row.append(button, more)
    $('history').append(row)
  }
}
function modelMemory() {
  return JSON.parse(sessionStorage.getItem('mesbot.models') || '{}')
}
function rememberModel() {
  if (current)
    sessionStorage.setItem(
      'mesbot.models',
      JSON.stringify({ ...modelMemory(), [current.id]: $('model').value }),
    )
}
$('model').onchange = rememberModel
function welcome() {
  current = null
  $('title').textContent = '生产问数'
  $('question').value = ''
  $('datasource').value = ''
  $('model').value = ''
  const box = element('div', null, 'welcome')
  box.append(
    element('small', 'MESBot / 新会话'),
    element('h1', '今天想了解哪项生产数据？'),
    element('p', '选择数据源后提问。也可以从下面的问题开始，调整时间或产线。'),
  )
  const examples = element('div', null, 'suggest')
  for (const q of [
    '昨天各产线的良率是多少？',
    '哪些工单还在进行中？',
    '本周各工序的不良数量是多少？',
  ]) {
    const b = element('button', q)
    b.onclick = () => {
      $('question').value = q
      $('question').focus()
    }
    examples.append(b)
  }
  box.append(examples)
  $('thread').replaceChildren(box)
  status(
    sources.length
      ? ''
      : '当前工作空间暂无可用数据源，请在原版控制台配置或联系管理员。',
  )
  renderHistory()
}
async function refresh() {
  const [ds, ms, chats, effective, user] = await Promise.all([
    request('/datasource/list'),
    request('/chat/model-options'),
    request('/chat/list'),
    request('/chat/default-model'),
    request('/user/info'),
  ])
  sources = ds
  models = ms
  history = chats
  profile(user)
  fillPicker('datasource', sources, '选择数据源')
  fillPicker(
    'model',
    models,
    effective ? '默认 · ' + effective.name : '无可用默认模型',
    effective,
  )
  if (!models.length) {
    const hint = new Option('此工作空间尚未授权其他模型', '')
    hint.disabled = true
    $('model').add(hint)
  }
  if (current && chats.some(chat => String(chat.id) === String(current.id))) await selectChat(current.id)
  else welcome()
}
async function guarded(fn) {
  if (busy) return
  lock(true)
  status()
  try {
    await fn()
  } catch (err) {
    status(err.message)
  } finally {
    lock(false)
  }
}
async function openWorkspace() {
  $('login').hidden = true
  $('workspace').hidden = false
  await guarded(refresh)
  if (token && new URLSearchParams(location.search).get('view') === 'report-examples') {
    showPage('reports')
  }
}
function detail(title, content) {
  const group = element('details')
  group.append(element('summary', title), content)
  return group
}
function tableView(rows, fields = []) {
  const result = element('div')
  result.append(element('p', '查询结果 · ' + rows.length + ' 行'))
  const keys = rows.length
    ? Object.keys(rows[0])
    : fields.filter((x) => typeof x === 'string')
  if (!keys.length) return result
  const wrap = element('div', null, 'table-wrap')
  const table = element('table')
  const head = table.createTHead().insertRow()
  for (const key of keys) head.append(element('th', key))
  const body = table.createTBody()
  let offset = 0
  const more = element('button', '显示更多行')
  const next = () => {
    for (const row of rows.slice(offset, offset + 100)) {
      const tr = body.insertRow()
      for (const key of keys) tr.insertCell().textContent = row[key] ?? '—'
    }
    offset += 100
    more.hidden = offset >= rows.length
  }
  next()
  more.onclick = next
  wrap.append(table)
  result.append(wrap, more)
  return result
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
  let count = step.table_count
  if (count == null && step.operate === 'CHOOSE_TABLE' && typeof step.message === 'string') {
    const headers = step.message.match(/^# Table: .+/gm)
    if (headers) count = headers.length
  }
  return (operations[step.operate] || step.operate) +
    (count != null ? ' · ' + count + ' 张表' : '')
}
function traceField(container, label, value) {
  if (value == null || value === '') return
  container.append(element('small', label, 'meta'),
    element('pre', typeof value === 'string' ? value : JSON.stringify(value, null, 2)))
}
async function showExecution(id, question) {
  const dialog = element('dialog', null, 'execution-dialog')
  dialog.setAttribute('aria-label', '执行详情')
  const header = element('header')
  const close = element('button', '关闭')
  close.onclick = () => dialog.close()
  header.append(element('strong', '执行详情'), close)
  const body = element('section', '正在读取日志…')
  dialog.append(header, body)
  document.body.append(dialog)
  dialog.onclose = () => dialog.remove()
  dialog.showModal()
  try {
    const log = await request('/chat/record/' + encodeURIComponent(id) + '/log')
    body.replaceChildren(element('p', (log.total_tokens ?? 0) + ' tokens' +
      (log.duration != null ? ' · ' + log.duration + ' 秒' : '')))
    traceField(body, '本轮问题', question)
    for (const step of log.steps || []) {
      const content = element('div')
      if (Array.isArray(step.message) && !step.local_operation) {
        for (const msg of step.message) {
          const roles = {system: '系统提示词', human: '输入', user: '输入', ai: '模型输出', assistant: '模型输出'}
          traceField(content, roles[msg.type || msg.role] || '消息', msg.content ?? msg)
        }
      } else traceField(content, '运行结果', step.message)
      traceField(content, '步骤说明', step.summary)
      traceField(content, '模型推理', step.reasoning_content)
      if (!content.childElementCount) content.textContent = '此步骤没有记录内容。'
      const state = step.error ? '失败' : step.finish_time ? '完成' : '未完成'
      body.append(detail([stepName(step), state, step.duration != null && step.duration + ' 秒',
        step.total_tokens > 0 && step.total_tokens + ' tokens'].filter(Boolean).join(' · '), content))
    }
    if (!log.steps?.length) body.append(element('p', '暂无步骤日志。'))
  } catch (err) { body.textContent = err.message }
}
function turn(question, model) {
  const box = element('article', null, 'turn')
  $('thread').append(element('p', question, 'user-bubble'))
  if (model) box.append(element('small', model, 'meta'))
  const list = element('ol')
  const steps = detail('执行过程', list)
  steps.open = true
  box.append(steps)
  $('thread').append(box)
  const labels = new Set()
  const trace = new Map()
  const inspect = element('button', '执行详情')
  inspect.hidden = true
  box.append(inspect)
  return {
    box,
    steps,
    identify(id) {
      inspect.hidden = false
      inspect.onclick = () => showExecution(id, question)
    },
    update(event) {
      let row = trace.get(event.id)
      if (!row) {
        const content = element('div', null, 'trace-content')
        const thought = element('pre')
        const output = element('pre')
        thought.hidden = output.hidden = true
        content.append(thought, output)
        const group = detail(stepName(event), content)
        const item = element('li')
        item.append(group)
        list.append(item)
        row = {group, thought, output}
        trace.set(event.id, row)
      }
      if (event.phase === 'delta') {
        for (const [node, text] of [[row.thought, event.reasoning], [row.output, event.output]]) {
          if (text) {
            node.hidden = false
            node.append(document.createTextNode(text))
            node.scrollTop = node.scrollHeight
          }
        }
        return
      }
      row.group.firstChild.textContent = stepName(event) + ' · ' +
        ({done: '完成', start: '执行中', error: '失败'}[event.phase] || event.phase)
      row.group.open = event.phase === 'start'
      if (event.result) {
        row.output.hidden = false
        row.output.textContent = event.result
      }
    },
    interrupt() {
      for (const row of trace.values()) {
        const heading = row.group.firstChild
        heading.textContent = heading.textContent.replace(/ · 执行中$/, ' · 中断')
      }
    },
    add(label) {
      if (!labels.has(label)) {
        labels.add(label)
        list.append(element('li', label))
      }
    },
  }
}
function addResult(card, data, chart, recordId) {
  const rows = data.data || []
  card.box.append(tableView(rows, data.fields))
  if (!rows.length) return
  const axis = chart?.axis
  const metric = Array.isArray(axis?.y) ? axis.y[0] : axis?.y
  if (axis?.x?.value && metric?.value) {
    const points = rows.slice(0, 12).map((row) => ({
      label: [row[axis.x.value], axis.series && row[axis.series.value]]
        .filter((v) => v != null)
        .join(' · '),
      value: row[metric.value],
    }))
    if (
      points.every(
        (p) =>
          p.value !== null &&
          p.value !== '' &&
          Number.isFinite(Number(p.value)) &&
          Number(p.value) >= 0,
      )
    ) {
      const scale = Math.max(1, ...points.map((p) => Number(p.value)))
      const bars = element('div', null, 'bars')
      for (const p of points) {
        const bar = element('div', null, 'bar')
        const fill = element('i')
        fill.style.width = (100 * Number(p.value)) / scale + '%'
        bar.append(element('span', p.label), fill, element('span', p.value))
        bars.append(bar)
      }
      card.box.append(
        detail(
          (metric.name || metric.value) +
            ' · 数值对比（前 ' +
            points.length +
            ' 行）',
          bars,
        ),
      )
    }
  }
  if (recordId) {
    const chatId = current.id
    const download = element('button', '导出 Excel')
    download.onclick = async () => {
      download.disabled = true
      try {
        const blob = await request(
          '/chat/record/' + recordId + '/excel/export/' + chatId,
          { download: true },
        )
        const link = element('a')
        link.href = URL.createObjectURL(blob)
        link.download = 'MESBot-' + recordId + '.xlsx'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      } catch (err) {
        status(err.message)
      } finally {
        download.disabled = false
      }
    }
    card.box.append(download)
  }
}
function savedRecord(record) {
  const name = models.find(
    (m) => String(m.id) === String(record.ai_modal_id),
  )?.name
  const card = turn(
    record.question || '问数结果',
    name || (record.ai_modal_id ? '模型 ID · ' + record.ai_modal_id : ''),
  )
  card.identify(record.id)
  if (record.sql) {
    card.add('SQL 已生成')
    card.box.append(detail('查看 SQL', element('pre', record.sql)))
  }
  if (record.data) {
    const data =
      typeof record.data === 'string' ? parse(record.data) : record.data
    if (Array.isArray(data.data)) {
      card.add('已取得查询结果')
      addResult(
        card,
        data,
        typeof record.chart === 'string' ? parse(record.chart) : record.chart,
        record.id,
      )
    }
  }
  if (record.chart) card.add('已生成图表配置')
  if (record.analysis) card.box.append(element('p', record.analysis))
  if (record.error) {
    showQuestionError(card, record.error)
  } else card.add(record.finish ? '已结束' : '尚无完成记录')
  let loaded = false
  card.steps.ontoggle = async () => {
    if (!card.steps.open || loaded) return
    loaded = true
    try {
      const log = await request('/chat/record/' + encodeURIComponent(record.id) + '/log')
      if (!log.steps?.length) return
      card.steps.querySelector('ol').replaceChildren()
      for (const [id, step] of log.steps.entries()) {
        const messages = step.message
        const output = Array.isArray(messages) && !step.local_operation
          ? messages.filter(msg => ['ai', 'assistant'].includes(msg.type || msg.role)).at(-1)?.content
          : messages
        const event = {...step, id}
        card.update({...event, phase: 'delta', reasoning: step.reasoning_content,
          output: typeof output === 'string' ? output : JSON.stringify(output, null, 2)})
        card.update({...event, result: step.summary, phase: step.error ? 'error' : step.finish_time ? 'done' : '未完成'})
      }
    } catch (err) {
      loaded = false
      card.add('步骤日志读取失败：' + err.message)
    }
  }
  card.steps.open = Boolean(record.error)
}
async function selectChat(id) {
  const chat = await request('/chat/' + encodeURIComponent(id) + '/with_data')
  current = chat
  $('title').textContent = chat.brief || '生产问数'
  $('datasource').value = String(chat.datasource ?? '')
  $('model').value = modelMemory()[id] || ''
  if ($('model').selectedIndex < 0) $('model').value = ''
  $('thread').replaceChildren()
  for (const r of chat.records || []) if (!r.first_chat) savedRecord(r)
  if (!$('thread').childElementCount)
    $('thread').append(element('p', '会话已就绪，可以发送第一个问题。', 'meta'))
  $('question').value = ''
  status()
  renderHistory()
}
async function consume(response, receive) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  function flush() {
    const blocks = buffer.split(/\r?\n\r?\n/)
    buffer = blocks.pop()
    for (const block of blocks) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5))
        .join('\n')
      if (data.trim()) receive(parse(data))
    }
  }
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      flush()
    }
    buffer += decoder.decode() + '\n\n'
    flush()
  } finally {
    reader.releaseLock()
  }
}
async function send() {
  const question = $('question').value.trim()
  if (!question) return
  if (!current && !$('datasource').value) {
    status('请先选择可用数据源。')
    return
  }
  const choice = $('model').value
  if (!current) {
    current = await request(
      '/chat/start',
      post({ datasource: $('datasource').value, question }),
    )
    history.unshift(current)
    $('thread').replaceChildren()
  }
  rememberModel()
  renderHistory()
  $('question').value = ''
  const card = turn(question, $('model').selectedOptions[0]?.text)
  followStream = true
  chatScroll.scrollTop = chatScroll.scrollHeight
  controller = new AbortController()
  lock(true)
  let ended = false,
    failed = false,
    recordId,
    chart,
    hasData = false
  try {
    const stream = await request(
      '/mes/chat/question',
      post(
        {
          chat_id: current.id,
          trace_steps: true,
          question,
          ...(choice ? { custom_model: choice } : {}),
        },
        { stream: true, signal: controller.signal },
      ),
    )
    await consume(stream, (event) => {
      switch (event.type) {
        case 'execution-step':
          recordId = event.record_id
          card.identify(recordId)
          card.update(event)
          break
        case 'id':
          recordId = event.id
          card.identify(recordId)
          break
        case 'brief':
          current.brief = event.brief
          $('title').textContent = event.brief
          renderHistory()
          break
        case 'sql':
          card.box.querySelector('.candidate-sql')?.remove()
          const query = detail('查看 SQL', element('pre', event.content))
          query.className = 'candidate-sql'
          card.box.append(query)
          break
        case 'sql-data':
          hasData = true
          break
        case 'chart':
          chart =
            typeof event.content === 'string'
              ? parse(event.content)
              : event.content
          break
        case 'error':
          failed = true
          card.interrupt()
          showQuestionError(card, event.content)
          break
        case 'finish':
          ended = true
          break
      }
    })
    if (hasData && recordId) {
      const data = await request(
        '/chat/record/' + encodeURIComponent(recordId) + '/data',
        { signal: controller.signal },
      )
      addResult(card, data, chart, recordId)
    }
    if (!failed) {
      if (!ended) throw Error('连接已结束，未收到完成事件。')
      card.add('本轮已完成')
      card.steps.open = true
    }
  } catch (err) {
    card.interrupt()
    card.add(
      err.name === 'AbortError'
        ? '已停止接收，可重新打开会话查看后端结果。'
        : err.message,
    )
  } finally {
    controller = null
  }
}
$('new').onclick = () => guarded(welcome)
$('reload').onclick = () => guarded(refresh)
$('logout').onclick = logout
$('stop').onclick = () => controller?.abort()
$('composer').onsubmit = (e) => {
  e.preventDefault()
  void guarded(send)
}
$('question').onkeydown = (e) => {
  if (e.ctrlKey && e.key === 'Enter' && !e.isComposing) {
    e.preventDefault()
    $('composer').requestSubmit()
  }
}
window.addEventListener('storage', (event) => {
  if (event.storageArea !== sessionStorage || event.key !== storageKey) return
  if (!event.newValue) return logout()
  if (event.newValue !== token) window.location.reload()
})
if (token) void openWorkspace()
