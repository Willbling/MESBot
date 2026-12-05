import { initLayout, fillPicker, profile, resetView } from './workspace.js'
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
  for (const button of $('history').children) button.disabled = value
}
function renderHistory() {
  $('history').replaceChildren()
  for (const chat of history) {
    const button = element(
      'button',
      chat.brief || '新会话',
      String(chat.id) === String(current?.id) ? 'active' : '',
    )
    button.disabled = busy
    button.onclick = () => guarded(() => selectChat(chat.id))
    $('history').append(button)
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
  if (current) await selectChat(current.id)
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
function turn(question, model) {
  const box = element('article', null, 'turn')
  box.append(element('h3', question))
  if (model) box.append(element('small', model, 'meta'))
  const list = element('ol')
  const steps = detail('执行过程', list)
  steps.open = true
  box.append(steps)
  $('thread').append(box)
  const labels = new Set()
  return {
    box,
    steps,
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
    card.add('执行失败')
    card.box.append(element('p', record.error, 'error'))
  } else card.add(record.finish ? '已结束' : '尚无完成记录')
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
  $('thread').scrollTop = $('thread').scrollHeight
  controller = new AbortController()
  lock(true)
  let ended = false,
    failed = false,
    recordId,
    chart,
    hasData = false
  card.add('正在等待后端响应')
  try {
    const stream = await request(
      '/chat/question',
      post(
        {
          chat_id: current.id,
          question,
          ...(choice ? { custom_model: choice } : {}),
        },
        { stream: true, signal: controller.signal },
      ),
    )
    await consume(stream, (event) => {
      switch (event.type) {
        case 'id':
          recordId = event.id
          card.add('后端已建立问数记录')
          break
        case 'brief':
          current.brief = event.brief
          $('title').textContent = event.brief
          renderHistory()
          break
        case 'datasource-result':
          card.add('正在选择数据源')
          break
        case 'sql-result':
          card.add('正在生成 SQL')
          break
        case 'sql':
          card.add('SQL 已生成')
          card.box.append(detail('查看 SQL', element('pre', event.content)))
          break
        case 'sql-data':
          hasData = true
          card.add('查询执行成功')
          break
        case 'chart-result':
          card.add('正在生成图表配置')
          break
        case 'chart':
          chart =
            typeof event.content === 'string'
              ? parse(event.content)
              : event.content
          card.add('已生成图表配置')
          break
        case 'error':
          failed = true
          card.add('执行失败')
          card.box.append(
            element('p', event.content || '后端执行失败', 'error'),
          )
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
      card.steps.open = false
    }
  } catch (err) {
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
