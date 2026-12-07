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
    const option = new Option('', value)
    const image = new Image()
    image.src = asset(id, item)
    image.alt = ''
    option.append(image, document.createTextNode(label))
    select.add(option)
  }
}
export function profile(user) {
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
function sidebar(open) {
  $('workspace').classList.toggle('collapsed', !open)
  $('expand').setAttribute('aria-expanded', String(open))
}
function historyOpen(open) {
  $('history').hidden = !open
  $('history-toggle').setAttribute('aria-expanded', String(open))
}
export function showPage(page) {
  const chat = page === 'chat'
  $('workspace').classList.toggle('managing', !chat)
  $('management').hidden = chat
  document.querySelector('.desk').hidden = !chat
  for (const [id, key] of [
    ['chat-tab', 'chat'],
    ['ds-tab', 'ds'],
    ['model-tab', 'model'],
  ])
    $(id).setAttribute('aria-pressed', String(key === page))
  if (!chat) {
    $('admin-frame').title = page === 'ds' ? '数据源管理' : 'AI 模型配置'
    $('admin-frame').src =
      '/console/#/' + (page === 'ds' ? 'ds/index' : 'system/model')
  }
}
export function resetView() {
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
  const setSidebar = (open) => {
    sidebar(open)
    localStorage.setItem(prefs('side'), String(open))
  }
  sidebar(
    localStorage.getItem(prefs('side')) === null
      ? innerWidth > 720
      : localStorage.getItem(prefs('side')) === 'true',
  )
  $('expand').onclick = () => setSidebar(true)
  $('collapse').onclick = () => setSidebar(false)
  historyOpen(localStorage.getItem(prefs('history')) !== 'false')
  $('history-toggle').onclick = () => {
    const open = $('history').hidden
    historyOpen(open)
    localStorage.setItem(prefs('history'), String(open))
  }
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
