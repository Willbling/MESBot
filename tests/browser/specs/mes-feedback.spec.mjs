import {test, expect} from '@playwright/test'

test('反馈表单、附件、历史状态与失败回答', async ({page}) => {
  await page.setViewportSize({width:1500,height:1000})
  const question = '上周各工序的不良数量是多少？'
  const records = [{id:'140', question, finish:true, data:{fields:['工序名','不良数量'],
    data:[{工序名:'贴片',不良数量:12},{工序名:'外观检查',不良数量:7}]}},
    {id:'141', question:'按工单查看明细', error:'查询超时'}]
  const data = {
    '/user/info': {account:'admin',id:1,oid:1},
    '/chat/list': [{id:'11',brief:'上周工序不良统计',create_time:'2026-12-15T10:32:15'}],
    '/chat/11/with_data': {id:'11',brief:'上周工序不良统计',datasource:'2', records},
    '/chat/default-model':null,
    '/datasource/list': [{id:'2',name:'SAJET'}],
    '/chat/model-options': [{id:'3',name:'内网模型'}],
  }
  const saved = {}
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname.slice('/api/v1'.length)
    const reply = value => route.fulfill({json:{code:0,data:value}})
    if (path === '/mes/feedback/11') return reply(saved)
    if (path.endsWith('/options/2')) return reply({
      reports:[{name:'工序不良统计',id:'0011',status:'normal'},{name:'工单明细',id:'0022'},
        {name:'测试段x_ray检测登记表',id:'10000644',status:'abnormal',code:'disabled_table'}],
      tables:[{name:'G_DEFECT',detail:'工序不良',status:'normal'},
        {name:'G_ORDER',detail:'生产工单',status:'abnormal'}, {name:'SYS_PROCESS',status:'pending'}]
    })
    if (path.startsWith('/mes/feedback/11/')) {
      const id = path.split('/').at(-1)
      if (req.method() === 'DELETE') {
        delete saved[id]
        return reply(true)
      }
      if (req.method() === 'PUT') {
        const body = req.postDataBuffer().toString()
        const payload = JSON.parse(body.split('name="payload"\r\n\r\n')[1].split('\r\n')[0])
        const attachments = [...body.matchAll(/filename="([^"]+)"/g)].map((match,i) =>
          ({name:match[1],id:String(i),size:8,category:payload.file_categories[i]}))
        saved[id] = {...payload,revision:'r1',attachments}
        return reply(saved[id])
      }
      return reply({feedback:saved[id] || {}, question:records.find(r=>r.id===id).question,
        datasource_id:'2',model_id:'3',question_time:'2026-12-15T10:32:15'})
    }
    return reply(data[path] ?? [])
  })
  await page.goto('/')
  const history = page.getByRole('button',{name:'上周工序不良统计',exact:true})
  await history.click()
  const actions = page.locator('.fb-actions')
  await expect(actions).toHaveCount(2)
  const btn = (i,name) => actions.nth(i).getByRole('button',{name,exact:true})
  for (const label of ['点赞','点踩','反馈']) {
    const button = btn(0,label)
    await button.hover()
    expect(await button.evaluate(node => getComputedStyle(node,'::after').content)).toBe('"'+label+'"')
    await expect(button).not.toHaveAttribute('title')
  }
  await btn(0,'点赞').click()
  await expect(btn(0,'点赞')).toHaveAttribute('aria-pressed','true')
  await btn(0,'点赞').click()
  await expect(btn(0,'点赞')).toHaveAttribute('aria-pressed','false')
  await btn(0,'反馈').click()
  const panel = page.locator('#feedback')
  await expect(panel).toBeVisible()
  await btn(0,'反馈').click()
  await expect(panel).toBeHidden()
  await btn(0,'反馈').click()
  await expect(panel).toBeVisible()
  await panel.getByText('部分正确',{exact:true}).click()
  await panel.getByText('统计口径错误',{exact:true}).click()
  await page.locator('#fb-expected').fill('按工序统计，每个工序内相同 SN 只计一次。')
  await expect(panel.locator('.fb-group').last()).not.toHaveAttribute('open','')
  await expect(panel.locator('.fb-group').first()).toHaveAttribute('open','')
  const editor = category => panel.locator('[data-category="'+category+'"]')
  const screenshot = (await page.locator('.turn table').first().screenshot()).toString('base64')
  const paste = (node, png) => {
    const clipboardData = new DataTransfer()
    const bytes = Uint8Array.from(atob(png), x=>x.charCodeAt(0))
    clipboardData.items.add(new File([bytes],'截图.png',{type:'image/png'}))
    node.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true}))
  }
  await panel.locator('[name=report_name]').evaluate(paste,screenshot)
  await panel.locator('#fb-table-search').evaluate(paste,screenshot)
  await panel.evaluate(paste,screenshot)
  await expect(panel.locator('.fb-list > div')).toHaveCount(0)
  await page.locator('#fb-expected').evaluate(paste,screenshot)
  await expect(editor('expected_result').locator('img')).toBeVisible()
  await expect.poll(() => editor('expected_result').locator('img').evaluate(img => img.naturalWidth)).toBeGreaterThan(1)
  await expect(editor('description').locator('.fb-list')).toBeEmpty()
  if (process.env.FEEDBACK_DOCS) {
    await page.locator('#fb-form').evaluate(node => node.scrollTop=0)
    await page.locator('#chat-scroll').evaluate(node => node.scrollTop=0)
    await page.screenshot({path:'../../docs/images/mes-feedback.png'})
  }
  await panel.getByText('截图.png',{exact:true}).click()
  await expect(page.locator('.fb-preview img')).toBeVisible()
  await page.getByText('关闭预览').click()
  await panel.getByLabel('移除 截图.png').click()
  await editor('description').locator('textarea').evaluate(node => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File(['a,b'],'拖放.csv'))
    node.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true}))
  })
  await expect(editor('description')).toContainText('拖放.csv')
  const report = panel.locator('[name=report_name]')
  const number = panel.locator('[name=report_id]')
  const tech = panel.locator('.fb-group').first()
  const title = tech.locator('summary span')
  await title.scrollIntoViewIfNeeded()
  const bounds = await title.boundingBox()
  await page.mouse.click(bounds.x + bounds.width + 45, bounds.y + bounds.height/2)
  await expect(report).toBeVisible()
  await title.click()
  await expect(report).toBeHidden()
  await title.click()
  await report.click()
  const broken = panel.getByRole('option',{name:/10000644/})
  const red = 'rgb(195, 45, 49)'
  await expect(broken.locator('span')).toHaveCSS('color',red)
  await expect(broken.locator('small')).toHaveCSS('color',red)
  await broken.click()
  await expect(panel.locator('#fb-report-code')).toHaveText('编号 10000644 · 依赖表已禁用')
  for (const field of [report,number,panel.locator('#fb-report-code')]) await expect(field).toHaveCSS('color',red)
  if (process.env.FEEDBACK_DOCS) {
    await tech.evaluate(node => node.scrollIntoView({block:'start'}))
    await panel.screenshot({path:'../../docs/images/mes-feedback-report-warning.png'})
  }
  await report.fill('')
  await expect(report).not.toHaveCSS('color',red)
  await expect(panel.getByRole('option',{name:/工单明细/})).toBeVisible()
  await report.fill('不良')
  await expect(panel.getByRole('option',{name:/工单明细/})).toHaveCount(0)
  await panel.getByRole('option',{name:/工序不良统计/}).click()
  await expect(number).toHaveValue('0011')
  await expect(report).toHaveCSS('color','rgb(20, 128, 67)')
  await expect(panel.locator('#fb-report-code')).toHaveText('编号 0011')
  await number.fill('002')
  await number.press('ArrowDown')
  await number.press('Enter')
  await expect(report).toHaveValue('工单明细')
  await report.fill('手工报表')
  await expect(number).toHaveValue('')
  await expect(panel.locator('#fb-report-code')).toBeEmpty()
  await number.fill('R-88')
  const search = panel.locator('#fb-table-search')
  await search.fill('不良')
  await panel.getByRole('option',{name:/G_DEFECT/}).click()
  await search.fill('g_order')
  await search.press('Enter')
  await search.fill('SYS_PROCESS')
  await search.press('Enter')
  const chips = panel.locator('.fb-tag')
  await expect(chips).toHaveCount(3)
  await expect(chips.nth(0).locator('span')).toHaveCSS('color','rgb(20, 128, 67)')
  await expect(chips.nth(1).locator('span')).toHaveCSS('color','rgb(195, 45, 49)')
  await expect(chips.nth(2).locator('span')).toHaveCSS('color','rgb(0, 0, 0)')
  if (process.env.FEEDBACK_DOCS) {
    await panel.locator('.fb-group').first().evaluate(node => node.scrollIntoView({block:'start'}))
    await report.fill('工')
    await expect(panel.getByRole('option',{name:/工单明细/})).toBeVisible()
    await panel.screenshot({path:'../../docs/images/mes-feedback-options.png'})
    await report.fill('手工报表')
    await report.press('Escape')
  }
  await chips.nth(2).hover()
  await chips.nth(2).locator('button').click()
  await expect(chips).toHaveCount(2)
  await panel.locator('.fb-group').last().locator('summary').click()
  const scene = panel.locator('[name=category]')
  await scene.click()
  await expect(panel.getByRole('option',{name:'品质不良'})).toHaveCSS('font-weight','400')
  await scene.fill('产线复核')
  await scene.press('Enter')
  for (const [category,name] of [['expected_result','参考.csv'],['expected_sql','工单.sql'],['notes','说明.md']]) {
    await editor(category).locator('input[type=file]').setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from('name,qty')})
  }
  await page.locator('#fb-save').click()
  await expect(page.locator('#fb-status')).toHaveText('反馈已保存')
  expect(saved['140'].issues).toEqual(['metric'])
  expect(saved['140']).toMatchObject({category:'产线复核',report_name:'手工报表',report_id:'R-88',
    expected_tables:'G_DEFECT\nG_ORDER'})
  expect(saved['140'].file_categories).toEqual(['description','expected_result','expected_sql','notes'])
  saved['140'].attachments.push({name:'旧附件.txt',id:'old',size:8})
  await page.locator('#fb-expected').fill('改动')
  await page.locator('#fb-reset').click()
  await expect(page.locator('#fb-expected')).toHaveValue(saved['140'].expected_result)
  await page.reload()
  await history.click()
  await expect(btn(0,'反馈')).toHaveAttribute('aria-pressed','true')
  await btn(0,'反馈').click()
  await expect(editor('expected_result')).toContainText('参考.csv')
  await expect(editor('description')).toContainText('拖放.csv')
  await expect(editor('expected_sql')).toContainText('工单.sql')
  await expect(editor('notes')).toContainText('旧附件.txt')
  await expect(chips).toHaveCount(2)
  await expect(chips.first().locator('span')).toHaveAttribute('data-health','normal')
  await expect(scene).toHaveValue('产线复核')
  await expect(editor('notes')).toContainText('说明.md')
  await expect(panel.locator('#fb-report-code')).toHaveText('编号 R-88')
  const confirmation = panel.getByRole('dialog',{name:'确定删除这条反馈吗？'})
  async function checkConfirm() {
    await page.locator('#fb-delete').click()
    await expect(confirmation).toBeVisible()
    await expect(confirmation).toHaveCSS('backdrop-filter','blur(6px)')
    const area = await panel.boundingBox()
    const card = await confirmation.locator('.fb-confirm-card').boundingBox()
    for (const [axis,size] of [['x','width'],['y','height']])
      expect(Math.abs(area[axis]+area[size]/2-card[axis]-card[size]/2)).toBeLessThan(2)
  }
  await checkConfirm()
  if (process.env.FEEDBACK_DOCS) await page.screenshot({path:'../../docs/images/mes-feedback-delete.png'})
  await page.keyboard.press('Escape')
  await expect(confirmation).toBeHidden()
  await expect(panel).toBeVisible()
  await checkConfirm()
  await confirmation.getByText('取消').click()
  expect(saved['140'].report_id).toBe('R-88')
  await page.setViewportSize({width:390,height:780})
  await expect(panel).toBeInViewport()
  await page.locator('#fb-form summary').filter({hasText:'更多业务信息'}).click()
  await panel.getByLabel('工号').fill('123')
  page.once('dialog',dialog=>dialog.dismiss())
  await page.locator('#fb-close').click()
  await expect(panel).toBeVisible()
  await page.locator('#fb-reset').click()
  await checkConfirm()
  await confirmation.getByText('确认删除').click()
  await expect(page.locator('#fb-status')).toHaveText('反馈已删除')
  await page.locator('#fb-close').click()
  if (await page.locator('#collapse').isVisible()) await page.locator('#collapse').click()
  await btn(1,'点踩').click()
  await expect(panel).toBeVisible()
  await expect(page.locator('#fb-question')).toHaveText('按工单查看明细')
  expect(saved['141'].rating).toBe('incorrect')
  await page.setViewportSize({width:1500,height:1000})
  await btn(1,'点踩').click()
  await expect(panel).toBeHidden()
  expect(saved['141'].rating).toBe('incorrect')
  await btn(1,'点踩').click()
  await expect(panel).toBeVisible()
  await page.locator('#fb-expected').fill('未保存')
  page.once('dialog', dialog=>dialog.dismiss())
  await btn(1,'点踩').click()
  await expect(page.locator('#fb-expected')).toHaveValue('未保存')
})
