import { resultView, tool } from './results.js'
import { initLayout, fillPicker, profile, resetView, setChatSidebar, showPage } from './workspace.js'
import { createFeedback } from './feedback.js'
initLayout()
const $ = (id) => document.getElementById(id)
const feedback = createFeedback({request, status, element, labels: info => [
  sources.find(s => String(s.id) === info.datasource_id)?.name || info.datasource_id,
  models.find(m => String(m.id) === info.model_id)?.name || info.model_id,
]})
const base = '/api/v1'
const storageKey = 'mesbot.session'
let token = sessionStorage.getItem(storageKey)
let activeRole = null
let spaceAdmin = false
let activeSpace
let spaceLoad = 0
let checkingRole = false
let current = null
let history = []
let pinnedChats = new Set()
let pinStorageKey
let sources = []
let defaultDatasource = ''
let models = []
let hasDefaultModel = false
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
followLayout.observe(chatScroll)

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
  card.monitor.bar.before(element('p', message, 'error'))
}
function status(message = '') {
  $('notice').textContent = message
}
function logout() {
  $('space-loading').close()
  feedback.close(true)
  $('chat-search').close()
  $('chat-delete').close()
  $('password-dialog').close()
  closeHistoryMenu()
  sessionStorage.removeItem(storageKey)
  sessionStorage.removeItem('mesbot.models')
  token = null
  activeRole = null
  activeSpace = undefined
  $('space-name').textContent = '工作空间'
  $('spaces').hidePopover()
  resetView()
  current = null
  history = []
  pinnedChats = new Set()
  pinStorageKey = undefined
  models = []
  hasDefaultModel = false
  sources = []
  defaultDatasource = ''
  resetThread()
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
  if (!res.ok && typeof body === 'string' && body.startsWith('feedback_')) throw Error(body)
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
    if (result.need_change_pwd) {
      $('password').value = ''
      $('password-title').textContent = '请修改初始密码'
      $('password-dialog').showModal()
      return
    }
    if (!result.access_token) throw Error('登录失败。')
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
function initPasswordDialog() {
  const dialog = $('password-dialog')
  const form = $('password-form')
  const message = $('password-message')
  const save = $('save-password')
  const cancel = $('cancel-password')
  const fields = $('password-fields')
  const current = $('current-password')
  const next = $('new-password')
  const confirm = $('confirm-password')

  $('change-password').onclick = () => {
    $('settings').hidePopover()
    dialog.showModal()
  }
  cancel.onclick = () => dialog.close()
  dialog.oncancel = event => { if (save.disabled) event.preventDefault() }
  dialog.onclose = () => {
    form.reset()
    fields.hidden = save.hidden = false
    cancel.textContent = '取消'
    message.textContent = ''
    $('password-title').textContent = '修改密码'
    if (token) $('settings-toggle').focus()
    else $('password').focus()
  }
  form.oninput = () => { message.textContent = '' }
  form.onsubmit = async event => {
    event.preventDefault()
    if (save.disabled || save.hidden || (token && $('change-password').hidden)) return
    message.className = 'error'
    const length = Array.from(next.value).length
    if (length < 6 || length > 20) {
      message.textContent = '新密码长度应为 6 至 20 个字符。'
      next.focus()
      return
    }
    if (next.value !== confirm.value) {
      message.textContent = '两次输入的新密码不一致。'
      confirm.focus()
      return
    }
    save.disabled = cancel.disabled = true
    fields.inert = true
    save.textContent = '保存中…'
    message.textContent = ''
    try {
      if (token) {
        await request('/user/pwd', post({pwd: current.value, new_pwd: next.value}, {method:'PUT'}))
      } else {
        const encrypt = (value) => window.LicenseGenerator.sqlbotEncrypt(value)
        await request('/login/change-pwd', post({
          account: encrypt($('account').value),
          pwd: encrypt(current.value),
          new_pwd: encrypt(next.value),
        }))
      }
      form.reset()
      fields.hidden = save.hidden = true
      message.className = ''
      message.textContent = '密码已修改，下次登录请使用新密码。'
      cancel.textContent = '关闭'
    } catch {
      current.value = ''
      message.textContent = '修改失败，请检查当前密码、新密码要求和网络连接后重试。'
    } finally {
      fields.inert = false
      save.disabled = cancel.disabled = false
      save.textContent = '保存'
      if (dialog.open) (save.hidden ? cancel : current).focus()
    }
  }
}
initPasswordDialog()

function updateSendButton() {
  $('send').disabled = busy || !$('question').value.trim()
}
function setQuestion(value) {
  $('question').value = value
  updateSendButton()
}
$('question').addEventListener('input', updateSendButton)

function lock(value) {
  busy = value
  for (const id of ['new', 'new-compact', 'reload', 'space-toggle', 'logout', 'model'])
    $(id).disabled = value
  updateSendButton()
  $('datasource').disabled = value || Boolean(current)
  $('stop').hidden = !controller
  $('send').hidden = Boolean(controller)
  for (const button of document.querySelectorAll('#history button, #chat-search-results button'))
    button.disabled = value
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
function loadPins(user) {
  const key = 'mesbot.ui.pins.' + JSON.stringify([user.id ?? user.account, user.oid ?? null])
  if (key === pinStorageKey) return
  pinStorageKey = key
  pinnedChats = new Set()
  try {
    const ids = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(ids)) pinnedChats = new Set(ids.map(String))
  } catch {
    // An invalid or unavailable browser preference does not hide history.
  }
}
function savePins() {
  if (!pinStorageKey) return
  try {
    localStorage.setItem(pinStorageKey, JSON.stringify([...pinnedChats]))
  } catch {
    status('浏览器无法保存置顶设置。')
  }
}
function chatTitle(chat) {
  return chat.brief || '新会话'
}
const deleteChatDialog = $('chat-delete')
deleteChatDialog.onclick = (event) => {
  if (event.target !== deleteChatDialog) return
  const {left, right, top, bottom} = deleteChatDialog.getBoundingClientRect()
  if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom)
    deleteChatDialog.close('cancel')
}
function closeMobileSidebar() {
  if (!$('sidebar').inert && matchMedia('(max-width: 720px)').matches)
    setChatSidebar(false, {remember: false})
}
function editHistoryTitle(trigger, chat) {
  const row = trigger.closest('.history-row')
  const title = row.querySelector('.history-title')
  const input = element('input', null, 'history-edit')
  input.setAttribute('aria-label', '会话标题（最多 20 个字）')
  input.value = chat.brief || ''
  title.replaceWith(input)
  trigger.hidden = true
  input.focus()
  input.select()

  function finish(focus) {
    input.onblur = null
    input.replaceWith(title)
    trigger.hidden = false
    if (focus) trigger.focus()
  }
  async function save(focus) {
    if (busy || !input.isConnected) return
    const brief = input.value.trim()
    if (brief === (chat.brief || '')) return finish(focus)
    if (!brief || Array.from(brief).length > 20) {
      status('请输入 1 到 20 个字作为会话标题。')
      if (focus) input.focus()
      return
    }
    input.readOnly = true
    await guarded(async () => {
      const saved = await request('/chat/rename', post({id: chat.id, brief}))
      chat.brief = saved
      if (String(current?.id) === String(chat.id)) {
        current.brief = saved
        $('title').textContent = saved
      }
      finish(false)
      title.textContent = saved
      title.title = saved
      trigger.setAttribute('aria-label', '会话操作：' + saved)
    })
    input.readOnly = false
    if (focus && input.isConnected) input.focus()
    else if (focus) trigger.focus()
  }
  input.onkeydown = (event) => {
    if (event.isComposing || input.readOnly) return
    if (event.key === 'Escape') {
      event.preventDefault()
      finish(true)
      status()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      void save(true)
    }
  }
  input.onblur = () => { void save(false) }
}
function openHistoryMenu(trigger, chat) {
  const same = historyMenu?.trigger === trigger
  closeHistoryMenu()
  if (same || busy) return
  const menu = element('div', null, 'history-menu')
  const rename = element('button', '重命名')
  const id = String(chat.id)
  const pin = element('button', pinnedChats.has(id) ? '取消置顶' : '置顶')
  const remove = element('button', '删除')
  rename.onclick = () => {
    closeHistoryMenu()
    editHistoryTitle(trigger, chat)
  }
  pin.onclick = () => {
    if (!pinnedChats.delete(id)) pinnedChats.add(id)
    savePins()
    renderHistory(id)
  }
  remove.onclick = () => {
    closeHistoryMenu()
    if (busy) return
    const dialog = deleteChatDialog
    $('chat-delete-name').textContent = chatTitle(chat)
    dialog.returnValue = ''
    dialog.onclose = () => {
      if (dialog.returnValue !== 'delete') return
      if (String(current?.id) === id && !feedback.close()) return
      void guarded(async () => {
        await request('/chat/' + encodeURIComponent(chat.id), post({id: chat.id, brief: chat.brief || ''}, {method: 'DELETE'}))
        history = history.filter(item => String(item.id) !== id)
        if (pinnedChats.delete(id)) savePins()
        const memory = modelMemory()
        delete memory[chat.id]
        sessionStorage.setItem('mesbot.models', JSON.stringify(memory))
        if (String(current?.id) === id) welcome()
        else renderHistory()
      })
    }
    trigger.focus()
    dialog.showModal()
  }
  menu.append(pin, rename, remove)
  document.body.append(menu)
  const rect = trigger.getBoundingClientRect()
  menu.style.left = Math.max(4, Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 4)) + 'px'
  menu.style.top = (rect.bottom + menu.offsetHeight > innerHeight ? rect.top - menu.offsetHeight : rect.bottom) + 'px'
  historyMenu = {menu, trigger}
  trigger.setAttribute('aria-expanded', 'true')
  pin.focus()
}
function activity(chat) {
  return new Date(chat.latest_record_time || chat.create_time || NaN)
}
function calendarDay(date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000
}
function historyGroup(date, today) {
  const days = today - calendarDay(date)
  if (Number.isNaN(days)) return '日期未知'
  if (days <= 0) return '今天'
  if (days === 1) return '昨天'
  if (days <= 7) return '7 天内'
  if (days <= 30) return '30 天内'
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0')
}
function renderHistory(focusChatId) {
  closeHistoryMenu()
  const nav = $('history')
  const scrollTop = nav.scrollTop
  const groups = new Map()
  const today = calendarDay(new Date())
  const sorted = history.map(chat => ({chat, date: activity(chat)}))
  const timestamp = date => Number.isNaN(date.getTime()) ? -Infinity : date.getTime()
  sorted.sort((a, b) => timestamp(b.date) - timestamp(a.date))
  nav.replaceChildren()
  let focusTarget
  for (const {chat, date} of sorted) {
    const id = String(chat.id)
    const label = pinnedChats.has(id) ? '置顶' : historyGroup(date, today)
    if (!groups.has(label)) {
      const group = element('section', null, 'history-group')
      group.append(element('h3', label))
      groups.set(label, group)
    }
    const button = element(
      'button',
      chatTitle(chat),
      'history-title',
    )
    button.title = chatTitle(chat)
    if (id === String(current?.id)) button.setAttribute('aria-current', 'true')
    button.disabled = busy
    button.onclick = () => openHistoryChat(chat.id)
    const row = element('div', null, 'history-row')
    const more = element('button', '···', 'history-more')
    more.title = '会话操作'
    more.setAttribute('aria-label', '会话操作：' + chatTitle(chat))
    more.setAttribute('aria-expanded', 'false')
    more.disabled = busy
    more.onclick = () => openHistoryMenu(more, chat)
    row.append(button, more)
    groups.get(label).append(row)
    if (id === focusChatId) focusTarget = more
  }
  nav.append(...groups.values())
  if (groups.has('置顶')) nav.prepend(groups.get('置顶'))
  if (!history.length) nav.append(element('p', '暂无会话', 'history-empty'))
  nav.scrollTop = scrollTop
  focusTarget?.focus()
  if ($('chat-search').open) renderChatSearch()
}
function openHistoryChat(id) {
  return guarded(async () => {
    await selectChat(id)
    closeMobileSidebar()
  })
}
function renderChatSearch() {
  const query = $('chat-search-input').value.trim().toLocaleLowerCase()
  const results = $('chat-search-results')
  results.replaceChildren()
  results.hidden = !query
  if (!query) return
  for (const chat of history) {
    if (!chatTitle(chat).toLocaleLowerCase().includes(query)) continue
    const result = element('button', chatTitle(chat))
    result.title = chatTitle(chat)
    result.disabled = busy
    result.onclick = () => {
      $('chat-search').close()
      void openHistoryChat(chat.id)
    }
    results.append(result)
  }
  if (!results.childElementCount) results.append(element('p', '没有匹配的会话标题。'))
}
function openChatSearch() {
  closeHistoryMenu()
  $('chat-search-input').value = ''
  renderChatSearch()
  $('chat-search').showModal()
}
$('search-open').onclick = $('search-compact').onclick = openChatSearch
$('search-close').onclick = () => $('chat-search').close()
$('chat-search').onclick = (event) => {
  if (event.target === $('chat-search')) $('chat-search').close()
}
$('chat-search-input').oninput = renderChatSearch
$('chat-search-input').onkeydown = (event) => {
  if (event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    $('chat-search').close()
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'Enter') return
  event.preventDefault()
  const first = $('chat-search-results').querySelector('button:enabled')
  if (event.key === 'ArrowDown') first?.focus()
  else first?.click()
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
  setQuestion('')
  $('datasource').value = defaultDatasource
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
      setQuestion(q)
      $('question').focus()
    }
    examples.append(b)
  }
  box.append(examples)
  resetThread(box)
  chatScroll.scrollTop = 0
  status(
    sources.length
      ? ''
      : '当前工作空间暂无可用数据源，请在数据源页面配置或联系管理员。',
  )
  renderHistory()
}
async function refreshChoices() {
  const [ds, ms, effective, defaultSource] = await Promise.all([
    request('/datasource/list?active_only=true'),
    request('/chat/model-options'),
    request('/chat/default-model'),
    request('/mes/datasource/default'),
  ])
  sources = ds
  models = ms
  hasDefaultModel = Boolean(effective?.id)
  const dsChoice = $('datasource').value
  const modelChoice = $('model').value
  const oldDefault = defaultDatasource
  defaultDatasource = sources.some(source => String(source.id) === String(defaultSource))
    ? String(defaultSource)
    : ''
  fillPicker('datasource', sources, '请选择数据源')
  fillPicker(
    'model',
    models,
    hasDefaultModel ? '默认 · ' + effective.name : '请选择模型',
    hasDefaultModel ? effective : undefined,
  )
  if (!models.length) {
    const hint = new Option('此工作空间尚未授权其他模型', '')
    hint.disabled = true
    $('model').add(hint)
  }
  if (current) {
    if (sources.some(source => String(source.id) === dsChoice)) $('datasource').value = dsChoice
  } else {
    $('datasource').value = dsChoice !== oldDefault && sources.some(source => String(source.id) === dsChoice)
      ? dsChoice
      : defaultDatasource
  }
  if (models.some(model => String(model.id) === modelChoice)) $('model').value = modelChoice
}
async function refresh(switchedSpace) {
  const [chats, user] = await Promise.all([
    request('/chat/list'),
    request('/user/info'),
    refreshChoices(),
  ])
  if (switchedSpace && String(user.oid) !== String(switchedSpace.id)) throw Error('空间切换尚未生效')
  history = chats
  activeSpace = String(user.oid)
  loadPins(user)
  activeRole = user.mes_role
  spaceAdmin = Number(user.weight) > 0
  if (switchedSpace) $('space-name').textContent = switchedSpace.name
  else if (user.oid != null) void loadSpaceName()
  profile(user)
  if (current && chats.some(chat => String(chat.id) === String(current.id))) await selectChat(current.id)
  else welcome()
}
window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== $('admin-frame').contentWindow ||
      !token || !event.data) return
  if (event.data.type === 'mes:workspace-model-saved') {
    if (String(event.data.workspaceId) !== activeSpace) return
    // Returning to chat reloads the effective default from the server.
    $('model').value = ''
    rememberModel()
    if ($('management').hidden) void guarded(refreshChoices)
    return
  }
  if (event.data.type !== 'mes:ask' || busy) return
  const id = String(event.data.id)
  if (!sources.some(source => String(source.id) === id)) return
  showPage('chat')
  welcome()
  $('datasource').value = id
  $('question').focus()
})
document.addEventListener('mesbot:chat-open', () => {
  if (token) void guarded(refreshChoices)
})
function availableSpaces() {
  return activeRole === 'reviewer'
    ? [{ id: 1, name: '默认工作空间' }]
    : request('/user/ws')
}
function showSpaceName(spaces) {
  $('space-name').textContent = spaces.find(space => String(space.id) === activeSpace)?.name || '工作空间'
}
async function loadSpaceName() {
  const session = token
  try {
    const spaces = await availableSpaces()
    if (token === session) showSpaceName(spaces)
  } catch {
    // Keep the switcher accessible so opening it can retry the request.
  }
}
const spaceLoading = $('space-loading')
spaceLoading.oncancel = event => event.preventDefault()
let switchError = ''
async function switchSpace(space) {
  if (busy || !feedback.close(false, true)) return
  const page = $('space-toggle').dataset.page || 'chat'
  const spinner = spaceLoading.querySelector('.space-spinner')
  const recovery = $('space-recovery')
  lock(true)
  $('spaces').hidePopover()
  spaceLoading.showModal()
  const visible = new Promise(resolve => setTimeout(resolve, 300))
  try {
    await request('/user/ws/' + encodeURIComponent(space.id), { method: 'PUT' })
  } catch (error) {
    spaceLoading.close()
    lock(false)
    if (token) {
      switchError = error.message
      $('spaces').showPopover()
    }
    return
  }

  // Once the server has switched, never unlock the old workspace on a failed read.
  sessionStorage.removeItem('mesbot.models')
  current = null
  closeHistoryMenu()
  async function load() {
    recovery.hidden = true
    spinner.hidden = false
    try {
      await refresh(space)
      if (!token) return
      await Promise.all([visible, showPage(page, { reloadFrame: true })])
      spaceLoading.close()
      lock(false)
      $('space-toggle').focus({ preventScroll: true })
    } catch {
      if (!token) return lock(false)
      spinner.hidden = true
      recovery.hidden = false
      $('space-retry').onclick = load
      $('space-retry').focus()
    }
  }
  await load()
}
const spaceSearch = $('space-search')
function filterSpaces() {
  const query = spaceSearch.value.trim().toLowerCase()
  const buttons = $('space-list').children
  if (!buttons.length) return
  let matches = 0
  for (const button of buttons) {
    button.hidden = !button.textContent.toLowerCase().includes(query)
    if (!button.hidden) matches++
  }
  $('space-status').textContent = matches ? '' : '未找到匹配的工作空间'
}
spaceSearch.oninput = filterSpaces
$('spaces').addEventListener('toggle', async event => {
  const open = event.newState === 'open'
  $('space-toggle').setAttribute('aria-expanded', String(open))
  const load = ++spaceLoad
  const list = $('space-list')
  const message = $('space-status')
  list.replaceChildren()
  if (!open) return
  spaceSearch.value = ''
  message.textContent = '加载中…'
  try {
    const spaces = await availableSpaces()
    if (load !== spaceLoad) return
    showSpaceName(spaces)
    message.textContent = spaces.length ? '' : '暂无可用工作空间'
    for (const space of spaces) {
      const button = element('button', space.name)
      button.prepend($('space-toggle').querySelector('svg').cloneNode(true))
      const id = String(space.id)
      if (id === activeSpace) button.setAttribute('aria-current', 'true')
      button.onclick = async () => {
        if (id === activeSpace || activeRole === 'reviewer') return $('spaces').hidePopover()
        await switchSpace(space)
      }
      list.append(button)
    }
    filterSpaces()
    if (switchError) {
      message.textContent = switchError
      switchError = ''
    }
  } catch (error) {
    if (load === spaceLoad) message.textContent = error.message
  }
})
async function syncRole() {
  if (!activeRole || !token || checkingRole || document.hidden || spaceLoading.open) return
  const session = token
  checkingRole = true
  try {
    const user = await request('/user/info')
    if (token !== session || !user.mes_role || spaceLoading.open) return
    const nextSpaceAdmin = Number(user.weight) > 0
    if (user.mes_role === activeRole && spaceAdmin === nextSpaceAdmin) return
    spaceAdmin = nextSpaceAdmin
    $('spaces').hidePopover()
    activeRole = user.mes_role
    if (!$('management').hidden) resetView()
    profile(user)
  } catch {
    // The API enforces the current role even while the UI is reconnecting.
  } finally {
    checkingRole = false
  }
}
window.addEventListener('focus', syncRole)
document.addEventListener('visibilitychange', syncRole)
setInterval(syncRole, 5000)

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
function resetThread(...children) {
  for (const panel of $('thread').querySelectorAll('.result-panel')) panel.dispose()
  $('thread').replaceChildren(...children)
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
  const name = operations[step.operate] || step.operate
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
function executionStepContent(step) {
  const content = element('div')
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
const tokenFormat = new Intl.NumberFormat('en-US')
function executionMonitor(question, saved) {
  const bar = element('div', null, 'usage-bar')
  const tokens = element('span')
  const time = element('span')
  const inspect = tool('执行详情', 'log', open)
  inspect.append('执行详情')
  bar.append(tokens, time, inspect)
  const started = performance.now()
  const events = new Map()
  let running = !saved, recordId = saved?.id, total = saved?.total_tokens ?? 0
  let duration = saved?.duration, drawer, timer
  const seconds = value => value == null ? '—' : Number(value).toFixed(2) + ' s'
  const elapsed = since => (performance.now() - since) / 1000

  function tick() {
    if (running) duration = elapsed(started)
    tokens.textContent = '消耗 Tokens ' + tokenFormat.format(total)
    time.textContent = '耗时 ' + (duration == null ? '—' : Math.floor(duration) + ' s')
    if (!drawer) return
    drawer.tokens.textContent = tokenFormat.format(total)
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
      drawer.body.append(group)
      row = {group, name, usage, time, icon, content}
      drawer.rows.set(key, row)
    }
    row.name.textContent = stepName(step)
    row.usage.textContent = step.total_tokens > 0 ? tokenFormat.format(step.total_tokens) + ' tokens' : ''
    row.time.textContent = seconds(step.phase === 'start' ? elapsed(step.started) : step.duration)
    const [symbol, state] = {done:['✓','完成'], error:['×','失败'], start:['','执行中']}[step.phase] || ['–','未完成']
    row.icon.textContent = symbol
    row.icon.setAttribute('role','img')
    row.icon.setAttribute('aria-label',state)
    row.icon.title = state
    row.icon.dataset.phase = step.phase
    const refresh = () => {
      if (row.group.open) row.content.replaceChildren(executionStepContent(step.trace
        ? {...step, reasoning_content:step.trace.thought.textContent, message:step.trace.output.textContent}
        : step))
    }
    row.refresh = refresh
    row.group.ontoggle = refresh
    refresh()
  }

  async function loadDetails(view) {
    if (!recordId || !view) return
    try {
      const log = await request('/chat/record/' + encodeURIComponent(recordId) + '/log')
      if (drawer !== view) return
      total = log.total_tokens ?? total
      duration = log.duration ?? duration
      tick()
      view.note.textContent = log.steps?.length || events.size ? '' : '暂无步骤日志。'
      if (!log.steps?.length) return
      const expanded = [...view.rows.values()].map(row => row.group.open)
      for (const row of view.rows.values()) row.group.remove()
      view.rows.clear()
      for (const [index, step] of log.steps.entries()) {
        paint(index, {...step, phase:step.error ? 'error' : step.finish_time ? 'done' : 'unfinished'})
        view.rows.get(index).group.open = Boolean(expanded[index])
      }
    } catch (err) {
      if (drawer === view) view.note.textContent = err.message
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
    drawer = {body, note, rows:new Map(), tokens:element('strong'), time:element('strong')}
    for (const [label, value] of [['消耗 Tokens',drawer.tokens],['耗时',drawer.time]]) {
      const stat = element('div')
      stat.append(element('small',label,'meta'),value)
      stats.append(stat)
    }
    traceField(body,'本轮问题',question)
    body.append(stats, element('strong','执行详情'), note)
    dialog.append(header,body)
    document.body.append(dialog)
    dialog.onclose = () => { drawer = null; dialog.remove() }
    dialog.showModal()
    events.forEach((event,key) => paint(key,event))
    tick()
    if (!running) {
      if (!events.size && recordId) note.textContent = '正在读取日志…'
      loadDetails(drawer)
    }
  }

  tick()
  if (running) timer = setInterval(tick, 200)
  return {
    bar,
    identify(id) { recordId = id },
    update(event, trace) {
      if (!running) return
      const previous = events.get(event.id)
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
      if (!previous || event.phase !== 'delta') { paint(event.id,step); tick() }
    },
    flush() {
      if (!drawer) return
      for (const [id,step] of events) {
        if (step.phase === 'start') drawer.rows.get(id)?.refresh()
      }
    },
    async stop(final) {
      clearInterval(timer)
      tick()
      running = false
      for (const [id,step] of events) {
        if (step.phase === 'start') {
          step.phase = 'unfinished'
          step.duration = elapsed(step.started)
          paint(id,step)
        }
      }
      if (!recordId || !final) return
      if (drawer) return loadDetails(drawer)
      try {
        const usage = await request('/chat/record/' + encodeURIComponent(recordId) + '/usage')
        total = usage.total_tokens ?? total
        duration = usage.duration ?? duration
        tick()
      } catch { /* The streamed totals remain available. */ }
    },
  }
}
function turn(question, model, saved) {
  const monitor = executionMonitor(question, saved)
  const box = element('article', null, 'turn')
  $('thread').append(element('p', question, 'user-bubble'))
  if (model) box.append(element('small', model, 'meta'))
  const list = element('ol')
  const steps = detail('执行过程', list)
  steps.className = 'execution-steps'
  steps.open = !saved
  box.append(steps)
  $('thread').append(box)
  const labels = new Set()
  const trace = new Map()
  const pending = new Map()
  let frame
  function flushTrace() {
    cancelAnimationFrame(frame)
    frame = null
    const follow = []
    for (const pane of pending.keys()) {
      if (pane.scrollHeight - pane.clientHeight - pane.scrollTop < 8) follow.push(pane)
    }
    for (const [pane, text] of pending) {
      pane.hidden = false
      if (pane.lastChild) pane.lastChild.appendData(text)
      else pane.textContent = text
    }
    pending.clear()
    monitor.flush()
    for (const pane of follow) pane.scrollTop = pane.scrollHeight
  }
  box.append(monitor.bar)
  return {
    box,
    steps,
    monitor,
    identify: monitor.identify,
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
      monitor.update(event, row)
      if (event.phase === 'delta') {
        for (const [node, text] of [[row.thought, event.reasoning], [row.output, event.output]]) {
          if (text) {
            pending.set(node, (pending.get(node) || '') + text)
            if (frame == null) frame = requestAnimationFrame(flushTrace)
          }
        }
        return
      }
      if (pending.size) flushTrace()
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
  const chatId = current.id
  card.box.querySelector('.candidate-sql')?.remove()
  const excel = recordId && (() => request(
    '/chat/record/' + encodeURIComponent(recordId) + '/excel/export/' + encodeURIComponent(chatId),
    { download: true },
  ))
  card.monitor.bar.before(resultView({element, data, chart, sql:card.sql, excel, status}))
}
function savedRecord(record) {
  const name = models.find(
    (m) => String(m.id) === String(record.ai_modal_id),
  )?.name
  const card = turn(
    record.question || '问数结果',
    name || (record.ai_modal_id ? '模型 ID · ' + record.ai_modal_id : ''),
    record,
  )
  card.identify(record.id)
  if (record.sql) {
    card.add('SQL 已生成')
    card.sql = record.sql
    const query = detail('查看 SQL', element('pre', record.sql))
    query.className = 'candidate-sql'
    card.monitor.bar.before(query)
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
  if (record.analysis) card.monitor.bar.before(element('p', record.analysis))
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
  if (record.id && (record.error || record.finish)) feedback.attach(card.box, current.id, record.id, record.finish_time || record.create_time)
}
async function selectChat(id) {
  if (!feedback.close()) return
  const chat = await request('/chat/' + encodeURIComponent(id) + '/with_data')
  current = chat
  $('title').textContent = chat.brief || '生产问数'
  $('datasource').value = String(chat.datasource ?? '')
  $('model').value = modelMemory()[id] || ''
  if ($('model').selectedIndex < 0) $('model').value = ''
  resetThread()
  for (const r of chat.records || []) if (!r.first_chat) savedRecord(r)
  chatScroll.scrollTop = 0
  feedback.restore(chat.id)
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
  if (!choice && !hasDefaultModel) {
    status('请选择模型。')
    return
  }
  if (!current) {
    current = await request(
      '/chat/start',
      post({ datasource: $('datasource').value, question }),
    )
    history.unshift(current)
    resetThread()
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
        case 'id': {
          recordId = event.id
          card.identify(recordId)
          const listed = history.find(chat => String(chat.id) === String(current.id))
          if (listed) listed.latest_record_time = new Date().toISOString()
          renderHistory()
          break
        }
        case 'brief': {
          current.brief = event.brief
          const listed = history.find(chat => String(chat.id) === String(current.id))
          if (listed) listed.brief = event.brief
          $('title').textContent = event.brief
          renderHistory()
          break
        }
        case 'sql':
          card.box.querySelector('.candidate-sql')?.remove()
          const query = detail('查看 SQL', element('pre', event.content))
          query.className = 'candidate-sql'
          card.sql = event.content
          card.monitor.bar.before(query)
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
    }
  } catch (err) {
    card.interrupt()
    const stopped = err.name === 'AbortError'
    const message = stopped ? '已停止接收，可重新打开会话查看后端结果。' : err.message
    card.add(message)
    card.monitor.bar.before(element('p', message, stopped ? 'meta' : 'error'))
  } finally {
    card.steps.open = false
    void card.monitor.stop(failed || ended)
    if (current && recordId && (failed || ended)) feedback.attach(card.box, current.id, recordId, new Date())
    if (followStream) chatScroll.scrollTop = chatScroll.scrollHeight
    controller = null
  }
}
$('new').onclick = $('new-compact').onclick = () => guarded(() => {
  if (!feedback.close()) return
  welcome()
  closeMobileSidebar()
  $('question').focus()
})
$('reload').onclick = () => guarded(refresh)
$('logout').onclick = () => { if (feedback.close()) logout() }
$('stop').onclick = () => controller?.abort()
$('composer').onsubmit = (e) => {
  e.preventDefault()
  void guarded(send)
}
const questionInput = $('question')
let newlinePending = false
const modifier = key => key === 'Shift' || key === 'Control'
questionInput.onkeydown = e => {
  newlinePending = false
  if (e.isComposing || e.keyCode === 229) return
  if (modifier(e.key) && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
    // Commit on release so Ctrl+Shift+V and other chords still work.
    newlinePending = true
  } else if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.metaKey) {
    e.preventDefault()
    if (!e.repeat && !$('send').disabled) $('composer').requestSubmit()
  }
}
questionInput.onkeyup = e => {
  if (!newlinePending || !modifier(e.key)) return
  newlinePending = false
  if (e.isComposing) return
  questionInput.setRangeText('\n', questionInput.selectionStart, questionInput.selectionEnd, 'end')
  questionInput.dispatchEvent(new Event('input', {bubbles:true}))
}
questionInput.addEventListener('blur', () => { newlinePending = false })
window.addEventListener('storage', (event) => {
  if (event.storageArea !== sessionStorage || event.key !== storageKey) return
  if (!event.newValue) return logout()
  if (event.newValue !== token) window.location.reload()
})
if (token) void openWorkspace()
