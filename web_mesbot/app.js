import { createExecutionUI } from './execution.js'
import { answerView, reportViews, resultView, tool } from './results.js'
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
  finishKnowledgeVisit(false)
  activeSpace = undefined
  $('space-name').textContent = '工作空间'
  $('spaces').hidePopover()
  resetView()
  current = null
  endSelection()
  history = []
  historyPage = null
  projects = []
  draftProjectId = null
  finishDrag()
  document.querySelector('.project-dialog')?.close()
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
  updateSelection()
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
const pageSize = 80
let historyPage = null

function chatList({offset = 0, ids, title, page} = {}) {
  const params = new URLSearchParams({offset, limit:pageSize})
  if (ids) for (const id of ids) params.append('ids',id)
  if (title) params.set('title',title)
  if (page?.sidebar) {
    params.set('sidebar','true')
    for (const id of page.pins) params.append('pins',id)
  }
  return request('/chat/list?' + params)
}

function missingChats(project, next = false) {
  const loaded = new Set(history.map(chat => String(chat.id)))
  const ids = next ? project.chats : project.chats.slice(0,pageSize)
  return ids.filter(id => !loaded.has(id)).slice(0,pageSize)
}

async function reloadHistoryFeed() {
  // Ungrouping can insert chats anywhere in the time order, including before page one.
  const page = historyPage = {...historyPage, pending:new Set(['history'])}
  try {
    const chats = await chatList({page})
    if (page !== historyPage) return
    const grouped = new Set(projects.flatMap(p => p.chats))
    const listed = new Set(chats.map(c => String(c.id)))
    history = chats.concat(history.filter(c => grouped.has(String(c.id)) && !listed.has(String(c.id))))
    page.more = chats.length === pageSize
    renderHistory()
  } catch (err) {
    if (page === historyPage) status(err.message)
  } finally {
    page.pending.clear()
  }
}

async function loadHistoryPage(project = null, next = false) {
  const page = historyPage
  if (!page || (!project && (!page.more || busy))) return
  const key = project?.id ?? 'history'
  if (page.pending.has(key)) return
  const ids = project ? missingChats(project,next) : null
  if (ids && !ids.length) return
  page.pending.add(key)
  try {
    // Only count rows belonging to the main feed, including its original pins.
    const grouped = new Set(projects.flatMap(p => p.chats))
    const offset = history.filter(c => !page.sidebar || !grouped.has(String(c.id)) || page.pins.has(String(c.id))).length
    const batch = await chatList(ids ? {ids} : {offset,page})
    if (ids) {
      const animations = $('history').querySelector('.project-folders')?.getAnimations({subtree:true}) || []
      await Promise.allSettled(animations.filter(a => a.id === 'folder-slide').map(a => a.finished))
    }
    if (page !== historyPage) return
    const known = new Set(history.map(c => String(c.id)))
    const added = batch.filter(c => !known.has(String(c.id)))
    if (!ids) page.more = batch.length === pageSize && added.length > 0
    history.push(...added)
    renderHistory()
  } catch (err) {
    if (page === historyPage) status(err.message)
  } finally {
    page.pending.delete(key)
  }
}

function atBottom(node) {
  return node.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 2
}
$('history').addEventListener('scroll', event => {
  if (!atBottom(event.target) || historyPage?.pending.size) return
  const project = projectsOpen && projects.find(p =>
    !folded.has(p.id) && expandedProjects.has(p.id) && missingChats(p,true).length)
  if (project || recentOpen) void loadHistoryPage(project || null,true)
})
function loadPins(user) {
  const key = 'mesbot.ui.pins.' + JSON.stringify([user.id ?? user.account, user.oid ?? null])
  if (key === pinStorageKey) return
  pinStorageKey = key
  projectsOpen = false
  folded.clear()
  expandedProjects.clear()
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
  const move = element('button','移动到项目')
  move.onclick = () => projectDialog('move', null, [id])
  menu.append(pin, move, rename, remove)
  showHistoryMenu(trigger,menu)
}
function showHistoryMenu(trigger,menu) {
  document.body.append(menu)
  const rect = trigger.getBoundingClientRect()
  menu.style.left = Math.max(4, Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 4)) + 'px'
  menu.style.top = (rect.bottom + menu.offsetHeight > innerHeight ? rect.top - menu.offsetHeight : rect.bottom) + 'px'
  historyMenu = {menu, trigger}
  trigger.setAttribute('aria-expanded', 'true')
  menu.firstChild.focus()
}
let projects = []
let draftProjectId = null
let projectsOpen = false
let recentOpen = true
const folded = new Set()
const expandedProjects = new Set()
function projectDialog(action, project, chats = []) {
  closeHistoryMenu()
  if (busy) return
  const dialog = element('dialog', null, 'project-dialog')
  const form = element('form')
  const title = element('h3', {create:'新建项目', rename:'重命名项目', remove:'删除项目', move:'移动到项目'}[action])
  dialog.setAttribute('aria-label',title.textContent)
  const error = element('p', '', 'error')
  error.setAttribute('role','alert')
  const name = element('input')
  name.placeholder = '项目名称'
  name.setAttribute('aria-label','项目名称')
  name.maxLength = 64
  name.value = project?.name || ''
  const target = element('select')
  target.setAttribute('aria-label','目标项目')
  form.append(title)
  if (action === 'move') {
    target.add(new Option('移出项目，按日期显示',''))
    for (const item of projects) target.add(new Option(item.name, item.id))
    target.add(new Option('＋ 新建项目','new'))
    target.value = projects.find(item => item.chats.includes(chats[0]))?.id || (projects.length ? '' : 'new')
    target.onchange = () => { name.hidden = target.value !== 'new' }
    target.onchange()
    form.append(element('p','已选 ' + chats.length + ' 个会话','meta'),target)
  }
  const erase = element('input')
  erase.type = 'checkbox'
  if (action === 'remove') {
    form.append(element('p','删除“' + project.name + '”？'))
    if (project.chats.length) {
      const choice = element('label',null,'project-erase')
      choice.append(erase, '同时删除项目内全部 ' + project.chats.length + ' 个会话')
      const note = element('p','会话将移出项目，保留在会话历史中。','meta')
      erase.onchange = () => {
        note.textContent = erase.checked ? '全部会话及其对话记录将永久删除，无法撤销。' : '会话将移出项目，保留在会话历史中。'
        note.className = erase.checked ? 'error' : 'meta'
        save.textContent = erase.checked ? '删除项目和会话' : '删除项目'
        save.classList.toggle('destructive', erase.checked)
      }
      form.append(choice,note)
    }
  } else form.append(name)
  const footer = element('footer')
  const cancel = element('button','取消')
  cancel.type = 'button'
  cancel.onclick = () => dialog.close()
  const save = element('button',action === 'remove' ? '删除项目' : '确定')
  save.type = 'submit'
  footer.append(cancel,save)
  form.append(error,footer)
  dialog.append(form)
  dialog.onclose = () => dialog.remove()
  dialog.oncancel = event => { if (save.disabled) event.preventDefault() }
  form.onsubmit = async event => {
    event.preventDefault()
    if (save.disabled || busy) return
    const move = action === 'move'
    const op = move && target.value === 'new' ? 'create' : action
    const value = name.value.trim()
    if (op === 'create' || op === 'rename') {
      if (!value || projects.some(item => item.name === value && item.id !== project?.id)) {
        error.textContent = value ? '已有同名项目' : '请输入项目名称'
        return name.focus()
      }
    }
    const body = {action:op}
    if (move) body.chats = chats
    if (op === 'remove' && erase.checked) {
      if (project.chats.includes(String(current?.id)) && !feedback.close()) return
      body.action = 'remove_with_chats'
      body.chats = project.chats
    }
    if (op !== 'create') body.id = move ? target.value || null : project.id
    if (op === 'create' || op === 'rename') body.name = value
    erase.disabled = save.disabled = cancel.disabled = true
    const scope = pinStorageKey
    try {
      const updated = await request('/chat/projects', post(body))
      if (scope !== pinStorageKey || !dialog.open) return
      projects = updated
      if (op === 'remove') {
        folded.delete(project.id)
        expandedProjects.delete(project.id)
        if (body.action === 'remove_with_chats') {
          const removed = new Set(body.chats)
          history = history.filter(chat => !removed.has(String(chat.id)))
          const memory = modelMemory()
          for (const id of removed) {
            pinnedChats.delete(id)
            historyPage.pins.delete(id)
            delete memory[id]
          }
          savePins()
          if (removed.has(String(current?.id))) welcome()
          try { sessionStorage.setItem('mesbot.models', JSON.stringify(memory)) }
          catch { status('浏览器无法更新会话模型设置。') }
        }
      }
      if (draftProjectId === project?.id) {
        if (op === 'remove') draftProjectId = null
        updateDraftTitle()
      }
      const dest = op === 'create' ? projects.find(item => item.name === value)?.id : body.id
      if (dest && op !== 'remove') {
        projectsOpen = true
        folded.delete(dest)
        if (move) expandedProjects.add(dest)
      }
      if (move) endSelection()
      dialog.close()
      renderHistory()
      if (op === 'remove' || (move && !dest)) await reloadHistoryFeed()
      else if (dest) void loadHistoryPage(projects.find(p => p.id === dest))
    } catch {
      error.textContent = op === 'remove' ? '项目删除失败，请刷新后核对项目内的会话再重试。' : '项目未保存，请检查名称或刷新会话后重试。'
    } finally {
      erase.disabled = save.disabled = cancel.disabled = false
    }
  }
  document.body.append(dialog)
  dialog.showModal()
}
$('select-project').onclick = () => {
  if (selection?.size) projectDialog('move', null, [...selection])
}

// Measure the current height before cancelling so a quick second click reverses smoothly.
function slideFolder(list, open) {
  const from = list.getBoundingClientRect().height
  list.getAnimations().forEach(animation => animation.cancel())
  list.hidden = false
  list.inert = !open
  const to = open ? list.scrollHeight : 0
  if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    list.hidden = !open
    return
  }
  const slide = list.animate([
    {height:from + 'px', overflow:'hidden'},
    {height:to + 'px', overflow:'hidden'},
  ], {id:'folder-slide', duration:200, easing:'cubic-bezier(.2,0,.2,1)'})
  slide.onfinish = () => { list.hidden = !open }
}

// Only trust drag sources created in this sidebar, never external text or files.
let sidebarDrag
function clearDropMark() {
  const mark = $('history').querySelector('[data-drop]')
  if (mark) delete mark.dataset.drop
}
function finishDrag() {
  clearDropMark()
  delete $('history').dataset.drag
  sidebarDrag = null
}
function enableDrag(node, kind, id) {
  node.draggable = true
  node.ondragstart = event => {
    if (busy || selection || event.target.closest('input, .history-more, .project-create')) {
      event.preventDefault()
      return
    }
    closeHistoryMenu()
    sidebarDrag = {kind, id}
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain',kind)
    $('history').dataset.drag = kind
  }
  node.ondragend = finishDrag
}

function dropTarget(event) {
  if (!sidebarDrag || busy || selection) return
  const {kind,id} = sidebarDrag
  const folder = event.target.closest('.project')
  const row = event.target.closest('.history-row')
  const projectId = folder?.dataset.project
  if (kind === 'project') {
    if (!folder || projectId === id) return
    const line = folder.querySelector('.project-line')
    const rect = line.getBoundingClientRect()
    const after = event.clientY >= rect.top + rect.height / 2
    return {node:line, mark:after ? 'after' : 'before', change:{action:'sort', id, anchor:projectId, after}}
  }
  const change = {action:'move', id:projectId || null, chats:[id]}
  if (folder) {
    if (!row) return {node:folder.querySelector('.project-line'), mark:'inside', change}
    if (row.dataset.chat === id) return
    const rect = row.getBoundingClientRect()
    const after = event.clientY >= rect.top + rect.height / 2
    return {node:row, mark:after ? 'after' : 'before', change:{...change, anchor:row.dataset.chat, after}}
  }
  const history = event.target.closest('.date-group, .history-return')
  if (history && (pinnedChats.has(id) || projects.some(p => p.chats.includes(id)))) {
    return {node:history, mark:'inside', change}
  }
}

$('history').ondragover = event => {
  const target = dropTarget(event)
  clearDropMark()
  if (!target) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  target.node.dataset.drop = target.mark
}
$('history').ondragleave = event => {
  if (!$('history').contains(event.relatedTarget)) clearDropMark()
}
$('history').ondrop = event => {
  const target = dropTarget(event)
  finishDrag()
  if (!target) return
  event.preventDefault()
  void guarded(async () => {
    const {change} = target
    const scope = pinStorageKey
    const updated = await request('/chat/projects',post(change))
    if (scope !== pinStorageKey) return
    projects = updated
    if (change.action === 'move') {
      if (pinnedChats.delete(change.chats[0])) savePins()
      if (change.id) folded.delete(change.id)
    }
    renderHistory()
    if (change.action === 'move' && change.id) await loadHistoryPage(projects.find(p => p.id === change.id))
    if (change.action === 'move' && !change.id) await reloadHistoryFeed()
  })
}

function startConversation(project = null) {
  return guarded(() => {
    if (!feedback.close()) return
    closeHistoryMenu()
    if (selection) endSelection()
    if (project) folded.delete(project.id)
    welcome(project)
    if (project) void loadHistoryPage(project)
    closeMobileSidebar()
    $('question').focus()
  })
}

function projectSection(rows) {
  const section = element('section', null, 'history-group projects')
  const head = element('div',null,'project-head')
  const heading = element('h3')
  const collapse = element('button','项目','project-toggle')
  const body = element('div',null,'project-folders')
  body.hidden = !projectsOpen
  collapse.setAttribute('aria-expanded', projectsOpen)
  collapse.onclick = () => {
    projectsOpen = !projectsOpen
    collapse.setAttribute('aria-expanded', projectsOpen)
    slideFolder(body, projectsOpen)
    if (projectsOpen) {
      const first = projects.find(p => !folded.has(p.id) && missingChats(p).length)
      if (first) void loadHistoryPage(first)
    }
  }
  heading.append(collapse)
  head.append(heading)
  if (!selection) {
    const add = element('button','＋','project-add')
    add.title = '新建项目'
    add.setAttribute('aria-label',add.title)
    add.onclick = () => projectDialog('create')
    head.append(add)
  }
  section.append(head,body)
  for (const project of projects) {
    const id = project.id
    const item = element('div',null,'project')
    const line = element('div',null,'project-line')
    const toggle = element('button',null,'project-name')
    const list = element('div',null,'project-list')
    const folder = element('span',null,'folder-icon')
    folder.setAttribute('aria-hidden','true')
    item.dataset.project = id
    const entries = project.chats.filter(key => rows.has(key))
    if (entries.indexOf(String(current?.id)) >= 5) expandedProjects.add(id)
    toggle.append(folder,element('span',project.name))
    toggle.title = project.name
    toggle.setAttribute('aria-expanded',!folded.has(id))
    list.hidden = folded.has(id)
    toggle.onclick = () => {
      const open = folded.delete(id)
      if (!open) folded.add(id)
      toggle.setAttribute('aria-expanded',open)
      slideFolder(list, open)
      if (open) void loadHistoryPage(project)
    }
    line.append(toggle)
    if (!selection) {
      const edit = element('button','···','history-more')
      edit.setAttribute('aria-label','项目操作：' + project.name)
      edit.onclick = () => {
        const open = historyMenu?.trigger === edit
        closeHistoryMenu()
        if (open) return
        const menu = element('div',null,'history-menu')
        for (const [key,label] of [['rename','重命名项目'],['remove','删除项目']]) {
          const button = element('button',label)
          button.onclick = () => projectDialog(key, project)
          menu.append(button)
        }
        showHistoryMenu(edit,menu)
      }
      const create = element('button',null,'project-create')
      create.append($('new').querySelector('svg').cloneNode(true))
      create.title = '在此项目中新建对话'
      create.setAttribute('aria-label','新建对话：' + project.name)
      create.onclick = () => startConversation(project)
      line.append(edit, create)
      enableDrag(toggle, 'project', id)
    }
    if (!entries.length) list.append(element('small',project.chats.length ? '加载中…' : '暂无会话','meta'))
    list.append(...entries.slice(0,5).map(key => rows.get(key)))
    if (entries.length > 5) {
      // Keep hidden rows mounted so lock(false) can re-enable every conversation.
      const extra = element('div',null,'project-extra')
      extra.append(...entries.slice(5).map(key => rows.get(key)))
      extra.hidden = !expandedProjects.has(id)
      const more = element('button',null,'project-more')
      const updateMore = () => {
        const expanded = expandedProjects.has(id)
        more.textContent = expanded ? '收起' : '展开显示'
        more.setAttribute('aria-expanded',expanded)
      }
      more.onclick = () => {
        if (!expandedProjects.delete(id)) expandedProjects.add(id)
        updateMore()
        slideFolder(extra, expandedProjects.has(id))
      }
      updateMore()
      list.append(extra,more)
    }
    item.append(line,list)
    body.append(item)
  }
  return section
}

let selection = null
function updateSelection() {
  const n = selection?.size || 0
  $('sidebar').classList.toggle('selecting', !!selection)
  $('new').inert = $('search-open').inert = !!selection
  $('select-header').inert = $('select-actions').inert = !selection
  $('select-count').textContent = n ? '已选 ' + n + ' 个会话' : '选择会话'
  $('select-project').disabled = $('select-pin').disabled = $('select-delete').disabled = !n || busy
  $('select-exit').disabled = busy
  $('select-pin-text').textContent = n && [...selection].every(id => pinnedChats.has(id)) ? '取消置顶' : '置顶'
}
function endSelection() {
  selection = null
  updateSelection()
}
$('select-exit').onclick = () => {
  endSelection()
  renderHistory()
  $('select-start')?.focus({preventScroll:true})
}
document.addEventListener('keydown', e => {
  if (selection && !busy && e.key === 'Escape' && !document.querySelector('dialog[open]'))
    $('select-exit').click()
})
$('select-pin').onclick = () => {
  if (!selection?.size || busy) return
  const unpin = [...selection].every(id => pinnedChats.has(id))
  for (const id of selection) {
    if (unpin) pinnedChats.delete(id)
    else pinnedChats.add(id)
  }
  savePins()
  endSelection()
  renderHistory()
}
$('select-delete').onclick = () => {
  if (!selection?.size || busy) return
  const chosen = history.filter(chat => selection.has(String(chat.id)))
  const batch = selection
  const dialog = deleteChatDialog
  $('chat-delete-name').textContent = '选中的 ' + chosen.length + ' 个会话'
  dialog.returnValue = ''
  dialog.onclose = () => {
    if (dialog.returnValue !== 'delete' || selection !== batch || busy) return
    if (batch.has(String(current?.id)) && !feedback.close()) return
    void guarded(async () => {
      const memory = modelMemory()
      let cleared = false
      for (const chat of chosen) {
        if (selection !== batch) return
        try {
          await request('/chat/' + encodeURIComponent(chat.id), post({id:chat.id, brief:chat.brief || ''}, {method:'DELETE'}))
        } catch {
          continue
        }
        const id = String(chat.id)
        batch.delete(id)
        pinnedChats.delete(id)
        delete memory[id]
        history = history.filter(item => String(item.id) !== id)
        if (id === String(current?.id)) cleared = true
      }
      if (selection !== batch) return
      if (!batch.size) endSelection()
      if (cleared) welcome()
      renderHistory()
      savePins()
      sessionStorage.setItem('mesbot.models',JSON.stringify(memory))
      if (batch.size) status(batch.size + ' 个会话删除失败，已保留勾选，可重试。')
    })
  }
  dialog.showModal()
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
function recentSection(groups) {
  const section = element('section', null, 'history-group recent')
  const heading = element('h3')
  const toggle = element('button','最近','recent-toggle')
  const body = element('div', null, 'recent-list')
  body.hidden = !recentOpen
  toggle.setAttribute('aria-expanded', recentOpen)
  toggle.onclick = () => {
    recentOpen = !recentOpen
    toggle.setAttribute('aria-expanded', recentOpen)
    slideFolder(body, recentOpen)
  }
  heading.append(toggle)
  for (const [label, group] of groups) if (label !== '置顶') body.append(group)
  section.append(heading,body)
  return section
}

function renderHistory(focusChatId) {
  const today = calendarDay(new Date())
  closeHistoryMenu()
  const nav = $('history')
  const scrollTop = nav.scrollTop
  const modeChanged = nav.classList.contains('selecting') !== !!selection
  nav.classList.toggle('selecting', !!selection)
  const groups = new Map()
  const rows = new Map()
  const owners = new Map()
  for (const project of projects) {
    for (const id of project.chats) owners.set(id,project.id)
  }
  const sorted = history.map(chat => ({chat, date: activity(chat)}))
  const timestamp = date => Number.isNaN(date.getTime()) ? -Infinity : date.getTime()
  sorted.sort((a, b) => timestamp(b.date) - timestamp(a.date))
  nav.replaceChildren()
  let focusTarget
  for (const {chat, date} of sorted) {
    const id = String(chat.id)
    const project = owners.get(id)
    const label = pinnedChats.has(id) ? '置顶' : project ? null : historyGroup(date, today)
    if (label && !groups.has(label)) {
      const group = element('section', null, 'history-group')
      if (label !== '置顶') group.classList.add('date-group')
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
    if (!label) rows.set(id,row)
    row.dataset.chat = id
    if (!selection) enableDrag(button, 'chat', id)
    if (selection) {
      button.removeAttribute('aria-current')
      button.setAttribute('role','checkbox')
      button.setAttribute('aria-label',chatTitle(chat))
      button.setAttribute('aria-checked',selection.has(id))
      button.onclick = () => {
        if (!selection || busy) return
        if (!selection.delete(id)) selection.add(id)
        button.setAttribute('aria-checked',selection.has(id))
        updateSelection()
      }
      row.append(button)
      groups.get(label)?.append(row)
      continue
    }
    const more = element('button', '···', 'history-more')
    more.title = '会话操作'
    more.setAttribute('aria-label', '会话操作：' + chatTitle(chat))
    more.setAttribute('aria-expanded', 'false')
    more.disabled = busy
    more.onclick = () => openHistoryMenu(more, chat)
    row.append(button, more)
    groups.get(label)?.append(row)
    if (id === focusChatId) focusTarget = more
  }
  if (groups.has('置顶')) nav.append(groups.get('置顶'))
  nav.append(projectSection(rows))
  nav.append(element('div','移回会话历史 · 按时间排序','history-return'))
  nav.append(recentSection(groups))
  if (!selection && history.length) {
    const start = tool('多选','multi',() => {
      if (busy) return
      selection = new Set()
      updateSelection()
      renderHistory()
      $('select-exit').focus({preventScroll:true})
    })
    start.id = 'select-start'
    start.className = 'chat-icon-button'
    start.disabled = busy
    nav.querySelector('.project-head h3').after(start)
  }
  if (!history.length && !projects.some(p => p.chats.length)) nav.querySelector('.recent-list').append(element('p', '暂无会话', 'history-empty'))
  nav.scrollTop = scrollTop
  if (modeChanged && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const frames = [{transform:'translateX(-1.7rem)'}, {transform:'translateX(0)'}]
    if (!selection) frames[0].transform = 'translateX(1.7rem)'
    for (const title of nav.querySelectorAll('.history-title')) {
      title.animate(frames, {duration:220, easing:'cubic-bezier(.2,.7,.3,1)'})
    }
  }
  focusTarget?.focus()
  if ($('chat-search').open) renderChatSearch()
}
function openHistoryChat(id) {
  return guarded(async () => {
    await selectChat(id)
    closeMobileSidebar()
  })
}
let searchPage
function renderChatSearch() {
  const query = $('chat-search-input').value.trim().toLocaleLowerCase()
  clearTimeout(searchPage?.timer)
  searchPage = {query, page:historyPage, offset:0, pending:false}
  drawSearch(history.filter(chat => chatTitle(chat).toLocaleLowerCase().includes(query)).slice(0,pageSize),query)
  if (query && (historyPage?.more || history.length > pageSize || projects.some(p => missingChats(p,true).length))) {
    const search = searchPage
    search.timer = setTimeout(() => fetchMatches(search),180)
  }
}
async function fetchMatches(search) {
  if (search.pending || search.done || !search.query) return
  search.pending = true
  try {
    const batch = await chatList({title:search.query,offset:search.offset})
    if (search !== searchPage || search.page !== historyPage || !$('chat-search').open) return
    drawSearch(batch,search.query,search.offset > 0)
    search.offset += batch.length
    search.done = batch.length < pageSize
  } catch (err) {
    if (search === searchPage) status(err.message)
  } finally {
    search.pending = false
  }
}
$('chat-search-results').onscroll = event => {
  if (searchPage?.offset && atBottom(event.target)) void fetchMatches(searchPage)
}
function drawSearch(matches,query,append = false) {
  const results = $('chat-search-results')
  if (!append) results.replaceChildren()
  results.hidden = !query
  if (!query) return
  for (const chat of matches) {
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
  if (selection) { endSelection(); renderHistory() }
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
function updateDraftTitle() {
  const project = projects.find(p => p.id === draftProjectId)
  $('title').textContent = project ? project.name + ' / 新会话' : '生产问数'
}
function welcome(project = null) {
  current = null
  draftProjectId = project?.id ?? null
  updateDraftTitle()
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
  const [user, folders] = await Promise.all([
    request('/user/info'),
    request('/chat/projects').catch(() => null),
    refreshChoices(),
  ])
  if (switchedSpace && String(user.oid) !== String(switchedSpace.id)) throw Error('空间切换尚未生效')
  endSelection()
  loadPins(user)
  const page = {sidebar:Array.isArray(folders), pending:new Set(),
    pins:new Set([...pinnedChats].filter(id => /^[1-9]\d{0,17}$/.test(id)).slice(0,pageSize))}
  const chats = await chatList({page})
  page.more = chats.length === pageSize
  historyPage = page
  history = chats
  projects = Array.isArray(folders) ? folders : []
  if (!Array.isArray(folders)) status('项目列表未加载，暂时显示全部会话。')
  activeSpace = String(user.oid)
  projectsOpen = false
  folded.clear()
  expandedProjects.clear()
  recentOpen = true
  for (const project of projects) folded.add(project.id)
  activeRole = user.mes_role
  spaceAdmin = Number(user.weight) > 0
  if (switchedSpace) $('space-name').textContent = switchedSpace.name
  else if (user.oid != null) void loadSpaceName()
  profile(user)
  if (current && (chats.some(chat => String(chat.id) === String(current.id)) ||
      projects.some(p => p.chats.includes(String(current.id))))) await selectChat(current.id)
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
  finishKnowledgeVisit(true)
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

  finishKnowledgeVisit(false)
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
let knowledgeReturn
function finishKnowledgeVisit(resume) {
  if (!knowledgeReturn) return
  const visit = knowledgeReturn
  knowledgeReturn = null
  visit.button.remove()
  const valid = resume && visit.chat === current && visit.space === activeSpace
  if (valid) chatScroll.scrollTop = visit.top
  visit.restore(valid)
}

function visitKnowledge(page, datasource, target, question, restore) {
  const button = element('button','← 返回问数详情','return-to-trace')
  button.title = question
  button.onclick = () => showPage('chat')
  $('management').prepend(button)
  knowledgeReturn = {button, chat:current, space:activeSpace, top:chatScroll.scrollTop, restore}
  showPage(page, {locate: new URLSearchParams({source:datasource, locate:target})})
}

function resetThread(...children) {
  finishKnowledgeVisit(false)
  for (const panel of $('thread').querySelectorAll('.result-panel')) panel.dispose()
  $('thread').replaceChildren(...children)
}
const { executionMonitor, stepName, isFieldMapping } = createExecutionUI({ element, detail, tool, request, visitKnowledge })

function turn(question, model, saved) {
  const box = element('article', null, 'turn')
  $('thread').append(element('p', question, 'user-bubble'))
  if (model && !saved) box.append(element('small', model, 'running-model meta'))
  const list = element('ol')
  const steps = detail('执行过程', list)
  const monitor = executionMonitor(question, saved, steps, list, current?.id, saved?.datasource ?? current?.datasource)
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
      if (event.trace_version === 2 || isFieldMapping(event)) {
        monitor.update(event)
        return
      }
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
  const exportTable = mainOnly => request(
    '/chat/record/' + encodeURIComponent(recordId) + '/excel/export/' + encodeURIComponent(chatId) +
      (mainOnly ? '?main_only=true' : ''),
    { download: true },
  )
  const excel = recordId && (() => exportTable(false))
  if (data.report?.notice) card.monitor.detailNotice(data.report.notice)
  const options = {element, data, chart, sql:card.sql, excel, status}
  const {summary, details, expanded} = reportViews({...options, showSql:!!card.sql})
  if (!details?.childElementCount && data.report?.raw_scope) {
    details.append(element('p','这条历史记录未保存原表明细。重新问数可生成明细快照。','meta'))
  }
  if (summary) card.monitor.bar.before(summary)
  card.monitor.bar.before(answerView(options, expanded))
  card.monitor.setTables(() => ({
    // Lookup rules only append fields. Project the saved rows without another database read.
    beforeRules: data.report?.added?.length ? () => {
      const added = new Set(data.report.added.map(column => column.value))
      const rows = data.data.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !added.has(key))))
      return resultView({...options, chartMode:'query', data:{data:rows, report:{total:data.report.total}},
        excel:recordId && (() => exportTable(true))})
    } : null,
    query: resultView({...options, chartMode:'query'}),
    chart: resultView({...options, chartMode:'chart'}),
    details: details?.childElementCount ? details : null,
  }))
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
  if (record.chart) {
    const config = typeof record.chart === 'string' ? parse(record.chart) : record.chart
    if (!(config?.schema_version && config.type === 'table')) card.add('已生成图表配置')
  }
  if (record.analysis) card.monitor.bar.before(element('p', record.analysis))
  if (record.execution_status === 'cancelled') {
    card.monitor.bar.before(element('p', '任务已停止', 'meta'))
  } else if (record.error) {
    showQuestionError(card, record.error)
  } else card.add(record.finish ? '已结束' : '尚无完成记录')
  let loaded = false
  card.steps.ontoggle = async () => {
    if (!card.steps.open || loaded) return
    loaded = true
    try {
      const events = await card.monitor.loadDetails()
      if (!events?.size || [...events.values()].some(step => step.trace_version === 2)) return
      card.steps.querySelector('ol').replaceChildren()
      for (const [id, step] of events) {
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
  draftProjectId = null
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
  if (selection) { endSelection(); renderHistory() }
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
    const start = {datasource: $('datasource').value, question}
    if (draftProjectId) start.project_id = draftProjectId
    current = await request('/chat/start', post(start))
    if (draftProjectId) {
      const project = projects.find(p => p.id === draftProjectId)
      if (project) project.chats.unshift(String(current.id))
      folded.delete(draftProjectId)
      projectsOpen = true
      draftProjectId = null
    }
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
  let cancelled = false, stopping = false, sent = false
  const stop = $('stop')
  const task = controller
  function resetStop() {
    stop.disabled = false
    stop.title = '停止任务'
    stop.setAttribute('aria-label', stop.title)
  }
  resetStop()
  async function cancelTask() {
    if (ended || failed || cancelled || sent) return
    stopping = true
    stop.disabled = true
    stop.title = '正在停止'
    stop.setAttribute('aria-label', stop.title)
    card.monitor.stopping()
    if (!recordId) return
    sent = true
    try {
      await request('/mes/chat/record/' + encodeURIComponent(recordId) + '/stop', {method:'POST'})
    } catch (err) {
      if (controller !== task || ended || failed || cancelled) return
      stopping = sent = false
      resetStop()
      card.monitor.stopping(false)
      status('未能确认停止，请重试。' + err.message)
    }
  }
  stop.onclick = cancelTask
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
      if (event.record_id || event.type === 'id') {
        recordId = event.record_id || event.id
        card.identify(recordId)
        if (stopping && !sent) void cancelTask()
      }
      switch (event.type) {
        case 'cancelled':
          cancelled = true
          break
        case 'execution-step':
          card.update(event)
          break
        case 'id': {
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
    if (cancelled) {
      card.box.querySelector('.candidate-sql')?.remove()
      card.monitor.bar.before(element('p', '任务已停止', 'meta'))
      return
    }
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
    const message = stopping ? '连接中断，请重新打开会话确认停止状态。' : err.message
    card.add(message)
    card.monitor.bar.before(element('p', message, 'error'))
  } finally {
    card.steps.open = false
    card.box.querySelector('.running-model')?.remove()
    stop.onclick = null
    resetStop()
    void card.monitor.stop(cancelled || failed || ended, cancelled ? 'cancelled'
      : failed ? 'failed' : ended ? 'success' : 'disconnected')
    if (current && recordId && (failed || ended)) feedback.attach(card.box, current.id, recordId, new Date())
    if (followStream) chatScroll.scrollTop = chatScroll.scrollHeight
    controller = null
  }
}
$('new').onclick = $('new-compact').onclick = () => startConversation()
$('reload').onclick = () => guarded(refresh)
$('logout').onclick = () => { if (feedback.close()) logout() }
$('composer').onsubmit = (e) => {
  e.preventDefault()
  void guarded(send)
}
const questionInput = $('question')
questionInput.onkeydown = e => {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.metaKey) {
    e.preventDefault()
    if (!e.repeat && !$('send').disabled) $('composer').requestSubmit()
  }
}
window.addEventListener('storage', (event) => {
  if (event.storageArea !== sessionStorage || event.key !== storageKey) return
  if (!event.newValue) return logout()
  if (event.newValue !== token) window.location.reload()
})
if (token) void openWorkspace()
