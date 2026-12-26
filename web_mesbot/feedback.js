import { feedbackOptions } from './feedback-options.js'

const ratings = {correct:'完全正确', partial:'部分正确', incorrect:'结果错误', failed:'查询失败', unknown:'无法判断'}
const issues = {intent:'问题理解错误', filter:'查询条件错误', data:'数据结果错误', metric:'统计口径错误',
  table:'数据表选择错误', field:'缺少必要字段', empty:'查询结果为空', incomplete:'返回数据不完整',
  sql:'SQL 执行报错', slow:'响应速度过慢', display:'展示效果不好', other:'其他问题'}
const thumb = 'M7 10v11H3V10h4l5-7c1-1 3 0 3 2l-1 4h5a2 2 0 0 1 2 2l-2 8a3 3 0 0 1-3 2H7'
const bubble = 'M4 17a9 9 0 1 1 4 3l-5 1z M8 10h8 M8 14h5'
const $ = id => document.getElementById('fb-' + id)

export function createFeedback({request, status, element, labels}) {
  const panel = document.getElementById('feedback')
  const confirmation = $('confirm')
  const form = $('form')
  const inputs = [...form.querySelectorAll('input[name], textarea, select')]
  const suggestions = feedbackOptions(form,element)
  const root = '/mes/feedback/'
  let active, saved, files, baseline, busy = false, sequence = 0
  const options = (group, choices, type, name) => {
    for (const [value, text] of Object.entries(choices)) {
      const label = element('label')
      const input = Object.assign(element('input'), {type, name, value})
      label.append(input, text)
      $(group).append(label)
    }
  }
  options('ratings', ratings, 'radio', 'rating')
  options('issues', issues, 'checkbox', 'issues')
  inputs.forEach(input => { if (input.tagName !== 'SELECT') input.maxLength = 32000 })
  const notify = (msg = '', error = false) => {
    $('status').textContent = msg
    $('status').dataset.error = error
  }
  function values() {
    const data = new FormData(form)
    return {...Object.fromEntries(inputs.map(i => [i.name, i.value.trim()])),
      expected_tables:suggestions.value(),
      rating:data.get('rating') || '', issues:data.getAll('issues'),
      keep:files.filter(f => f.id).map(f => f.id), revision:saved.revision || ''}
  }
  function dirty() {
    return active && (files.some(f => !f.id) || JSON.stringify(values()) !== baseline)
  }
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  let slide
  function hide() {
    confirmation.close()
    panel.hidden = true
    panel.inert = false
    form.reset()
    suggestions.reset()
    suggestions.setOptions({})
    clearLists()
    $('meta').replaceChildren()
    $('question').textContent = ''
  }
  function close(force = false, switching = false) {
    if (!force && (busy || (dirty() && !confirm('反馈尚未保存，确定放弃修改吗？')))) return false
    sequence++
    active?.querySelectorAll('[aria-expanded]').forEach(b => b.setAttribute('aria-expanded','false'))
    active = saved = files = null
    slide?.cancel()
    if (force || switching || panel.hidden || reducedMotion.matches) hide()
    else {
      panel.inert = true
      slide = panel.animate([{transform:'translateX(0)'},{transform:'translateX(100%)'}],
        {duration:200,easing:'ease-in',fill:'forwards'})
      slide.onfinish = () => {
        if (panel.inert) hide()
      }
    }
    return true
  }
  function paint(bar, data = {}) {
    bar.dataset.revision = data.revision || ''
    bar.dataset.rating = data.rating || ''
    const flags = [data.rating === 'correct', data.rating === 'incorrect', Boolean(data.revision)]
    flags.forEach((on,i) => bar.children[i].setAttribute('aria-pressed', String(on)))
  }
  function attach(box, chat, id, timestamp) {
    const bar = element('div', null, 'fb-actions')
    bar.dataset.id = id
    bar.dataset.url = root + encodeURIComponent(chat) + '/' + encodeURIComponent(id)
    for (const [rating, title] of [['correct','点赞'], ['incorrect','点踩'], ['','反馈']]) {
      const button = element('button')
      button.dataset.tip = title
      if (rating !== 'correct') {
        button.setAttribute('aria-controls','feedback')
        button.setAttribute('aria-expanded','false')
      }
      button.setAttribute('aria-label', title)
      const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
      svg.setAttribute('viewBox','0 0 24 24')
      svg.setAttribute('aria-hidden','true')
      const path = document.createElementNS(svg.namespaceURI,'path')
      path.setAttribute('d', rating ? thumb : bubble)
      if (rating === 'incorrect') path.setAttribute('transform','rotate(180 12 12)')
      svg.append(path)
      button.append(svg)
      button.onclick = () => open(bar, rating)
      bar.append(button)
    }
    const date = timestamp && new Date(timestamp)
    if (date && Number.isFinite(date.getTime())) {
      const two = n => String(n).padStart(2, '0')
      const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-')
      const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(':')
      const time = element('time', day + ' ' + clock, 'answer-time')
      time.dateTime = date.toISOString()
      bar.append(time)
    }
    const usage = box.querySelector('.usage-bar')
    const inspect = usage?.querySelector('.result-tool')
    if (inspect) {
      bar.append(inspect)
      usage.hidden = true
      const steps = box.querySelector('.execution-steps')
      if (steps && box.querySelector('.answer-view')) steps.hidden = true
    }
    paint(bar)
    box.after(bar)
  }
  async function restore(chat) {
    const bars = [...document.querySelectorAll('.fb-actions')]
    if (!bars.length) return
    try {
      const map = await request(root + encodeURIComponent(chat))
      for (const bar of bars) if (!bar.dataset.loaded) paint(bar, map[bar.dataset.id])
    } catch {
      status('反馈标记暂时无法加载，点击反馈可重试。')
    }
  }
  function reset() {
    form.reset()
    for (const input of inputs) input.value = saved[input.name] || ''
    suggestions.reset(saved.expected_tables)
    for (const radio of form.querySelectorAll('[name=rating]')) radio.checked = radio.value === saved.rating
    for (const check of form.querySelectorAll('[name=issues]')) check.checked = saved.issues?.includes(check.value) || false
    $('problems').open = saved.rating !== 'correct'
    $('delete').hidden = !saved.revision
    files = [...(saved.attachments || [])]
    renderFiles()
    baseline = JSON.stringify(values())
    notify()
  }
  async function open(bar, rating) {
    if (bar === active && !panel.hidden && (!rating || (rating === 'incorrect' && saved.rating === rating))) {
      close()
      return
    }
    if (!close(false, true)) return
    const turn = sequence
    try {
      const info = await request(bar.dataset.url)
      if (turn !== sequence || !bar.isConnected) return
      active = bar
      saved = info.feedback
      bar.dataset.loaded = '1'
      paint(bar, saved)
      $('question').textContent = info.question
      const [source,model] = labels(info)
      const meta = ['数据源 ' + (source || '—'), '模型 ' + (model || '—'),
        '时间 ' + info.question_time.replace('T',' ').slice(0,19), '记录 ID ' + bar.dataset.id]
      $('meta').replaceChildren(...meta.map(v => element('span',v)))
      form.querySelectorAll('.fb-group').forEach((group,i) => group.open = i === 0)
      reset()
      if (rating && !(rating === 'incorrect' && saved.rating === rating)) {
        const next = rating === saved.rating ? '' : rating
        for (const radio of form.querySelectorAll('[name=rating]')) radio.checked = radio.value === next
        const ok = await persist(!next && !hasContent(values()), true)
        if (turn !== sequence) return
        if (ok && next !== 'incorrect') {
          close()
          return
        }
      }
      panel.hidden = false
      if (info.datasource_id) {
        request(bar.dataset.url+'/options/'+encodeURIComponent(info.datasource_id)).then(data => {
          if (turn === sequence) suggestions.setOptions(data)
        }).catch(() => {
          if (turn === sequence) notify('暂时无法加载报表和数据表，可直接填写。',true)
        })
      }
      bar.querySelectorAll('[aria-expanded]').forEach(b => b.setAttribute('aria-expanded','true'))
      if (!reducedMotion.matches) {
        slide = panel.animate([{transform:'translateX(100%)'},{transform:'translateX(0)'}],
          {duration:200,easing:'ease-out'})
      }
      form.scrollTop = 0
      $('close').focus({preventScroll:true})
    } catch (err) {
      if (turn === sequence) status('反馈加载失败，请重试。' + err.message)
    }
  }
  function hasContent({revision, keep, issues, ...other}) {
    return files.length || issues.length || Object.values(other).some(Boolean)
  }
  async function persist(remove = false, quick = false) {
    if (busy || !active) return false
    const data = values()
    if (!remove && !hasContent(data)) {
      notify('请至少选择一项评价、填写一项内容或上传附件。', true)
      return false
    }
    const turn = sequence
    busy = form.inert = true
    notify('正在保存…')
    try {
      const url = active.dataset.url
      const body = new FormData()
      const added = files.filter(f => !f.id)
      body.append('payload', JSON.stringify({...data, file_categories:added.map(f => f.category)}))
      for (const f of added) body.append('files', f.file)
      const result = remove
        ? await request(url + '?revision=' + encodeURIComponent(saved.revision), {method:'DELETE'})
        : await request(url, {method:'PUT', body})
      if (turn !== sequence) return false
      saved = remove ? {} : result
      paint(active, saved)
      reset()
      notify(remove ? '反馈已删除' : '反馈已保存')
      return true
    } catch (err) {
      if (turn !== sequence) return false
      const message = /feedback_conflict|409|feedback_identity/.test(err.message)
        ? '反馈版本已变化，请复制未保存内容后重新打开。'
        : /feedback_pending/.test(err.message) ? '问答尚未结束，请稍后重试。'
        : '保存失败，请检查附件类型和大小后重试。' + err.message
      notify(message,true)
      if (quick) status(message)
      return false
    } finally {
      busy = form.inert = false
    }
  }
  function addFiles(list, category, picker) {
    if (!active || busy) return
    const incoming = [...list]
    if (files.length + incoming.length > 10) return notify('最多上传 10 个附件。',true)
    for (const f of incoming) {
      if (!f.size || f.size > 20*1024*1024) return notify('附件不能为空或超过 20 MB。',true)
      if (!picker.accept.split(',').includes('.'+f.name.split('.').pop().toLowerCase()))
        return notify('支持 PNG、JPG、WebP、Excel、CSV、TXT、MD、SQL、PDF、DOCX 文件。',true)
    }
    files.push(...incoming.map(file => ({file, category, name:file.name, size:file.size})))
    notify()
    renderFiles()
    lists.get(category).scrollIntoView({block:'nearest'})
  }
  const load = f => f.id ? request(active.dataset.url+'/attachments/'+f.id,{download:true}) : f.file
  const imageType = f => 'image/'+f.name.split('.').pop().toLowerCase().replace(/^jpg$/,'jpeg')
  async function view(f, preview) {
    const turn = sequence
    try {
      const blob = await load(f)
      if (turn !== sequence) return
      const url = URL.createObjectURL(new Blob([blob],{type:preview ? imageType(f) : 'application/octet-stream'}))
      if (!preview) {
        const link = Object.assign(element('a'), {href:url, download:f.name})
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 30000)
        return
      }
      const dialog = element('dialog',null,'fb-preview')
      const closePreview = element('button','关闭预览')
      closePreview.onclick = () => dialog.close()
      dialog.onclose = () => { URL.revokeObjectURL(url); dialog.remove() }
      dialog.append(Object.assign(element('img'), {src:url, alt:f.name}),closePreview)
      document.body.append(dialog)
      dialog.showModal()
    } catch {
      notify('读取附件失败，请重新打开反馈。',true)
    }
  }
  const lists = new Map()
  const thumbnails = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting || !target.isConnected) continue
      thumbnails.unobserve(target)
      void target.showThumbnail()
    }
  }, {root:form})
  function clearLists() {
    thumbnails.disconnect()
    for (const list of lists.values()) {
      for (const img of list.querySelectorAll('img[src]')) URL.revokeObjectURL(img.src)
      list.replaceChildren()
    }
  }
  function renderFiles() {
    clearLists()
    files.forEach((f,i) => {
      const list = lists.get(f.category) || lists.get('notes')
      const row = element('div')
      const name = element('button')
      const image = /\.(png|jpe?g|webp)$/i.test(f.name)
      if (image) {
        const img = element('img')
        img.alt = ''
        img.onerror = () => { img.hidden = true }
        img.showThumbnail = async () => {
          try {
            const blob = await load(f)
            if (img.isConnected) img.src = URL.createObjectURL(blob.slice(0, blob.size, imageType(f)))
          } catch {
            img.hidden = true
          }
        }
        name.append(img)
        thumbnails.observe(img)
      }
      name.append(element('span',f.name))
      const download = element('button','下载')
      const remove = element('button','×')
      name.title = f.name
      remove.setAttribute('aria-label','移除 '+f.name)
      name.type = download.type = remove.type = 'button'
      name.onclick = () => view(f, image)
      download.onclick = () => view(f,false)
      remove.onclick = () => { files.splice(i,1); renderFiles(); notify() }
      row.append(name,element('small', Math.ceil(f.size/1024)+' KB'),download,remove)
      list.append(row)
    })
  }
  for (const category of ['description','expected_result','expected_sql','notes']) {
    const input = form.elements.namedItem(category)
    const editor = $('upload').content.firstElementChild.cloneNode(true)
    const picker = editor.querySelector('input')
    const button = editor.querySelector('button')
    button.setAttribute('aria-label',input.labels[0].textContent+'添加附件')
    editor.dataset.category = category
    lists.set(category,editor.querySelector('.fb-list'))
    input.after(editor)
    editor.prepend(input)
    button.onclick = () => picker.click()
    picker.onchange = () => { addFiles(picker.files,category,picker); picker.value = '' }
    input.onpaste = e => {
      if (!e.clipboardData.files.length) return
      e.preventDefault()
      addFiles(e.clipboardData.files,category,picker)
    }
    editor.ondragover = e => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      editor.classList.add('dragging')
    }
    editor.ondragleave = e => {
      if (!editor.contains(e.relatedTarget)) editor.classList.remove('dragging')
    }
    editor.ondrop = e => {
      editor.classList.remove('dragging')
      if (!e.dataTransfer.files.length) return
      e.preventDefault()
      addFiles(e.dataTransfer.files,category,picker)
    }
  }
  // Block accidental browser navigation when a file misses all four editors.
  panel.ondragover = panel.ondrop = e => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault()
  }
  form.onsubmit = e => e.preventDefault()
  form.oninput = e => {
    notify()
    if (e.target.name === 'rating') $('problems').open = e.target.value !== 'correct'
  }
  $('reset').onclick = () => { if (!busy) reset() }
  $('save').onclick = () => persist()
  $('delete').onclick = () => {
    if (!busy && saved?.revision) confirmation.showModal()
  }
  confirmation.onkeydown = e => { if (e.key === 'Escape') e.stopPropagation() }
  confirmation.onclick = e => { if (e.target === confirmation) confirmation.close() }
  $('cancel').onclick = () => confirmation.close()
  $('remove').onclick = () => {
    confirmation.close()
    void persist(true)
  }
  $('close').onclick = () => close()
  panel.onkeydown = e => { if (e.key === 'Escape') close() }
  window.addEventListener('beforeunload', e => {
    if (dirty()) { e.preventDefault(); e.returnValue = true }
  })
  const grip = $('resize')
  const resize = width => panel.parentNode.style.setProperty('--fb-width',Math.max(360,Math.min(width,760))+'px')
  grip.onpointerdown = e => grip.setPointerCapture(e.pointerId)
  grip.onpointermove = e => { if (grip.hasPointerCapture(e.pointerId)) resize(innerWidth-e.clientX) }
  grip.onkeydown = e => {
    if (['ArrowLeft','ArrowRight'].includes(e.key)) resize(panel.offsetWidth+(e.key==='ArrowLeft'?20:-20))
  }
  return {attach, restore, close}
}
