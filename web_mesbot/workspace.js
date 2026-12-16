const $ = (id) => document.getElementById(id)
const root = document.documentElement
const prefs = (key) => 'mesbot.ui.' + key
const systemDark = matchMedia('(prefers-color-scheme: dark)')
const providers = {
  1: 'icon_alybl_colorful',
  2: 'icon_bdyzn_colorful',
  3: 'icon_deepseek_colorful',
  4: 'icon_txhy_colorful',
  5: 'icon_xfhx_colorful',
  6: 'icon_gemini_colorful',
  7: 'icon_openai_colorful',
  8: 'icon_kimi_colorful',
  9: 'icon_txy_colorful',
  10: 'icon_hsyq_colorful',
  12: 'icon_Azure_OpenAI_colorful',
  13: 'icon_minimax_colorful',
  15: 'icon_common_openai',
}
const databases = {
  mysql: 'icon_mysql',
  oracle: 'icon_oracle',
  excel: 'icon_excel',
  pg: 'icon_PostgreSQL',
  sqlserver: 'icon_SQL_Server',
  ck: 'icon_ck',
  dm: 'icon_dm',
  doris: 'icon_doris',
  redshift: 'icon_redshift',
  es: 'icon_es',
  kingbase: 'icon_kingbase',
  starrocks: 'icon_starrocks',
  hive: 'icon_hive',
  impala: 'impala-ds',
  sqlite: 'icon_sqlite',
}
function asset(kind, item) {
  const file =
    kind === 'model'
      ? providers[item?.supplier]
      : databases[String(item?.type).toLowerCase()]
  return file
    ? '/icons/' + kind + '/' + file + '.png'
    : '/icons/menu/' +
        (kind === 'model'
          ? 'icon_dataset_outlined.svg'
          : 'icon_database_outlined.svg')
}
export function fillPicker(id, items, defaultText, defaultItem) {
  const select = $(id)
  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.append(document.createElement('selectedcontent'))
  select.replaceChildren(trigger)
  for (const [value, label, item] of [
    ['', defaultText, defaultItem],
    ...items.map((o) => [String(o.id), o.name, o]),
  ]) {
    const option = document.createElement('option')
    option.value = value
    if (item) {
      const image = new Image()
      image.src = asset(id, item)
      image.alt = ''
      option.append(image)
    }
    option.append(document.createTextNode(label))
    select.add(option)
  }
}
function managementAccess(user = {}) {
  const admin = user.isAdmin === true || String(user.id) === '1'
  const review = user.mes_role === 'reviewer' || user.mes_reviewer === true
  for (const page of ['ds', 'knowledge', 'model', 'parameters', 'users']) {
    $(page + '-tab').hidden = !admin && !review
  }
}
export function profile(user) {
  managementAccess(user)
  const name = user.name || user.account || '当前账号'
  const label =
    user.account && user.account !== name
      ? name + '（' + user.account + '）'
      : name
  $('initial').textContent = Array.from(name)[0]
  $('profile').dataset.tip = label
  $('profile').setAttribute('aria-label', label)
}
function frameAppearance() {
  const doc = $('admin-frame').contentDocument
  if (!doc?.head) return
  let style = doc.getElementById('mes-frame-style')
  if (!style) {
    style = doc.createElement('style')
    style.id = 'mes-frame-style'
    doc.head.append(style)
  }
  style.textContent =
    '.system-layout > .left-side {display:none!important} ' +
    '.system-layout > .right-main {width:100%!important;flex:1;min-width:0;padding-left:8px} ' +
    'html {zoom:' +
    Number($('font').value) / 16 +
    '}' +
    (root.dataset.mode === 'dark'
      ? 'html {filter:invert(.92) hue-rotate(180deg);background:white} img,video,canvas {filter:invert(1) hue-rotate(180deg)}'
      : '')
}
function appearance() {
  const mode = $('theme').value
  root.dataset.mode =
    mode === 'auto' ? (systemDark.matches ? 'dark' : 'light') : mode
  root.style.fontSize = $('font').value + 'px'
  frameAppearance()
}
export function setChatSidebar(open, {remember = true, focus = true} = {}) {
  $('workspace').classList.toggle('collapsed', !open)
  $('sidebar').inert = !open
  $('expand').setAttribute('aria-expanded', String(open))
  $('collapse').setAttribute('aria-expanded', String(open))
  if (remember) localStorage.setItem(prefs('side'), String(open))
  if (focus) $(open ? 'collapse' : 'expand').focus()
}
export function showPage(page) {
  const tab = ['reports','terms','examples'].includes(page) ? 'knowledge' : page
  if ($(tab + '-tab').hidden) page = 'chat'
  const chat = page === 'chat'
  const wasManaging = $('workspace').classList.contains('managing')
  const knowledge = ['reports','terms','examples'].includes(page)
  $('knowledge-nav').hidden = !knowledge
  $('workspace').classList.toggle('knowledge-open', knowledge)
  $('knowledge-tab').setAttribute('aria-expanded', String(knowledge))
  $('knowledge-tab').setAttribute('aria-pressed', String(knowledge))
  for (const el of $('knowledge-nav').querySelectorAll('button')) el.setAttribute('aria-pressed', String(el.dataset.page === page))
  $('workspace').classList.toggle('managing', !chat)
  $('management').hidden = chat
  document.querySelector('.desk').hidden = !chat
  for (const [id, key] of [
    ['chat-tab', 'chat'],
    ['ds-tab', 'ds'],
    ['model-tab', 'model'],
    ['parameters-tab', 'parameters'],
    ['users-tab', 'users'],
  ])
    $(id).setAttribute('aria-pressed', String(key === page))
  if (!chat) {
    const routes = {users:['system/user','用户管理'],ds:['ds/index','数据源管理'],model:['system/model','AI 模型配置'],reports:['set/reports','报表示例'],terms:['set/professional','术语配置'],examples:['set/training','SQL 示例库'],parameters:['system/setting/parameter','参数配置']}
    const [path,title] = routes[page]
    $('admin-frame').title = title
    const entry = page === 'reports' ? '/console/?view=report-examples' : '/console/'
    $('admin-frame').src = entry + '#/' + path
  } else if (wasManaging) {
    document.dispatchEvent(new Event('mesbot:chat-open'))
  }
}
export function resetView() {
  managementAccess()
  $('admin-frame').removeAttribute('src')
  $('settings').hidePopover()
  showPage('chat')
}
export function initLayout() {
  for (const [id, fallback] of [
    ['theme', 'light'],
    ['font', '16'],
  ]) {
    const field = $(id)
    field.value = localStorage.getItem(prefs(id)) || fallback
    if (!field.value) field.value = fallback
    field.onchange = () => {
      localStorage.setItem(prefs(id), field.value)
      appearance()
    }
  }
  appearance()
  systemDark.addEventListener('change', appearance)
  $('admin-frame').onload = frameAppearance
  setChatSidebar(
    localStorage.getItem(prefs('side')) === null
      ? !matchMedia('(max-width: 720px)').matches
      : localStorage.getItem(prefs('side')) === 'true',
    {remember: false, focus: false},
  )
  $('expand').onclick = () => setChatSidebar(true)
  $('collapse').onclick = () => setChatSidebar(false)
  $('knowledge-tab').onclick = () => showPage($('knowledge-nav').hidden ? 'reports' : 'chat')
  $('users-tab').onclick = () => showPage('users')
  $('parameters-tab').onclick = () => showPage('parameters')
  for (const el of $('knowledge-nav').querySelectorAll('button')) el.onclick = () => showPage(el.dataset.page)
  $('chat-tab').onclick = () => showPage('chat')
  $('ds-tab').onclick = () => showPage('ds')
  $('model-tab').onclick = () => showPage('model')
  $('settings-toggle').onclick = () => $('settings').togglePopover()
  $('profile').onclick = () => $('settings').togglePopover()
  $('close-settings').onclick = () => $('settings').hidePopover()
  $('settings').addEventListener('toggle', (e) =>
    $('settings-toggle').setAttribute(
      'aria-expanded',
      String(e.newState === 'open'),
    ),
  )
  showPage('chat')
}
