import { test, expect } from '@playwright/test'

test('预设工作流默认关闭图表，预算折叠，保存后保留检索配置', async ({page}) => {
  const initial = {enabled:true, keyword_enabled:true, table_enabled:true,
    terminology_similarity:0.4, terminology_top_count:10, data_training_similarity:0.4,
    data_training_top_count:10, report_similarity:0.4, report_top_count:10,
    report_reference_count:3, table_count:17, datasource_count:2, table_alpha:0.6}
  let values = Object.entries(initial).map(([key,v]) => ({pkey:'embedding.'+key,pval:String(v)}))
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session', 'fixture-token'))
  await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
  }))
  await page.route('**/api/v1/**', route => {
    const req = route.request()
    const path = new URL(req.url()).pathname.split('/api/v1')[1]
    const reply = data => route.fulfill({json:{code:0,data}})
    if (path === '/user/info') return reply({id:'1',oid:'1',account:'admin',name:'Admin',weight:1,language:'zh-CN',isAdmin:true})
    if (path === '/system/parameter') {
      if (req.method() === 'POST') values = JSON.parse(req.postData().match(/\[\{"pkey".*?\}\]/s)[0])
      return reply(values)
    }
    return reply([])
  })
  const open = async () => {
    await page.goto('/')
    await page.getByRole('button',{name:'参数配置',exact:true}).click()
  }
  await open()
  const frame = page.frameLocator('#admin-frame')
  const chart = frame.locator('input[aria-label="自动生成图表"]')
  const legacy = frame.locator('input[type=radio][value=preset]')
  const current = frame.locator('input[type=radio][value=preset_roles]')
  await expect(current).toBeChecked()
  await frame.getByText('预设工作流（旧）',{exact:true}).click()
  await expect(legacy).toBeChecked()
  await frame.getByText('预设工作流',{exact:true}).click()
  await expect(current).toBeChecked()
  await expect(chart).not.toBeChecked()
  const timeout = frame.getByText('关键词提取超时（秒）',{exact:false}).first()
  await expect(timeout).toBeHidden()
  await frame.locator('summary').filter({hasText:'详细参数'}).click()
  await expect(timeout).toBeVisible()
  await expect(frame.getByText('主表最大行数',{exact:false}).first()).toBeVisible()
  const detailsSwitch = frame.locator('input[aria-label="原表明细快照"]')
  const ruleSwitch = frame.locator('input[aria-label="业务规则总开关"]')
  await expect(ruleSwitch).toBeChecked()
  await ruleSwitch.locator('..').locator('.ed-switch__core').click()
  await expect(detailsSwitch).toBeChecked()
  await detailsSwitch.locator('..').locator('.ed-switch__core').click()
  await expect(detailsSwitch).not.toBeChecked()
  await frame.locator('summary').filter({hasText:'参数模板'}).click()
  await frame.getByText('快速问数',{exact:true}).click()
  await chart.locator('..').locator('.ed-switch__core').click()
  await expect(chart).toHaveAttribute('aria-checked','true')
  await frame.locator('.save button').click()
  await expect.poll(() => values.find(v => v.pkey === 'workflow.auto_chart')?.pval).toBe('true')
  expect(values).toEqual(expect.arrayContaining([{pkey:'embedding.table_count',pval:'17'},
    {pkey:'workflow.completion',pval:'false'},{pkey:'embedding.keyword_enabled',pval:'false'}]))
  expect(values).toContainEqual({pkey:'workflow.mode',pval:'preset_roles'})
  expect(values).toContainEqual({pkey:'workflow.details',pval:'false'})
  expect(values).toContainEqual({pkey:'workflow.business_rules',pval:'false'})
  await open()
  await expect(chart).toHaveAttribute('aria-checked','true')
  await expect(current).toBeChecked()
  await frame.getByText('预设工作流（旧）',{exact:true}).click()
  await frame.locator('.save button').click()
  await expect.poll(() => values.find(v => v.pkey === 'workflow.mode')?.pval).toBe('preset')
})

test('管理卡片可启停数据源和模型，默认停用后聊天提示选择模型', async ({page}) => {
  const source = {id:'42', name:'测试产线', type:'oracle', type_name:'Oracle', num:'1/1', enabled:true}
  const model = {id:'20', name:'可选模型', supplier:15, model_type:0, base_model:'test', enabled:true}
  const systemModel = {...model, id:'10', name:'系统模型', default_model:true}
  let defaultSource = null
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session', 'fixture-token'))
  await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
  }))
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url())
    const path = url.pathname.split('/api/v1')[1]
    const reply = data => route.fulfill({json:{code:0,data}})
    if (path === '/user/info') return reply({id:'1', oid:'1', account:'admin', name:'Admin', weight:1, language:'zh-CN', isAdmin:true})
    if (path === '/datasource/list') return reply(source.enabled || !url.searchParams.has('active_only') ? [source] : [])
    if (path === '/chat/model-options') return reply(model.enabled ? [model] : [])
    if (path === '/chat/default-model') return reply(systemModel.enabled ? systemModel : null)
    if (path === '/system/aimodel') return reply([systemModel,model])
    if (path === '/mes/datasource/default') return reply(source.enabled ? defaultSource : null)
    if (path === '/mes/datasource/42/default') {
      expect(route.request().method()).toBe('PUT')
      defaultSource = source.id
      return reply(defaultSource)
    }
    if (['/datasource/42/enabled','/system/aimodel/20/enabled','/system/aimodel/10/enabled'].includes(path)) {
      expect(route.request().method()).toBe('PATCH')
      const item = path.startsWith('/datasource') ? source : path.includes('/10/') ? systemModel : model
      item.enabled = route.request().postDataJSON().enabled
      return reply(item.enabled)
    }
    return reply([])
  })
  await page.goto('/')
  const frame = page.frameLocator('#admin-frame')
  const rail = page.getByRole('navigation',{name:'工作台导航'})
  await expect(page.locator('#datasource option[value="42"]')).toHaveCount(1)
  await rail.getByRole('button',{name:'数据源',exact:true}).click()
  const sourceSwitch = frame.locator('.card').filter({hasText:'测试产线'}).getByRole('switch')
  await expect(sourceSwitch).toBeChecked()
  await sourceSwitch.press('Space')
  await expect(sourceSwitch).not.toBeChecked()
  await rail.getByRole('button',{name:'智能问数',exact:true}).click()
  await expect(page.locator('#datasource option[value="42"]')).toHaveCount(0)
  await rail.getByRole('button',{name:'数据源',exact:true}).click()
  await expect(sourceSwitch).not.toBeChecked()
  await sourceSwitch.press('Space')
  await expect(sourceSwitch).toBeChecked()
  const sourceCard = frame.locator('.card').filter({hasText:'测试产线'})
  await sourceCard.hover()
  await sourceCard.locator('.more').click()
  await frame.getByRole('button',{name:'设置默认数据源',exact:true}).click()
  await expect(sourceCard.getByText('默认数据源',{exact:true})).toBeVisible()

  await rail.getByRole('button',{name:'AI 模型配置',exact:true}).click()
  const systemCard = frame.locator('.card').filter({hasText:'系统模型'})
  await expect(systemCard).toContainText('默认模型')
  const defaultSwitch = systemCard.getByRole('switch')
  await expect(defaultSwitch).toBeChecked()
  await defaultSwitch.press('Space')
  await expect(defaultSwitch).not.toBeChecked()
  const modelCard = frame.locator('.card').filter({hasText:'可选模型'})
  const modelSwitch = modelCard.getByRole('switch')
  await expect(modelSwitch).toBeChecked()
  await modelSwitch.press('Space')
  await expect(modelSwitch).not.toBeChecked()
  await expect(modelCard.getByRole('button',{name:'设为默认模型'})).toBeDisabled()
  await rail.getByRole('button',{name:'智能问数',exact:true}).click()
  await expect(page.locator('#datasource')).toHaveValue('42')
  await expect(page.locator('#model option[value="20"]')).toHaveCount(0)
  await expect(page.locator('#model selectedcontent')).toHaveText('请选择模型')
  await page.getByRole('textbox',{name:'问题',exact:true}).fill('查询生产数据')
  await page.getByRole('button',{name:'发送',exact:true}).click()
  await expect(page.locator('#notice')).toHaveText('请选择模型。')
  await rail.getByRole('button',{name:'AI 模型配置',exact:true}).click()
  await expect(defaultSwitch).not.toBeChecked()
  await defaultSwitch.press('Space')
  await expect(defaultSwitch).toBeChecked()
  await rail.getByRole('button',{name:'智能问数',exact:true}).click()
  await expect(page.locator('#model selectedcontent')).toContainText('系统模型')
})

test('管理页左侧导航底部保留设置入口且不显示 Logo', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session', 'fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname
    const data = path === '/api/v1/user/info' ? {account:'admin',id:'1',isAdmin:true} : []
    return route.fulfill({json:{code:0,data}})
  })
  await page.route('**/management', route => route.fulfill({contentType:'text/html', body:'<!doctype html>'}))
  await page.goto('/')
  const rail = page.getByRole('navigation', {name:'工作台导航'})
  const settings = rail.getByRole('button', {name:'设置'})
  for (const [label, path] of [['数据源', 'ds/index'], ['AI 模型配置', 'system/model']]) {
    await rail.getByRole('button', {name:label}).click()
    await expect(page.locator('#admin-frame')).toBeVisible()
    await expect(page.locator('#admin-frame')).toHaveAttribute('src', `/management#/${path}`)
    await expect(settings).toBeVisible()
    await expect(rail.getByRole('img', {name:'SQLBot'})).toHaveCount(0)
    await settings.click()
    await expect(page.getByLabel('外观设置')).toBeVisible()
    await page.getByRole('button', {name:'关闭设置'}).click()
  }
})

test('在同一会话逐轮切换模型并展示真实事件类型', async ({page}) => {
  const payloads = []
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1'.length)
    const reply = data => route.fulfill({json:{code:0,data}})
    if (path === '/chat/default-model') return reply({id:'40',name:'默认试验模型',supplier:7})
    if (path === '/mes/datasource/default') return reply(null)
    if (path === '/user/info') return reply({account:'admin',name:'Administrator'})
    if (path === '/chat/list') return reply([{id:'900',brief:'待补充的历史会话'}])
    if (path === '/mes/feedback/900') return reply({})
    if (path === '/chat/900/with_data') return reply({id:'900',records:[{
      id:'899', question:'查询 DG-SMT 产线', error:JSON.stringify({
        message:'需要补充信息：请提供产线编号。',
        analysis:'当前步骤未能完成。', advice:'请展开执行详情确认失败步骤。',
      }),
    }]})
    if (path === '/datasource/list') return reply([{id:'7',name:'测试产线',type:'mysql'}])
    if (path === '/chat/model-options') return reply([{id:'30',name:'试验模型',supplier:3}])
    if (path === '/chat/start') return reply({id:'901',datasource:'7',brief:'测试会话'})
    if (path === '/mes/chat/question') {
      payloads.push(route.request().postDataJSON())
      const events = payloads.length === 1
        ? [{type:'id',id:'902'},{type:'execution-step',id:'1',record_id:'902',operate:'CHOOSE_TABLE',phase:'start'},
          {type:'execution-step',id:'1',record_id:'902',operate:'CHOOSE_TABLE',phase:'done',table_count:2},
          ...[['MATCH_REPORT',3],['FILTER_TERMS',0],['FILTER_SQL_EXAMPLE',2]].map(([operate,match_count]) =>
            ({type:'execution-step',id:operate,record_id:'902',operate,phase:'done',match_count})),
          {type:'execution-step',id:'2',record_id:'902',operate:'GENERATE_SQL',phase:'delta',reasoning:'核对工单字段'},
          {type:'execution-step',id:'2',record_id:'902',operate:'GENERATE_SQL',phase:'done'},{type:'sql',content:'SELECT 7 AS qty'},
          {type:'sql-data'},{type:'chart',content:JSON.stringify({title:'测试统计',type:'line',axis:{x:{value:'line',name:'产线'},y:{value:'qty',name:'数量'}}})},{type:'finish'}]
        : [{type:'error',content:JSON.stringify({message:'ORA-00937: not a single-group group function',
          analysis:'查询混用了聚合函数和未分组的表达式。',advice:'请按工单号和月份分组。'})}]
      return route.fulfill({contentType:'text/event-stream',body:events.map(e=>'data:'+JSON.stringify(e)+'\n\n').join('')})
    }
    if (path === '/chat/record/902/usage') return reply({total_tokens:12345,duration:3.2})
    if (path === '/chat/record/899/log') return reply({steps:[]})
    if (path === '/chat/record/902/log') return reply({steps:[
      {operate:'COMPLETE_QUESTION',total_tokens:12345,duration:2.34,finish_time:'now',message:[
        {type:'system',content:'补全当前问题'},{type:'human',content:'本轮工单问题'},
        {type:'ai',content:'补全后的问题'},
      ],reasoning_content:'检查问题上下文'},
      ...['EXTRACT_KEYWORDS','MATCH_REPORT','FILTER_TERMS','FILTER_SQL_EXAMPLE','CHOOSE_TABLE'].map(operate =>
        ({operate,finish_time:'now',local_operation:operate !== 'EXTRACT_KEYWORDS',message:[]})),
      {operate:'GENERATE_SQL',finish_time:'now',error:true,message:[
        {type:'system',content:'仅查询工单'},
        {type:'assistant',content:'已理解规则'},
        {role:'user',content:'表结构与筛选条件\n'.repeat(100) + '输入结束'},
        {role:'assistant',content:'首次 SQL'},
      ],reasoning_content:'核对工单字段'},
      {operate:'CHOOSE_TABLE',finish_time:'now',local_operation:true,summary:'补查加入：维修处理记录',
        message:{'首次候选':['工单主表'],'补查新增':['维修处理记录']}},
      {operate:'GENERATE_SQL',finish_time:'now',message:[{type:'ai',content:'重试后的 SQL'}]},
      {operate:'EXECUTE_SQL',finish_time:'now',local_operation:true,message:{count:1}},
      {operate:'GENERATE_CHART',finish_time:'now',message:[{type:'ai',content:'图表日志末尾'}]},
    ]})
    if (path === '/chat/record/902/data') return reply({fields:['line','qty'],data:[{line:'A',qty:7},{line:'B',qty:1234}]})
    if (path === '/chat/projects') return reply([])
    throw Error('Unexpected request: '+path)
  })
  await page.goto('/')
  await expect(page.locator('#model selectedcontent')).toContainText('默认试验模型')
  await expect(page.locator('#model selectedcontent img')).toHaveAttribute('src',/icon_openai/)
  await expect(page.locator('#datasource selectedcontent')).toHaveText('请选择数据源')
  await page.locator('#collapse').click()
  await expect(page.locator('#expand')).toBeVisible()
  await page.locator('#expand').click()
  await page.locator('#settings-toggle').click()
  await page.locator('#theme').selectOption('auto')
  await page.emulateMedia({colorScheme:'dark'})
  await expect(page.locator('html')).toHaveAttribute('data-mode','dark')
  await page.locator('#font').selectOption('18')
  await expect(page.locator('html')).toHaveCSS('font-size','18px')
  await page.locator('#close-settings').click()
  await page.getByRole('combobox',{name:'数据源',exact:true}).selectOption('7')
  await expect(page.locator('#datasource selectedcontent img')).toHaveAttribute('src',/icon_mysql/)
  await page.getByLabel('本轮模型').selectOption('30')
  const send = page.getByRole('button',{name:'发送',exact:true})
  await expect(send).toBeDisabled()
  await page.getByLabel('问题',{exact:true}).fill('查询测试产线')
  await expect(send).toBeEnabled()
  await send.click()
  await expect(page.getByRole('cell',{name:'7',exact:true})).toBeVisible()
  await expect(page.locator('.user-bubble')).toHaveText('查询测试产线')
  await expect(page.locator('.fb-actions time')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  await expect(page.locator('.fb-actions time')).toHaveCSS('font-size','13.5px')
  const steps = page.locator('.execution-steps')
  await expect(steps).toHaveJSProperty('open',false)
  await expect(steps).toBeHidden()
  await expect(page.locator('.answer-time + [aria-label="执行详情"]')).toBeVisible()
  await page.getByRole('button',{name:'执行详情'}).click()
  const dialog = page.getByRole('dialog',{name:'执行详情'})
  await expect(dialog.getByText('匹配术语 · 0 个术语')).toBeVisible()
  const logSteps = dialog.locator('section > details:not(.trace-stage)')
  await expect(logSteps.locator('.step-name')).toHaveText([
    '问题补全','提取关键词','匹配报表 · 0 份报表',
    '匹配术语 · 0 个术语','匹配 SQL 示例 · 0 条示例','匹配数据表',
    '生成 SQL','匹配数据表','生成 SQL','执行 SQL','生成图表结构',
  ])
  if (process.env.MES_LAYOUT_CAPTURE) await dialog.screenshot({path:'output/execution.png'})
  const completion = logSteps.filter({hasText:'问题补全'})
  await completion.locator('summary').click()
  await expect(completion.locator('small')).toHaveText(['系统提示词','输入','模型推理','模型输出'])
  const firstSql = logSteps.nth(6)
  await expect(firstSql.getByRole('img',{name:'失败'})).toHaveCSS('background-image',/icon_error\.svg/)
  await expect(completion.getByRole('img',{name:'完成'})).toHaveCSS('background-image',/gou_icon\.svg/)
  await expect(dialog.locator('.execution-stats strong')).toHaveText(['12,345','3.20 s'])
  await expect(completion.getByRole('img',{name:'完成'})).toHaveText('✓')
  await expect(completion.locator('summary')).toContainText('12,345 tokens2.34 s')
  await firstSql.locator('summary').click()
  await expect(firstSql.locator('small')).toHaveText(['系统提示词','上下文回复','输入','模型推理','模型输出'])
  await expect(firstSql.getByText('核对工单字段')).toBeVisible()
  await logSteps.nth(7).locator('summary').click()
  await expect(dialog.getByText('补查加入：维修处理记录')).toBeVisible()
  await logSteps.last().locator('summary').click()
  const originalViewport = page.viewportSize()
  await page.setViewportSize({width:760,height:480})
  const logBody = dialog.locator('.execution-dialog-body')
  await logBody.evaluate(el => { el.scrollTop = 0 })
  const input = firstSql.getByText(/输入结束/)
  await expect(input).toHaveCSS('overflow-y', 'visible')
  const scrollArea = await logBody.boundingBox()
  await page.mouse.move(scrollArea.x + scrollArea.width / 2, scrollArea.y + 40)
  await page.mouse.wheel(0, 10000)
  await expect(dialog.getByText('图表日志末尾')).toBeInViewport()
  await expect(dialog.getByRole('button',{name:'关闭'})).toBeInViewport()
  await dialog.getByText('关闭').click()
  await expect(dialog).toBeHidden()
  await page.setViewportSize(originalViewport)
  await page.getByRole('button',{name:'执行详情'}).click()
  await expect(dialog).toBeVisible()
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
  await page.mouse.click(12, 120)
  await expect(dialog).toBeHidden()
  await expect(page.locator('.usage-bar')).toContainText('消耗 Tokens 12,345耗时 3 s')
  await expect(page.locator('.usage-bar > span')).toHaveText(['消耗 Tokens 12,345','耗时 3 s'])
  await expect(page.locator('.usage-bar')).toBeHidden()
  await expect(page.locator('.result-panel th button')).toHaveText(['产线','数量'])
  await page.getByRole('button',{name:'执行详情'}).click()
  await openMainTable(dialog)
  await dialog.getByRole('button',{name:'查看 SQL'}).click()
  await expect(page.locator('.result-sql:popover-open').getByText('SELECT 7 AS qty',{exact:true})).toBeVisible()
  await page.locator('.result-sql:popover-open').getByRole('button',{name:'关闭'}).click()
  const button = name => page.getByRole('button',{name,exact:true})
  await button('千分位设置').click()
  await page.getByRole('checkbox',{name:'数量'}).check()
  await page.keyboard.press('Escape')
  await dialog.locator('.result-panel th button').filter({hasText:'数量'}).click()
  await expect(dialog.locator('.table-wrap tbody tr').first()).toContainText('1,234')
  await dialog.getByRole('button',{name:'全屏',exact:true}).click()
  await expect(page.locator('.result-full table')).toBeVisible()
  await button('查看 SQL').click()
  await expect(page.locator('.result-sql:popover-open').getByRole('button',{name:'复制 SQL'})).toBeVisible()
  await button('查看 SQL').click()
  await expect(page.locator('.result-sql:popover-open')).toHaveCount(0)
  await button('退出全屏').click()
  await expect(button('表格')).toHaveAttribute('aria-pressed','true')
  await expect(dialog.locator('.result-tools button').first()).toHaveAccessibleName('表格')
  const chartStage = dialog.locator('.trace-stage').filter({hasText:'生成图表'})
  await expect(dialog.locator('.result-panel').first().getByTitle('图表类型')).toHaveCount(0)
  await chartStage.locator(':scope > summary').click()
  await expect(chartStage.locator('canvas').first()).toBeVisible()
  await chartStage.getByTitle('图表类型').click()
  await button('柱状图').click()
  await expect(page.locator('.result-plot canvas').first()).toBeVisible()
  await expect.poll(() => page.locator('.result-plot canvas').first().evaluate(c => c.toDataURL().length)).toBeGreaterThan(8000)
  await expect(page.locator('.result-plot')).toHaveCSS('filter','none')
  await expect(chartStage.getByTitle('图表类型')).toHaveCSS('color','rgb(28, 186, 144)')
  await button('显示标签').click()
  await expect(button('隐藏标签')).toBeVisible()
  await chartStage.getByRole('button',{name:'导出',exact:true}).click()
  const savedImage = page.waitForEvent('download')
  await button('导出图片').click()
  expect((await savedImage).suggestedFilename()).toBe('测试统计.png')
  await chartStage.getByRole('button',{name:'表格',exact:true}).click()
  await dialog.getByRole('button',{name:'关闭'}).click()
  await expect(dialog).toBeHidden()
  await page.getByLabel('本轮模型').selectOption('')
  await page.emulateMedia({colorScheme:'light'})
  const composerInput = page.getByLabel('问题',{exact:true})
  await expect(page.getByText('SHIFT + ENTER 换行')).toBeVisible()
  await composerInput.fill('继续查询')
  await composerInput.press('ArrowLeft')
  await composerInput.press('ArrowLeft')
  await composerInput.press('Control+Shift')
  await expect(composerInput).toHaveValue('继续查询')
  await composerInput.press('Shift+Enter')
  await expect(composerInput).toHaveValue('继续\n查询')
  await composerInput.dispatchEvent('keydown',{key:'Enter',isComposing:true})
  expect(payloads).toHaveLength(1)
  await composerInput.press('Enter')
  await expect(page.getByText('ORA-00937: not a single-group group function')).toBeVisible()
  await expect(page.getByText('ORA-00937: not a single-group group function')).toHaveClass('error')
  await expect(steps.last()).toHaveJSProperty('open',false)
  await expect(steps.first()).toBeHidden()
  await expect(page.locator('.turn').first().locator('.answer-view table')).toBeVisible()
  await expect(page.getByText(/原因分析|处理建议/)).toHaveCount(0)
  expect(payloads).toEqual([
    {chat_id:'901',trace_steps:true,question:'查询测试产线',custom_model:'30'},
    {chat_id:'901',trace_steps:true,question:'继续\n查询'},
  ])
  await page.getByRole('button',{name:'待补充的历史会话',exact:true}).click()
  await expect(page.getByText('需要补充信息：请提供产线编号。')).toHaveClass('error')
  await expect(steps).toHaveJSProperty('open',false)
  await expect(page.locator('.fb-actions')).toHaveCount(1)
  await expect(page.getByText(/原因分析|处理建议/)).toHaveCount(0)
})

test('长日志分批输出时保留阅读位置、折叠选择和气泡边界', async ({page}) => {
  await page.setViewportSize({width: 1536, height: 828})
  await page.addInitScript(() => {
    sessionStorage.setItem('mesbot.session', 'fixture-token')
    const fetch = window.fetch.bind(window)
    window.fetch = (path, options) => {
      if (path !== '/api/v1/mes/chat/question') return fetch(path, options)
      const stream = new ReadableStream({
        start(controller) {
          window.emitStep = (phase, reasoning) => {
            const send = event => controller.enqueue(new TextEncoder().encode('data:'+JSON.stringify(event)+'\n\n'))
            send({type:'execution-step', id:'step', record_id:'902', operate:'GENERATE_CHART', phase, reasoning})
            if (phase === 'done') {
              send({type:'sql-data'})
              send({type:'finish'})
              controller.close()
            }
          }
          controller.enqueue(new TextEncoder().encode('data:'+JSON.stringify({type:'execution-step',id:'first',record_id:'902',operate:'GENERATE_SQL',phase:'done',total_tokens:42,duration:1.25})+'\n\n'))
          window.emitStep('start')
        },
      })
      return Promise.resolve(new Response(stream,{headers:{'Content-Type':'text/event-stream'}}))
    }
  })
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    const data = {
      '/user/info': {account:'admin'},
      '/chat/default-model': {id:'40',name:'测试模型',supplier:7},
      '/datasource/list': [{id:'7',name:'测试产线',type:'mysql'}],
      '/chat/start': {id:'901',datasource:'7',brief:'长日志'},
      '/chat/record/902/data': {fields:['qty'],data:Array.from({length:23},(_,qty)=>({qty}))},
    }
    return route.fulfill({json:{code:0,data:data[path] ?? []}})
  })
  await page.goto('/')
  await page.locator('#datasource').selectOption('7')
  const question = page.locator('#question')
  await question.fill('上周各工序不良数量统计')
  await question.press('Control+Enter')
  await expect(page.locator('#stop')).toBeVisible()
  await expect(question).toHaveCSS('outline-style','none')
  await expect(page.locator('.usage-bar')).toContainText('Tokens 42')
  await page.getByRole('button',{name:'执行详情'}).click()
  const live = page.locator('.execution-dialog')
  await expect(live.getByRole('img',{name:'执行中'})).toBeVisible()
  await expect(live.getByText('42 tokens')).toBeVisible()
  const clock = live.locator('.execution-stats strong').last()
  await expect(clock).not.toHaveText(await clock.textContent())
  await expect(page.locator('.usage-bar')).toHaveText(/耗时 \d+ s/)
  await live.getByText('关闭').click()
  await expect(live).toBeHidden()
  await page.evaluate(() => {
    for (let i=0; i<150; i++) window.emitStep('delta','步骤 '+i+'\n')
  })
  const log = page.locator('.trace-content pre:visible')
  await expect(log).toContainText('步骤 149')
  expect(await log.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
  const checkBounds = async () => {
    const gap = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect()
      return [box('.turn').top - box('.user-bubble').bottom,
        box('.execution-steps:not([hidden]), .answer-view').top - box('.turn').top,
        box('.composer-footer').top - box('#chat-scroll').bottom]
    })
    expect(Math.min(...gap)).toBeGreaterThanOrEqual(-1)
  }
  await checkBounds()
  if (process.env.MES_LAYOUT_CAPTURE) await page.screenshot({path:'output/trace-layout.png'})
  await log.evaluate(node => node.scrollTop = 0)
  await page.evaluate(() => window.emitStep('delta','补充说明'))
  await expect(log).toContainText('补充说明')
  expect(await log.evaluate(node => node.scrollTop)).toBe(0)
  await page.locator('.execution-steps > summary').click()
  await page.evaluate(() => window.emitStep('done'))
  await expect(page.locator('.table-wrap tbody tr')).toHaveCount(23)
  await expect(page.locator('.execution-steps')).not.toHaveAttribute('open','')
  await expect(page.locator('.fb-actions')).toBeInViewport()
  await checkBounds()
  if (process.env.MES_LAYOUT_CAPTURE) {
    await page.locator('#chat-scroll').evaluate(node => node.scrollTop = node.scrollHeight)
    await page.screenshot({path:'output/table-layout.png'})
  }
})

test('消息独立滚动，输入框始终贴底且不遮挡长回答末行', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session', 'fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1'.length)
    const data = {
      '/chat/list': [{id: '11', brief: '长回答'}],
      '/user/info': {account: 'admin'},
      '/chat/default-model': null,
      '/chat/11/with_data': {id: '11', records: [{id:'12', question:'查看工单',
        analysis: '工单记录\n'.repeat(100) + '最后一行', finish:true}]},
    }
    return route.fulfill({json:{code:0, data:data[path] ?? []}})
  })
  await page.goto('/')
  await page.getByRole('button', {name:'长回答',exact:true}).click()
  await expect(page.locator('.turn p').last()).toContainText('最后一行')
  for (const size of [{width:1536,height:828},{width:1280,height:720},{width:700,height:540}]) {
    await page.setViewportSize(size)
    for (const fraction of [0, 0.5, 1]) {
      const gaps = await page.locator('#chat-scroll').evaluate((scroll, ratio) => {
        scroll.scrollTop = (scroll.scrollHeight - scroll.clientHeight) * ratio
        const footer = document.querySelector('.composer-footer').getBoundingClientRect()
        return [innerHeight - footer.bottom, footer.top - scroll.getBoundingClientRect().bottom]
      }, fraction)
      for (const gap of gaps) expect(Math.abs(gap)).toBeLessThanOrEqual(1)
    }
    const geometry = await page.evaluate(() => {
      const scroll = document.querySelector('#chat-scroll')
      scroll.scrollTop = scroll.scrollHeight
      const rect = selector => document.querySelector(selector).getBoundingClientRect()
      return {
        hasOverflow: scroll.scrollTop > 0,
        contentGap: rect('.composer-footer').top - rect('.turn').bottom,
        bottomGap: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
        composerGap: innerHeight - rect('#composer').bottom,
      }
    })
    expect(geometry.hasOverflow).toBe(true)
    expect(Math.abs(geometry.bottomGap)).toBeLessThanOrEqual(1)
    expect(geometry.contentGap).toBeGreaterThan(0)
    expect(geometry.composerGap).toBeGreaterThanOrEqual(0)
  }
})

test('多选会话置顶、取消置顶、删除确认及失败重试', async ({page}) => {
  const chats = ['甲','乙','丙'].map((brief,i) => ({id:String(11+i),brief}))
  const removed = []
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    const reply = data => route.fulfill({json:{code:0,data}})
    if (path === '/chat/list') return reply(chats)
    if (path === '/chat/11/with_data') return reply({...chats[0],records:[]})
    if (route.request().method() === 'DELETE') {
      removed.push(path)
      if (path === '/chat/12' && removed.length <= 2) return route.fulfill({status:500,json:{code:500}})
      return reply('deleted')
    }
    return reply(path === '/user/info' ? {account:'admin',id:'1',isAdmin:true} : [])
  })
  await page.goto('/')
  const select = async () => {
    const rows = page.locator('#history .history-row')
    await expect(page.locator('#select-start')).toBeVisible()
    const tops = () => rows.evaluateAll(items => items.map(item => item.getBoundingClientRect().top))
    await expect(page.locator('#select-start')).toBeEnabled()
    await expect(rows.first()).toBeVisible()
    const before = await tops()
    await page.locator('#select-start').click()
    await expect(page.locator('#select-header')).toBeVisible()
    await expect(page.locator('#new')).toBeHidden()
    expect(await tops()).toEqual(before)
    await expect(page.locator('#select-delete')).toBeDisabled()
    for (const name of ['甲','乙']) await page.getByRole('checkbox',{name,exact:true}).click()
    await expect(page.locator('#select-count')).toContainText('2')
  }
  await select()
  await page.locator('#select-pin').click()
  await page.reload()
  await expect(page.locator('.history-group').first().locator('h3')).toHaveText('置顶')
  await select()
  await expect(page.locator('#select-pin')).toHaveText('取消置顶')
  await page.locator('#select-pin').click()
  await page.getByRole('button',{name:'甲',exact:true}).click()
  await expect(page.locator('#title')).toHaveText('甲')
  await select()
  await page.locator('#select-delete').click()
  await expect(page.locator('#chat-delete-name')).toContainText('2')
  await page.keyboard.press('Escape')
  await expect(page.locator('#chat-delete')).toBeHidden()
  expect(removed).toHaveLength(0)
  await page.locator('#select-delete').click()
  await page.locator('.chat-delete-confirm').click()
  await expect(page.locator('#select-count')).toContainText('1')
  await expect(page.getByRole('checkbox',{name:'乙'})).toBeChecked()
  await expect(page.locator('#title')).toHaveText('生产问数')
  await page.locator('#select-delete').click()
  await page.locator('.chat-delete-confirm').click()
  await expect(page.locator('.history-title')).toHaveText(['丙'])
  expect(removed).toEqual(['/chat/11','/chat/12','/chat/12'])
})

test('会话菜单重命名、取消删除和确认删除', async ({page}) => {
  const chat = {id:'11', brief:'原始会话'}
  let deletes = 0
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    const reply = data => route.fulfill({json:{code:0,data}})
    if (path === '/chat/list') return reply([chat])
    if (path === '/chat/11/with_data') return reply({...chat,records:[]})
    if (path === '/chat/rename') {
      chat.brief = route.request().postDataJSON().brief
      return reply(chat.brief)
    }
    if (path === '/chat/11' && route.request().method() === 'DELETE') {
      deletes++
      return reply('deleted')
    }
    return reply(path === '/user/info' ? {account:'admin',id:'1',isAdmin:true} : [])
  })
  await page.goto('/')
  await page.getByRole('button',{name:'原始会话',exact:true}).click()
  await page.getByRole('button',{name:'会话操作：原始会话'}).click()
  await page.getByRole('button',{name:'重命名',exact:true}).click()
  const editor = page.locator('.history-row').getByRole('textbox')
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue('原始会话')
  await editor.fill('放弃修改')
  await editor.press('Escape')
  await expect(page.locator('#title')).toHaveText('原始会话')
  await page.getByRole('button',{name:'会话操作：原始会话'}).click()
  await page.getByRole('button',{name:'重命名',exact:true}).click()
  await editor.fill('新名称')
  await editor.press('Enter')
  await expect(page.locator('#title')).toHaveText('新名称')
  const menu = page.getByRole('button',{name:'会话操作：新名称'})
  const confirmation = page.getByRole('dialog',{name:'删除后，对话将不可恢复'})
  const cancel = confirmation.getByRole('button',{name:'取消',exact:true})
  async function openConfirmation() {
    await menu.click()
    await page.getByRole('button',{name:'删除',exact:true}).click()
    await expect(confirmation).toBeVisible()
    await expect(cancel).toBeFocused()
  }
  await openConfirmation()
  await expect(confirmation).toHaveAccessibleDescription('确认删除「新名称」。已提交的反馈、问答快照和附件仍会保留，删除后无法在会话中修改。')
  await expect(confirmation.locator('strong')).toHaveText('新名称')
  await expect(confirmation.getByRole('button')).toHaveCount(2)
  expect(await confirmation.evaluate(el => getComputedStyle(el, '::backdrop').backdropFilter)).toBe('blur(5px)')
  await cancel.click()
  await expect(confirmation).toBeHidden()
  await expect(menu).toBeFocused()
  await openConfirmation()
  await cancel.press('Escape')
  await expect(confirmation).toBeHidden()
  await openConfirmation()
  await confirmation.click({position:{x:8,y:8}})
  await expect(confirmation).toBeVisible()
  await page.mouse.click(8,8)
  await expect(confirmation).toBeHidden()
  await expect(menu).toBeFocused()
  await expect(page.locator('#title')).toHaveText('新名称')
  expect(deletes).toBe(0)
  await openConfirmation()
  await confirmation.getByRole('button',{name:'删除',exact:true}).click()
  await expect(page.locator('#history .history-row')).toHaveCount(0)
  await expect(page.locator('#title')).toHaveText('生产问数')
  expect(deletes).toBe(1)
})

test('历史按最近活动分组，置顶在刷新后保留，搜索只查会话标题', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session', 'fixture-token'))
  const now = new Date(2026, 11, 15, 12)
  await page.clock.setFixedTime(now)
  const daysAgo = days => {
    const date = new Date(now)
    date.setDate(date.getDate() - days)
    return date.toISOString()
  }
  const chats = [
    {id:'1', brief:'产线良率', create_time:daysAgo(40), latest_record_time:daysAgo(0)},
    {id:'2', brief:'工单进度', create_time:daysAgo(1)},
    {id:'3', brief:'周维修统计', create_time:daysAgo(7)},
    {id:'4', brief:'上月维修记录', create_time:daysAgo(30)},
    {id:'5', brief:'历史产量', create_time:null},
    {id:'6', brief:'十一月工时', create_time:daysAgo(31)},
    {id:'7', brief:'十一月产量', create_time:daysAgo(40)},
    {id:'8', brief:'十月工时', create_time:daysAgo(50)},
    {id:'9', brief:'近期报表', create_time:daysAgo(8)},
  ]
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    const reply = data => route.fulfill({json:{code:0,data}})
    if (path === '/user/info') return reply({id:'7',oid:'2',account:'tester'})
    if (path === '/chat/list') return reply(chats)
    if (path === '/chat/3/with_data') {
      return reply({...chats[2],records:[{id:'12',question:'仅在消息中的关键字'}]})
    }
    return reply([])
  })
  await page.goto('/')
  const nav = page.getByRole('navigation',{name:'会话历史'})
  await expect(nav.getByRole('heading')).toHaveText(['项目','最近','今天','昨天','7 天内','30 天内','2026-11','2026-10','日期未知'])
  const recent = nav.getByRole('button',{name:'最近',exact:true})
  await recent.click()
  await expect(nav.locator('.recent-list')).toBeHidden()
  await expect(nav.locator('.project-toggle')).toBeVisible()
  await recent.click()
  await expect(nav.locator('.recent-list')).toBeVisible()
  await expect(nav.locator('.history-title')).toHaveText([
    '产线良率','工单进度','周维修统计','近期报表','上月维修记录','十一月工时','十一月产量','十月工时','历史产量',
  ])
  await nav.getByRole('button',{name:'会话操作：周维修统计'}).click()
  await page.getByRole('button',{name:'置顶',exact:true}).click()
  await expect(nav.getByRole('heading').first()).toHaveText('置顶')
  await page.reload()
  await expect(nav.locator('.history-group').first()).toContainText('周维修统计')
  await nav.getByRole('button',{name:'会话操作：周维修统计'}).click()
  await page.getByRole('button',{name:'取消置顶',exact:true}).click()
  await expect(nav.getByRole('heading',{name:'7 天内'})).toBeVisible()

  await page.getByRole('button',{name:'收起会话侧栏'}).click()
  await expect(page.locator('.sidebar-slot')).toHaveCSS('width', '0px')
  const shortcuts = page.getByRole('group',{name:'会话快捷操作'})
  await expect(shortcuts.getByRole('button')).toHaveCount(3)
  await shortcuts.getByRole('button',{name:'搜索会话'}).click()
  const search = page.getByRole('dialog',{name:'搜索会话'})
  const query = search.getByRole('searchbox')
  await expect(query).toBeFocused()
  await query.fill('维修')
  await expect(search.locator('#chat-search-results button')).toHaveCount(2)
  await query.fill('周维修')
  await query.press('Enter')
  await expect(search).toBeHidden()
  await expect(page.locator('#title')).toHaveText('周维修统计')
  await shortcuts.getByRole('button',{name:'搜索会话'}).click()
  await query.fill('仅在消息中的关键字')
  await expect(search.getByText('没有匹配的会话标题。')).toBeVisible()
  await query.press('Escape')
  await expect(search).toBeHidden()
  await shortcuts.getByRole('button',{name:'新建会话'}).click()
  await expect(page.locator('#title')).toHaveText('生产问数')
  await expect(page.getByLabel('问题',{exact:true})).toBeFocused()
  await shortcuts.getByRole('button',{name:'展开会话侧栏'}).click()
  await expect(nav).toBeVisible()
  await page.setViewportSize({width:390,height:740})
  await nav.getByRole('button',{name:'周维修统计',exact:true}).click()
  await expect(shortcuts).toBeVisible()
  await expect(page.locator('#title')).toHaveText('周维修统计')
})

test('知识库切换四个管理页，参数配置使用独立入口', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  let oid = '1'
  const spaces = [{id:'1',name:'空间甲'}, {id:'2',name:'空间乙'}]
  await page.route('**/api/v1/**', route => {
    const req = route.request()
    const path = new URL(req.url()).pathname.split('/api/v1')[1]
    if (req.method() === 'PUT' && /^\/user\/ws\/[12]$/.test(path)) oid = path.at(-1)
    const data = path === '/user/info' ? {account:'admin',id:'1',isAdmin:true,oid} :
      path === '/user/ws' ? spaces : []
    return route.fulfill({json:{code:0,data}})
  })
  await page.route(url => url.pathname === '/management', route => route.fulfill({
    contentType:'text/html',body:'<!doctype html><p>workspace-' + oid + '</p>'
  }))
  await page.goto('/')
  const toggle = page.locator('#space-toggle')
  const frame = page.locator('#admin-frame')
  async function switchSpace(src) {
    const next = spaces.find(space => space.id !== oid)
    await expect(toggle).toBeVisible()
    await expect(frame).toHaveAttribute('src',src)
    const box = await toggle.boundingBox()
    expect((await frame.boundingBox()).y).toBe(0)
    expect(box.y).toBe(0)
    await toggle.click()
    await page.locator('#space-list').getByText(next.name).click()
    await expect(toggle).toHaveText(next.name)
    await expect(frame).toHaveAttribute('src',src)
    await expect(page.frameLocator('#admin-frame').locator('p')).toHaveText('workspace-' + next.id)
  }
  await page.locator('#ds-tab').click()
  await switchSpace('/management#/ds/index')
  const knowledge = page.getByRole('button',{name:'知识库',exact:true})
  await knowledge.click()
  await expect(knowledge).toHaveAttribute('aria-pressed','true')
  const nav=page.getByRole('navigation',{name:'知识库',exact:true})
  await expect(nav).toHaveText('')
  for (const [label,path] of [['报表示例','reports'],['业务规则','rules'],['术语配置','professional'],['SQL 示例库','training']]) {
    const button = nav.getByRole('button',{name:label,exact:true})
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed','true')
    await expect(button).toHaveAttribute('data-tip',label)
    const entry = '/management'
    await switchSpace(entry+'#/set/'+path)
  }
  const parameters = page.getByRole('button',{name:'参数配置',exact:true})
  await parameters.click()
  await expect(parameters).toHaveAttribute('aria-pressed','true')
  await expect(knowledge).toHaveAttribute('aria-pressed','false')
  await expect(nav).toBeHidden()
  await expect(toggle).toBeHidden()
  await expect(page.locator('#admin-frame')).toHaveAttribute('src','/management#/system/setting/parameter')
})
test('知识库搜索框紧邻标题，工具栏避开顶部空间切换器', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
  }))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.split('/api/v1')[1]
    const data = path === '/user/info' ? {id:1,account:'admin',oid:1,language:'zh-CN',weight:2,isAdmin:true}
      : path === '/user/ws' ? [{id:1,name:'默认工作空间'}]
      : path.includes('/page/') ? {current_page:1,total_count:0,data:[]} : []
    return route.fulfill({json:{code:0,data}})
  })
  await page.goto('/?view=report-examples')
  const frame = page.frameLocator('#admin-frame')
  for (const [key,selector] of [['reports','.report-examples'],['terms','.professional'],['examples','.training:not(.report-examples)']]) {
    if (key !== 'reports') await page.locator('#knowledge-nav [data-page="'+key+'"]').click()
    const heading = frame.locator(selector + ' .knowledge-heading')
    await expect(heading).toBeVisible()
    for (const width of [1280,1536]) {
      await page.setViewportSize({width,height:800})
      const toggle = await page.locator('#space-toggle').boundingBox()
      const title = await heading.locator('.page-title').boundingBox()
      const input = await heading.locator('input').boundingBox()
      expect(input.x).toBeGreaterThan(title.x + title.width)
      expect(input.x + input.width).toBeLessThan(toggle.x)
      const actions = await frame.locator('.tool-left .tool-row').boundingBox()
      expect(actions.x).toBeGreaterThan(toggle.x + toggle.width)
      if (process.env.MES_LAYOUT_CAPTURE) await page.screenshot({
        path:'output/mes-client/'+key+'-'+width+'.png',clip:{x:0,y:0,width,height:170}
      })
    }
  }
})

test('术语与 SQL 示例表头固定、横条可见且筛选覆盖分页', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
  }))
  await page.setViewportSize({width:1100,height:640})
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url())
    const path = url.pathname.split('/api/v1')[1]
    let data = []
    if (path === '/user/info') data = {id:1,account:'admin',oid:1,language:'zh-CN',weight:2,isAdmin:true}
    if (path === '/user/ws') data = [{id:1,name:'默认工作空间'}]
    if (path === '/datasource/list') data = [{id:3,name:'MySQL',type:'mysql'}]
    if (path.includes('/page/')) {
      const rows = Array.from({length:10},(_,i)=>({
        id:i+1, word:'术语'+i, other_words:[], question:'问题'+i, description:'多行内容'.repeat(55),
        specific_ds:true,datasource_names:['MySQL'],datasource_name:'MySQL',datasource:3,
        enabled:false,create_time:1700000000000
      }))
      data = {current_page:Number(path.split('/').at(-2)),total_count:20,data:rows}
    }
    return route.fulfill({json:{code:0,data}})
  })
  await page.goto('/?view=report-examples')
  const frame = page.frameLocator('#admin-frame')
  await expect(frame.locator('.report-examples .ed-table')).toBeVisible()
  for (const [key,api] of [['terms','terminology'],['examples','data-training']]) {
    await page.locator('#knowledge-nav [data-page="'+key+'"]').click()
    const table = frame.locator(key==='terms'?'.professional .ed-table':'.training:not(.report-examples) .ed-table').first()
    const body = table.locator('.ed-table__body-wrapper .ed-scrollbar__wrap').first()
    const source = table.getByRole('button',{name:'筛选数据源'})
    const bar = table.locator('.ed-scrollbar__bar.is-horizontal').first()
    await expect(source).toBeInViewport()
    await expect(bar).toBeInViewport()
    const top = (await source.boundingBox()).y
    await body.hover()
    await page.mouse.wheel(0,440)
    await expect.poll(()=>body.evaluate(el=>el.scrollTop)).toBeGreaterThan(0)
    await expect(source).toBeInViewport()
    expect((await source.boundingBox()).y).toBeCloseTo(top,0)
    await expect(bar).toBeInViewport()
    const request = (path,query) => page.waitForRequest(req => {
      const url = new URL(req.url())
      return url.pathname.endsWith('/'+api+'/page/'+path+'/10') &&
        Object.entries(query).every(([k,v])=>url.searchParams.get(k)===v)
    })
    const second = request(2,{})
    await frame.locator('.ed-pagination .btn-next').click()
    await second
    await source.click()
    const filtered = request(1,{ds_list:'3'})
    await frame.locator('.filter-options:visible').getByText('MySQL').click()
    await filtered
    await page.keyboard.press('Escape')
    const combined = request(1,{ds_list:'3',enabled:'false'})
    await table.getByRole('button',{name:'筛选状态'}).click()
    await frame.locator('.filter-options:visible').getByText('已关闭',{exact:true}).click()
    await combined
  }
})

test('报表示例沿用 SQL 示例库的弹窗导入、编辑和分页搜索', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
  }))
  let uploaded = 0
  let sample = {id:'1',datasource:'42',datasource_name:'测试数据源',REPORT_NAME:'过站维修统计',
    REPORT_ID:'100001', enabled:false, REPORT_SQL:'SELECT 1', DETAIL_SQL:'SELECT 2',
    REPORT_TYPE_NAME:'QC', BUSINESS_CATEGORY:'维修、品质', REPORT_SQL_NOTE:'输入时间', DETAIL_SQL_NOTE:'补充统计',
    health:{tables:['SAJET.T_MAIN','SAJET.T_DETAIL'],status:'abnormal',code:'missing_table',issues:[{code:'missing_table',part:'DETAIL_SQL',table:'SAJET.T_DETAIL'}]}}
  let saves = 0
  let failOnce = true
  const inspections = []
  const filteredInspections = []
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname.split('/api/v1')[1]
    let data=[]
    if(path === '/user/info') data={id:1,account:'admin',oid:1,language:'zh-CN',weight:2}
    if(path === '/datasource/list') data=[{id:'42',name:'测试数据源',type:'oracle'},{id:'43',name:'第二数据源',type:'oracle'}]
    if(path === '/mes/reports/uploadExcel'){
      expect(route.request().headers()['content-type']).toContain('multipart/form-data; boundary=')
      expect(route.request().postData()).toContain('name="file"')
      if (failOnce) {
        failOnce = false
        return route.fulfill({status:400,json:'报表的生效数据源不存在'})
      }
      uploaded++
      data={created:1,updated:0,success_count:1,failed_count:0}
    }
    if(path === '/mes/reports/template') return route.fulfill({
      contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',body:'template'
    })
    if (path === '/mes/reports/1/checkDependencies') {
      inspections.push(path)
      data = {...sample.health, checked_at:'2026-12-09T08:36:30Z'}
    }
    if (path === '/mes/reports/checkDependencies') {
      filteredInspections.push(Object.fromEntries(url.searchParams))
      data = {count:1}
    }
    if(path === '/mes/reports') {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON()
        expect(body.datasource).toBe('42')
        expect(body.payload).not.toHaveProperty('health')
        sample = {...sample,...body.payload}
        saves++
      }
    }
    if (path === '/mes/reports/tables') {
      expect(url.searchParams.get('with_counts')).toBe('true')
      expect(url.searchParams.has('table_name')).toBe(false)
      const sources = url.searchParams.getAll('ds_list')
      if (sources.length) {
        expect(url.searchParams.get('enabled')).toBe('false')
        expect(url.searchParams.get('health')).toBe('abnormal')
      }
      data = [
        {name:'SAJET.T_DETAIL',count:3}, {name:'SAJET.T_MAIN',count:12},
        {name:'SAJET.T_MAIN_2',count:1}, {name:'SAJET.T_OTHER',count:3},
      ].filter((_,i) => !sources.length || sources.includes(i < 2 ? '42' : '43'))
    }
    if(path.startsWith('/mes/reports/page/')) {
      const health = url.searchParams.get('health')
      const enabled = url.searchParams.get('enabled')
      const sources = url.searchParams.getAll('ds_list')
      const terms = url.searchParams.getAll('table_name')
      const accepted = !terms.length || sample.health.tables.some(name =>
        terms.includes(name) !== (url.searchParams.get('exclude_tables') === 'true'))
      const dataRows = accepted && uploaded && !url.searchParams.get('keyword') && (!health || health === sample.health.status)
        && (!enabled || enabled === String(sample.enabled)) && (!sources.length || sources.includes(sample.datasource))
        ? [sample] : []
      data={current_page:1,total_count:dataRows.length,data:dataRows,categories:{original:['QC'],business:['维修','品质']}}
    }
    await route.fulfill({json:{code:0,data}})
  })
  const shell = await page.goto('/?view=report-examples')
  expect(shell.headers()['cache-control']).toContain('no-store')
  const frame = page.frameLocator('#admin-frame')
  await expect(frame.locator('.report-examples')).toBeVisible()
  const bulk = frame.getByRole('button',{name:'检测所有报表',exact:true})
  await expect(frame.locator('th').filter({hasText:'依赖检测'}).locator('.health-refresh')).toHaveCount(1)
  await expect(bulk).toHaveText('')
  await expect(frame.getByPlaceholder('全部状态')).toHaveCount(0)
  await expect(frame.getByPlaceholder('全部分类')).toHaveCount(0)
  await frame.getByRole('button',{name:'批量导入',exact:true}).click()
  const importer = frame.getByRole('dialog',{name:'批量导入',exact:true})
  await expect(importer).toBeVisible()
  const download = page.waitForEvent('download')
  await importer.getByRole('button',{name:'下载模板'}).click()
  expect((await download).suggestedFilename()).toBe('报表示例.xlsx')
  const file = process.env.MES_REPORT_WORKBOOK || {
    name:'测试报表.xlsx', mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from('fixture')
  }
  await importer.locator('input[type=file]').setInputFiles(file)
  const submit = importer.getByRole('button',{name:'导入',exact:true})
  await submit.click()
  const failure = frame.getByRole('dialog',{name:'数据导入失败'})
  await expect(failure.getByText('报表的生效数据源不存在')).toBeVisible()
  await failure.getByRole('button',{name:'继续导入'}).click()
  await importer.locator('input[type=file]').setInputFiles(file)
  await submit.click()
  await frame.getByRole('dialog',{name:'数据导入完成'}).getByRole('button',{name:'取消',exact:true}).click()
  const row = frame.getByRole('row').filter({hasText:sample.REPORT_NAME})
  await expect(row).toBeVisible()
  await expect(row.getByRole('switch')).toHaveAttribute('aria-checked','false')
  await expect(row.getByText('维修、品质',{exact:true})).toBeVisible()
  for(const [title,option,key] of [['原始分类','QC','original'],['业务分类','品质','business']]){
    await frame.getByRole('button',{name:'筛选'+title}).click()
    const filteredRequest=page.waitForRequest(req=>req.url().includes('/mes/reports/page/')&&new URL(req.url()).searchParams.get(key)===option)
    await frame.locator('.filter-options:visible').getByText(option,{exact:true}).click()
    await filteredRequest
    await frame.locator('.filter-options:visible').getByText('全部'+title,{exact:true}).click()
    await page.keyboard.press('Escape')
  }
  await expect(row.getByText('表不可访问或未找到',{exact:true})).toHaveCSS('color', 'rgb(180, 35, 24)')
  await expect(row.locator('.tables-list')).toHaveText('SAJET.T_MAIN, SAJET.T_DETAIL')
  const tables = frame.getByRole('button', {name:'筛选相关表'})
  const panel = frame.locator('.tables-filter:visible')
  const scroll = frame.locator('.report-examples .ed-table .ed-scrollbar__bar.is-horizontal').first()
  await expect(scroll).toBeVisible()
  await expect(scroll).toBeInViewport()
  const body = frame.locator('.report-examples .ed-table__body-wrapper .ed-scrollbar__wrap').first()
  await body.evaluate(el => { el.scrollLeft = el.scrollWidth })
  await expect.poll(() => body.evaluate(el => el.scrollLeft)).toBeGreaterThan(0)
  await tables.click()
  const counts = panel.locator('.table-count')
  const sortCounts = panel.locator('.sort-count')
  await expect(counts).toHaveText(['3','12','1','3'])
  await sortCounts.click()
  await expect(counts).toHaveText(['12','3','3','1'])
  await sortCounts.click()
  await expect(counts).toHaveText(['1','3','3','12'])
  await expect(panel.locator('.table-name')).toHaveText(['SAJET.T_MAIN_2','SAJET.T_DETAIL','SAJET.T_OTHER','SAJET.T_MAIN'])
  await sortCounts.click()
  await expect(counts).toHaveText(['3','12','1','3'])
  await expect(panel.locator('.options input:checked')).toHaveCount(4)
  await panel.getByPlaceholder('搜索表名').fill('other')
  await expect(panel.locator('.options label')).toHaveCount(1)
  await panel.getByText('确定',{exact:true}).click()
  await expect(row).toHaveCount(0)
  await tables.click()
  await expect(panel.locator('.options input:checked')).toHaveCount(1)
  await panel.locator('.all').click()
  await expect(panel.locator('.options input:checked')).toHaveCount(4)
  await panel.getByText('文本筛选',{exact:true}).click()
  await panel.locator('.rule input').first().fill('main')
  await panel.getByText('添加条件',{exact:true}).click()
  await panel.locator('.rule select').last().selectOption('excludes')
  await panel.locator('.rule input').last().fill('_2')
  await expect(panel.locator('.table-name')).toHaveText('SAJET.T_MAIN')
  await panel.getByText('确定',{exact:true}).click()
  await expect(row).toBeVisible()
  await tables.click()
  await panel.getByText('重置',{exact:true}).click()
  await expect(tables).not.toHaveClass(/active/)
  await row.getByRole('button',{name:'检测此报表',exact:true}).click()
  await expect.poll(() => inspections).toEqual(['/mes/reports/1/checkDependencies'])
  await row.getByRole('button',{name:'表不可访问或未找到'}).click()
  await expect(frame.locator('.ed-popover').getByText('SAJET.T_DETAIL', {exact:false})).toBeVisible()
  const healthFilter = frame.getByRole('button', {name:'筛选依赖检测'})
  await healthFilter.click()
  await frame.getByRole('menuitem', {name:'正常', exact:true}).click()
  await expect(row).toHaveCount(0)
  await healthFilter.click()
  await frame.getByRole('menuitem', {name:'异常', exact:true}).click()
  await expect(row).toBeVisible()
  const enabledFilter = frame.getByRole('button',{name:'筛选状态',exact:true})
  await enabledFilter.click()
  await frame.getByRole('menuitem',{name:'已启用',exact:true}).click()
  await expect(row).toHaveCount(0)
  await enabledFilter.click()
  await frame.getByRole('menuitem',{name:'已关闭',exact:true}).click()
  await frame.getByRole('button',{name:'筛选数据源',exact:true}).click()
  const pickSources = async (name, ids) => {
    const loaded = page.waitForRequest(req => req.url().includes('/mes/reports/page/') &&
      new URL(req.url()).searchParams.getAll('ds_list').join() === ids.join())
    await frame.getByText(name,{exact:true}).filter({visible:true}).last().click()
    await loaded
  }
  await pickSources('第二数据源',['43'])
  await expect(row).toHaveCount(0)
  await pickSources('测试数据源',['43','42'])
  await expect(row).toBeVisible()
  await page.keyboard.press('Escape')
  await tables.click()
  await expect(counts).toHaveCount(4)
  await panel.getByPlaceholder('搜索表名').fill('other')
  await panel.getByText('确定',{exact:true}).click()
  await expect(row).toHaveCount(0)
  await frame.getByRole('button',{name:'筛选数据源',exact:true}).click()
  await pickSources('全部数据源',[])
  await pickSources('测试数据源',['42'])
  await page.keyboard.press('Escape')
  await expect(tables).not.toHaveClass(/active/)
  await tables.click()
  await expect(counts).toHaveText(['3','12'])
  await panel.getByText('取消',{exact:true}).click()
  await bulk.click()
  await expect.poll(() => filteredInspections).toEqual([{health:'abnormal',enabled:'false',ds_list:'42'}])
  await expect(frame.getByText('已处理 1 条匹配报表',{exact:true})).toBeVisible()
  expect(uploaded).toBe(1)
  await row.getByRole('button',{name:'编辑',exact:true}).click()
  const editor = frame.getByRole('dialog',{name:'编辑报表示例'})
  await expect(editor.getByLabel('主查询 SQL',{exact:true})).toHaveValue('SELECT 1')
  await expect(editor.getByLabel('明细查询 SQL',{exact:true})).toHaveValue('SELECT 2')
  await expect(editor.getByLabel('主查询补充说明',{exact:true})).toHaveValue('输入时间')
  await editor.getByLabel('明细查询补充说明',{exact:true}).fill('按筛选范围汇总')
  const masterDetail = editor.getByRole('switch',{name:/主从报表/})
  await expect(masterDetail).not.toBeChecked()
  await masterDetail.locator('..').locator('.ed-switch__core').click()
  await expect(masterDetail).toHaveAttribute('aria-checked','true')
  await editor.getByLabel('涉及的数据表',{exact:true}).fill('SAJET.T_DETAIL')
  await editor.getByLabel('报表名称',{exact:true}).fill('修改过的名称')
  await editor.getByRole('button',{name:'保存',exact:true}).click()
  await expect(frame.getByText('修改过的名称',{exact:true})).toBeVisible()
  expect(saves).toBe(1)
  expect(sample.MASTER_DETAIL).toBe('Y')
  expect(sample.DETAIL_SQL_NOTE).toBe('按筛选范围汇总')
  await frame.getByPlaceholder('搜索名称、编号或描述').fill('没有的报表')
  await frame.getByPlaceholder('搜索名称、编号或描述').press('Enter')
  await expect(frame.getByText('修改过的名称',{exact:true})).toHaveCount(0)
})

test('所有表可筛选、编辑、移除，未找到的表可选中导入', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
  }))
  const source = {id:'42',name:'检测数据源',type:'oracle',type_name:'Oracle',num:'3/3',
    configuration:JSON.stringify({host:'fixture',port:1521,username:'fixture',database:'test',
      dbSchema:'FIXTURE',mode:'service_name'})}
  let tables = [
    {id:'100',ds_id:'42',table_name:'REPAIR',custom_comment:'维修记录',checked:true},
    {id:'101',ds_id:'42',table_name:'PROCESS',checked:true},
    {id:'102',ds_id:'42',table_name:'DISABLED',checked:false},
  ]
  let checkedTable
  let imported
  const missingFields = Array.from({length:16}, (_, index) => 'COL_' + (index + 1))
  const savedStates = []
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url())
    const path = url.pathname.split('/api/v1')[1]
    let data = []
    if (path === '/user/info') data = {id:1,account:'admin',oid:1,language:'zh-CN',weight:2}
    if (path === '/datasource/list') data = [source]
    if (path === '/datasource/get/42') data = source
    if (path === '/datasource/tableList/42') data = tables
    if (path === '/datasource/editTable') {
      const {id, checked} = route.request().postDataJSON()
      savedStates.push({id, checked})
      tables = tables.map(table => table.id === id ? {...table, checked} : table)
    }
    if (path === '/datasource/getTables/42') data = ['REPAIR','PROCESS','DISABLED'].map(tableName => ({tableName}))
    if (path === '/mes/datasource/previewRemarkWorkbook') data = [
      {name:'ABSENT',row:2,comment:'历史工单',fields:{WORK_ORDER:'工单编号'}},
      {name:'SKIPPED',row:3,comment:'',fields:{}},
    ]
    if (path === '/datasource/chooseTables/42') {
      imported = route.request().postDataJSON()
      tables = [...tables,{id:'103',ds_id:'42',table_name:'ABSENT',custom_comment:'历史工单',checked:false}]
      data = {import_result:{tables:1,fields:0,missing_fields:[
        'ABSENT.WORK_ORDER', ...missingFields.map(field => 'SCHEMA.REPAIR.' + field),
      ]}}
    }
    if (path === '/mes/datasource/42/tables/101') {
      expect(route.request().method()).toBe('DELETE')
      tables = tables.filter(table => table.id !== '101')
      data = null
    }
    if (path === '/datasource/fieldList/42/100') data = [
      {id:'200',field_name:'ID',field_type:'NUMBER',checked:true},
      {id:'201',field_name:'REPAIR_TIME',field_type:'DATE',checked:true},
    ]
    if (path === '/datasource/previewData/42') data = {data:[]}
    if (path === '/mes/datasource/42/structureStatus') {
      if (route.request().method() === 'POST') checkedTable = url.searchParams.get('table_id')
      data = {tables: {
        101:{status:'normal',code:'normal',fields:{}},
        ...(checkedTable && {100:{status:'abnormal',code:'field_issue',fields:{
          200:{status:'normal',code:'normal'},201:{status:'abnormal',code:'missing_field'},
        }}}),
        102:{status:'abnormal',code:'missing_table',fields:{}},
      }}
    }
    return route.fulfill({json:{code:0,data}})
  })
  await page.goto('/')
  await page.locator('#ds-tab').click()
  const frame = page.frameLocator('#admin-frame')
  await frame.getByText(source.name,{exact:true}).click()
  const overview = frame.getByRole('region',{name:'所有表'})
  const allTables = frame.getByRole('button',{name:'所有表',exact:true})
  const tableSearch = frame.locator('.side-list').getByPlaceholder('搜索',{exact:true})
  await expect(overview.getByText('维修记录',{exact:true})).toBeVisible()
  await expect(allTables).toHaveAttribute('aria-current','page')
  const overviewEntry = await allTables.boundingBox()
  const tableSearchBox = await tableSearch.boundingBox()
  expect(overviewEntry.y + overviewEntry.height).toBeLessThan(tableSearchBox.y)
  const row = name => overview.getByRole('row').filter({has:frame.getByText(name,{exact:true})})
  await expect(row('DISABLED').getByText('DISABLED',{exact:true})).toHaveClass(/inactive/)
  const enabledSwitch = row('PROCESS').getByRole('switch')
  await expect(enabledSwitch).toBeChecked()
  await enabledSwitch.press('Space')
  await expect(enabledSwitch).not.toBeChecked()
  await enabledSwitch.press('Space')
  await expect(enabledSwitch).toBeChecked()
  expect(savedStates).toEqual([{id:'101',checked:false},{id:'101',checked:true}])
  await expect(row('PROCESS').getByText('PROCESS',{exact:true})).toHaveCSS('color', 'rgb(31, 35, 41)')
  await expect(row('PROCESS').getByText('正常',{exact:true})).toHaveCSS('color', 'rgb(31, 35, 41)')
  await expect(row('PROCESS').getByRole('button',{name:'编辑'})).toHaveCSS('color', 'rgb(31, 35, 41)')
  const selectOption = async (select, label) => {
    await select.press('ArrowDown')
    const options = frame.locator('#' + await select.getAttribute('aria-controls'))
    await options.getByRole('option',{name:label,exact:true}).click()
  }
  const filterColumn = async (name, label) => {
    await overview.getByRole('button',{name,exact:true}).click()
    await frame.getByRole('menuitem',{name:label,exact:true}).click()
  }
  await filterColumn('筛选状态','已关闭')
  await expect(row('REPAIR')).toHaveCount(0)
  await filterColumn('筛选状态','全部状态')
  await filterColumn('检测状态','异常')
  await expect(row('REPAIR')).toHaveCount(0)
  await expect(row('DISABLED')).toBeVisible()
  await filterColumn('检测状态','全部检测状态')
  await row('REPAIR').getByRole('button',{name:'编辑',exact:true}).click()
  await expect(allTables).not.toHaveAttribute('aria-current','page')
  const tableName = frame.locator('.side-list').getByText('REPAIR',{exact:true})
  await expect(tableName).toHaveClass(/pending/)
  await frame.getByRole('button',{name:'检测此表',exact:true}).click()
  await expect(frame.getByText('字段缺失',{exact:true})).toHaveCSS('color','rgb(180, 35, 24)')
  await expect(tableName).toHaveCSS('color','rgb(180, 35, 24)')
  await expect(frame.locator('.side-list').getByText('字段结构异常',{exact:true})).toHaveCount(0)
  expect(checkedTable).toBe('100')
  await expect(frame.locator('.info-table').getByText('正常',{exact:true})).toHaveCSS('color','rgb(8, 123, 97)')
  await frame.locator('.side-list').getByRole('combobox',{name:'结构检测'}).press('ArrowDown')
  const tableFilter = frame.locator('.side-list').getByRole('combobox',{name:'结构检测'})
  await frame.locator('#' + await tableFilter.getAttribute('aria-controls')).getByRole('option',{name:'异常',exact:true}).click()
  await expect(frame.locator('.side-list').getByText('PROCESS',{exact:true})).toHaveCount(0)
  const fieldFilter = frame.locator('.info-table').getByRole('combobox',{name:'结构检测'})
  await fieldFilter.press('ArrowDown')
  const fieldOptions = frame.locator('#' + await fieldFilter.getAttribute('aria-controls'))
  await fieldOptions.getByRole('option',{name:'异常',exact:true}).click()
  await expect(frame.getByRole('cell',{name:'ID',exact:true})).toHaveCount(0)
  await expect(frame.getByRole('cell',{name:'REPAIR_TIME',exact:true})).toBeVisible()
  await selectOption(tableFilter,'全部检测状态')
  await allTables.click()
  await expect(allTables).toHaveAttribute('aria-current','page')
  await row('PROCESS').getByRole('button',{name:'删除',exact:true}).click()
  await frame.getByRole('dialog').getByRole('button',{name:'删除',exact:true}).click()
  await expect(row('PROCESS')).toHaveCount(0)
  await frame.getByRole('button',{name:'选择数据表',exact:true}).click()
  const workbookButton = frame.getByRole('button',{name:'点击选择文件',exact:true})
  const fileInput = frame.locator('input[type="file"][accept=".xlsx"]')
  await expect(fileInput).toBeHidden()
  const chooser = page.waitForEvent('filechooser')
  await workbookButton.click()
  const workbookFile = {
    name:'remarks.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:Buffer.from('workbook fixture'),
  }
  await (await chooser).setFiles(workbookFile)
  const filename = frame.getByText('remarks.xlsx',{exact:true})
  const matched = frame.getByText('匹配 0 / 2 张表',{exact:true})
  await expect(filename).toBeVisible()
  await expect(matched).toBeVisible()
  expect((await filename.boundingBox()).y).toBeLessThan((await matched.boundingBox()).y)
  await frame.getByRole('button',{name:'清除文件筛选',exact:true}).click()
  await expect(filename).toHaveCount(0)
  await fileInput.setInputFiles(workbookFile)
  const unavailable = frame.getByRole('group',{name:'未找到的表',exact:true})
  const absent = unavailable.getByRole('checkbox',{name:/ABSENT/})
  const skipped = unavailable.getByRole('checkbox',{name:/SKIPPED/})
  const selectAll = unavailable.getByRole('checkbox',{name:'全选',exact:true})
  const selectAllLabel = unavailable.locator('label').filter({hasText:'全选'})
  await expect(absent).not.toBeChecked()
  await selectAllLabel.click()
  await expect(absent).toBeChecked()
  await expect(skipped).toBeChecked()
  await expect(selectAll).toBeChecked()
  await selectAllLabel.click()
  await expect(absent).not.toBeChecked()
  await expect(skipped).not.toBeChecked()
  await unavailable.locator('label').filter({hasText:'ABSENT'}).click()
  await expect(selectAll).toHaveJSProperty('indeterminate', true)
  await frame.getByRole('button',{name:'保存选表并导入备注',exact:true}).click()
  await expect(frame.getByText(/已写入 1 条表备注/)).toBeVisible()
  const missingFieldBox = frame.getByRole('textbox',{name:'未找到的字段',exact:true})
  await expect(missingFieldBox).toHaveValue(
    ['ABSENT：','WORK_ORDER','','SCHEMA.REPAIR：',...missingFields].join('\n')
  )
  await expect(missingFieldBox).toHaveJSProperty('readOnly', true)
  expect(await missingFieldBox.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
  expect(imported).toContainEqual({table_name:'ABSENT',table_comment:'',allow_unavailable:true,
    notes:{comment:'历史工单',fields:{WORK_ORDER:'工单编号'}}})
  expect(imported.some(item => item.table_name === 'SKIPPED')).toBe(false)
  await frame.getByRole('button',{name:'确定',exact:true}).click()
  await expect(row('ABSENT').getByText('ABSENT',{exact:true})).toHaveClass(/inactive/)
})

test('历史结果保留原始字段取值、中文标题和导出路径', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1'.length)
    if (path === '/chat/record/12/excel/export/11')
      return route.fulfill({contentType:'application/octet-stream',body:'fixture'})
    const data = {
      '/chat/list': [{id:'11',brief:'历史统计'}],
      '/user/info': {account:'admin'},
      '/chat/default-model': null,
      '/chat/11/with_data': {id:'11',records:[{id:'12',question:'查询测试产品',finish:true,
        total_tokens:321,duration:12.34,sql:'SELECT a, b, c',
        chart:JSON.stringify({title:'产品统计',type:'table',columns:[
          {name:'产量',value:'b'},{name:'编号',value:'a'}]}),
        data:JSON.stringify({data:[{a:'00123',b:0,c:'<img src=x>'}]})}]},
    }
    return route.fulfill({json:{code:0,data:data[path] ?? []}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'历史统计',exact:true}).click()
  await expect(page.locator('.usage-bar')).toContainText('Tokens 321耗时 12 s')
  await expect(page.locator('.answer-view').getByTitle('图表类型')).toHaveCount(0)
  await expect(page.locator('.result-panel th')).toHaveText(['编号','产量','c'])
  await expect(page.locator('.result-panel td')).toHaveText(['00123','0','<img src=x>'])
  await expect(page.locator('.result-panel img')).toHaveCount(0)
  const cells = page.locator('.result-panel td')
  await cells.first().click()
  await cells.nth(1).click({modifiers:['Shift']})
  await expect(page.locator('td.picked')).toHaveCount(2)
  expect(await page.locator('.result-panel table').evaluate(table => {
    const clipboardData = new DataTransfer()
    table.dispatchEvent(new ClipboardEvent('copy',{clipboardData}))
    return clipboardData.getData('text/plain')
  })).toBe('00123\t0')
  await expect(page.getByTitle('添加到仪表板')).toHaveCount(0)
  await page.getByTitle('导出',{exact:true}).click()
  const file = page.waitForEvent('download')
  await page.getByText('导出 Excel').click()
  expect((await file).suggestedFilename()).toBe('产品统计.xlsx')
})

test('饼图保留原色，切换表格仅高亮工具图标', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1'.length)
    const data = {
      '/chat/list': [{id:'11',brief:'占比测试'}],
      '/user/info': {account:'admin'},
      '/chat/default-model': null,
      '/chat/11/with_data': {id:'11',records:[{id:'12',question:'测试占比',finish:true,
        chart:{title:'分组占比',type:'pie',axis:{series:{value:'category',name:'分组'},y:{value:'qty',name:'数量'}}},
        data:{data:['A','B','C','D'].map((category,i)=>({category,qty:i+1}))}}]},
    }
    return route.fulfill({json:{code:0,data:data[path] ?? []}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'占比测试',exact:true}).click()
  const main = page.locator('.answer-view')
  await main.getByTitle('图表类型').click()
  await main.getByRole('button',{name:'饼图',exact:true}).click()
  await expect(main.locator('canvas').first()).toBeVisible()
  await main.getByTitle('表格',{exact:true}).click()
  await expect(main.getByRole('table')).toBeVisible()
  await page.getByRole('button',{name:'执行详情'}).click()
  await openMainTable(page.locator('.execution-dialog'))
  const plot = page.locator('.execution-dialog .result-plot')
  const chartStage = page.locator('.execution-dialog .trace-stage').filter({hasText:'生成图表'})
  await expect(page.locator('.execution-dialog .result-tools button').first()).toHaveAccessibleName('表格')
  await expect(page.locator('.execution-dialog').getByRole('table',{name:'分组占比 · 4 行'})).toBeVisible()
  await expect(plot).toHaveCount(0)
  await chartStage.locator(':scope > summary').click()
  await chartStage.getByRole('button',{name:'图表类型',exact:true}).click()
  await chartStage.getByRole('button',{name:'饼图',exact:true}).click()
  await expect(plot).toHaveCSS('filter','none')
  await expect.poll(() => plot.locator('canvas').first().evaluate(canvas => {
    const {width,height} = canvas
    const pixels = canvas.getContext('2d').getImageData(0,0,width,height).data
    const colors = new Map()
    for (let i=0; i<pixels.length; i+=16) {
      const [r,g,b,alpha] = pixels.subarray(i,i+4)
      if (alpha < 250 || Math.max(r,g,b)-Math.min(r,g,b) < 35) continue
      const key = r*65536 + g*256 + b
      colors.set(key,(colors.get(key)||0)+1)
    }
    return [...colors.values()].filter(n => n>100).length
  })).toBeGreaterThanOrEqual(3)
  if (process.env.MES_LAYOUT_CAPTURE) {
    // The renderer animates sectors on the canvas. Capture after the pixels stabilize.
    const canvas = plot.locator('canvas').first()
    let previous
    await expect.poll(async () => {
      const current = await canvas.evaluate(el => el.toDataURL())
      const stable = previous === current
      previous = current
      return stable
    }).toBe(true)
    await chartStage.locator('.result-panel').screenshot({path:'output/color-pie.png'})
  }
  const table = chartStage.getByRole('button',{name:'表格',exact:true})
  await table.click()
  await expect(table).toHaveCSS('color','rgb(28, 186, 144)')
  await expect(page.locator('.result-panel th').first()).toHaveCSS('background-color','rgb(234, 234, 236)')
})
test('主表限行展示总数、统计与超时，历史不猜测总量', async ({page}) => {
  const reports = [
    {reached:true,shown:2,total:12,metrics:true,statistics:{n_sn:'9',n_process:'3',avg_minutes:'2.45',max_minutes:'8'}},
    {reached:true,shown:2,total:2},
    {reached:true,shown:2,reason:'timeout'},
    {notice:'无法可靠展开当前查询的明细，仅展示主表。'},
    {shown:2,summary:false},
  ]
  const records = reports.map((r,i)=>({id:String(501+i),question:'记录',finish:true,
    data:{fields:['sn'],data:Array.from({length:i===3?1000:2},(_,j)=>({sn:String(j)})),report:{version:1,...r}}}))
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    const results = {'/user/info':{account:'tester'},'/chat/list':[{id:'500',brief:'限行历史'}],
      '/chat/500/with_data':{id:'500',records}}
    return route.fulfill({json:{code:0,data:results[path] ?? []}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'限行历史',exact:true}).click()
  const summaries = page.locator('.report-summary')
  await expect(summaries.first()).toContainText('共匹配 12 行')
  await expect(summaries.first()).toContainText('另有 10 行未展示')
  await expect(summaries.first()).toContainText('平均耗时 2.45 分钟')
  await expect(summaries.nth(1)).toContainText('已全部展示')
  await expect(summaries.nth(2)).toContainText('总数查询超时')
  await expect(summaries.nth(3)).toContainText('未保存总数')
  await expect(summaries.nth(4)).toBeHidden()
  await expect(page.getByText(/前两行分别为|无法可靠展开/)).toHaveCount(0)
})

test('明细显示形状和原列名，合计核对、截断和回退分别展示', async ({page}) => {
  const report = {version:1,aggregate:true,count:2,count_key:"total",truncated:false,
    sql:'SELECT detail_field FROM detail_source',
    columns:[{value:'d0',name:'编号',raw:'ID'},{value:'d1',name:'工序名称',raw:'PROCESS_NAME'}],
    groups:[{title:'记录',start:0,end:1},{title:'工序',start:1,end:2}],
    rows:[['0001','<b>值</b>'],['0002',null]]}
  const records = [report,{...report,truncated:true},{version:1,notice:'明细未能加载'}].map((item,i) => ({
    id:String(301+i),question:'统计',sql:'SELECT COUNT(*) FROM detail_source',finish:true,data:{fields:['total'],data:i === 0 ? [{total:1},{total:1}] : [{total:2}],report:item},
    chart:{type:'table',schema_version:1,columns:[{value:'total',name:'总次数'}]},
  }))
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    const results = {'/user/info':{account:'tester'},'/chat/list':[{id:'300',brief:'统计明细历史'}],
      '/chat/300/with_data':{id:'300',records}}
    return route.fulfill({json:{code:0,data:results[path] ?? []}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'统计明细历史',exact:true}).click()
  const turns = page.locator('.turn')
  const first = turns.first()
  await expect(first.locator('.report-summary')).toContainText('主表各组计数合计 2，最高为 1（2 组并列）')
  await expect(first.locator('.report-details')).toHaveCount(0)
  await expect(first.locator('.result-tools button')).toHaveCount(4)
  await first.getByRole('button',{name:/切换为详/}).click()
  await expect(first.locator('.answer-view')).not.toContainText('按原筛选条件')
  await expect(first.locator('th')).toHaveText(['记录 · 编号','工序 · 工序名称'])
  await first.getByRole('button',{name:'全屏'}).click()
  await page.locator('.result-full .density-switch').click()
  await expect(page.locator('.result-full th')).toHaveText(['总次数'])
  await page.getByRole('button',{name:'退出全屏'}).click()
  await first.locator('xpath=following-sibling::*[1]').getByRole('button',{name:'执行详情'}).click()
  const drawer = page.locator('.execution-dialog')
  const queryGroup = drawer.locator('.trace-stage').filter({has:page.locator('.main-result')})
  if (!await queryGroup.evaluate(el=>el.open)) await queryGroup.locator(':scope > summary').click()
  await expect(drawer.locator('.main-result')).toHaveJSProperty('open',false)
  await drawer.locator('.main-result > summary').click()
  const rawGroup = drawer.locator('.trace-stage').filter({has:page.locator('.report-details')})
  if (!await rawGroup.evaluate(el=>el.open)) await rawGroup.locator(':scope > summary').click()
  await expect(drawer.locator('.detail-results:not(.main-result)')).toHaveJSProperty('open',true)
  const panel = drawer.locator('.report-details')
  await expect(panel).toContainText('明细行数与统计合计一致')
  await expect(panel.locator('details')).toHaveCount(3)
  await expect(panel.locator('details[open]')).toHaveCount(0)
  await panel.getByText(/全部关联字段/).click()
  await expect(panel.locator('tbody tr').first().locator('td')).toHaveText(['0001','<b>值</b>'])
  await expect(panel.locator('b')).toHaveCount(0)
  await expect(panel.locator('.result-shape')).toHaveText('2 行 × 2 列')
  const main = drawer.locator('.result-panel').first()
  const col = main.locator('th').first()
  await col.hover()
  const hint = main.getByRole('tooltip')
  await expect(hint).toContainText('总次数')
  await expect(hint).toContainText('TOTAL')
  const bounds = await hint.boundingBox()
  expect(bounds.y + bounds.height).toBeLessThan((await col.boundingBox()).y)
  await main.getByRole('button',{name:'切换为英文表头'}).click()
  await expect(col).toHaveText('TOTAL')
  const outside = drawer.locator('header strong')
  for (const [name,selector] of [['导出','.result-options'],['千分位设置','.result-options'],['查看 SQL','.result-sql']]) {
    const trigger = main.getByRole('button',{name,exact:true})
    const popup = main.locator(selector+':visible')
    await trigger.click()
    await expect(popup).toHaveCount(1)
    await trigger.click()
    await expect(popup).toHaveCount(0)
    await trigger.click()
    await outside.click()
    await expect(popup).toHaveCount(0)
  }
  await panel.locator('th').first().hover()
  await expect(panel.getByRole('tooltip')).toContainText('ID')
  await panel.getByRole('button',{name:'切换为英文表头'}).click()
  await expect(panel.locator('th')).toHaveText(['ID','PROCESS_NAME'])
  await panel.getByRole('button',{name:'切换为中文表头'}).click()
  await expect(panel.locator('th')).toHaveText(['记录 · 编号','工序 · 工序名称'])
  await panel.getByRole('button',{name:'查看 SQL'}).click()
  await expect(page.locator('.result-sql:popover-open pre')).toHaveText(report.sql)
  await page.locator('.result-sql:popover-open').getByRole('button',{name:'关闭'}).click()
  await expect(panel.locator('summary').first()).toHaveCSS('font-weight','400')
  await panel.getByText(/关联表 · 工序/).click()
  await expect(panel.locator('details').last().locator('th')).toHaveText(['工序名称'])
  await drawer.getByRole('button',{name:'关闭'}).click()
  await turns.nth(1).locator('xpath=following-sibling::*[1]').getByRole('button',{name:'执行详情'}).click()
  await expect(panel).toContainText('已截断')
  await expect(panel).not.toContainText('合计一致')
  await drawer.getByRole('button',{name:'关闭'}).click()
  await expect(turns.last().locator('.density-switch')).toBeDisabled()
  await turns.last().locator('xpath=following-sibling::*[1]').getByRole('button',{name:'执行详情'}).click()
  await expect(drawer.getByText('明细未能加载',{exact:true})).toHaveCount(1)
  await expect(drawer.locator('.detail-results:not(.main-result)')).toHaveCount(0)
  await expect(turns.last().locator('.result-panel td')).toHaveText('2')
})

test('新旧工序表头按历史快照显示，仅有 SQL 时展示来源标识', async ({page}) => {
  const fields = ['current_process_name','next_process_name']
  const data = {fields,data:[{current_process_name:'A',next_process_name:'B'}]}
  const records = ['preset','preset_roles'].map((mode,i) => ({
    id:String(201+i),question:'工序对照',finish:true,data,sql:'SELECT 1',
    execution_mode:'preset',execution_meta:{preset:{mode}},
    chart:{schema_version:1,type:'table',columns:fields.map((value,j) => i ?
      {value,name:['当前工序名称','下一工序名称'][j],source:'role_join',origin:'SYS_PROCESS.PROCESS_NAME',
        via:['G_SN_STATUS.PROCESS_ID','G_SN_STATUS.NEXT_PROCESS'][j]} :
      {value,name:['工序名称','工序名称 (2)'][j],source:'field_comment'})},
  }))
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    const results = {'/user/info':{account:'tester'},'/chat/list':[{id:'200',brief:'工序对照历史'}],
      '/chat/200/with_data':{id:'200',records}}
    return route.fulfill({json:{code:0,data:results[path] ?? []}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'工序对照历史',exact:true}).click()
  await expect(page.locator('.result-panel th')).toHaveText(['工序名称','工序名称 (2)','当前工序名称','下一工序名称'])
  await expect(page.locator('.result-panel td')).toHaveText(['A','B','A','B'])
  await expect(page.locator('.result-panel th button').last()).toHaveAttribute('aria-description', /关联字段 · G_SN_STATUS\.NEXT_PROCESS/)
})

test('检索知识原文切换定位报表术语和数据表并原位返回', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
  }))
  await page.setViewportSize({width:1280,height:640})
  const source = {id:'42',name:'检测数据源',type:'oracle',type_name:'Oracle',num:'1/1',
    configuration:JSON.stringify({dbSchema:'FIXTURE',mode:'service_name'})}
  const reports = Array.from({length:11},(_,i)=>({报表:'产出统计'+i,编号:'00'+i,命中:'关键词',查询:['REPORT_SQL'],关联表:['FIXTURE.REPAIR']}))
  const terms = [{words:['良率','首次良率'],description:'历史公式'}]
  const tables = '# Table: FIXTURE.REPAIR, 维修记录\n[\n(ID:NUMBER, 编号)\n]\n'
  const steps = [['MATCH_REPORT',reports],['FILTER_TERMS',terms],['CHOOSE_TABLE',tables]].map(([operate,result],i)=>({
    id:String(i+1),record_id:'902',trace_version:2,stage:'knowledge',step_index:i+1,operate,
    status:'success',finish_time:'now',duration:.12,preset_details:{result},
    ...(i===2?{table_count:1}:{match_count:result.length})
  }))
  const meta = {execution_mode:'preset',execution_status:'success',total_tokens:41,duration:1}
  const data = {fields:['qty'],data:[{qty:17}],report:{version:1}}
  let logs=0
  await page.route('**/api/v1/**',route=>{
    const url = new URL(route.request().url())
    const path = url.pathname.slice(7)
    const responses = {
      '/user/info':{id:1,account:'admin',oid:1,language:'zh-CN',weight:2,isAdmin:true},
      '/user/ws':[{id:1,name:'默认工作空间'}],
      '/datasource/list':[source],'/datasource/get/42':source,
      '/mes/datasource/42/structureStatus':{tables:{}},
      '/datasource/tableList/42':[{id:'100',ds_id:'42',table_name:'REPAIR',custom_comment:'维修记录',checked:true}],
      '/datasource/fieldList/42/100':[{id:'200',field_name:'FIELD_ABC',field_type:'NUMBER',checked:true}],
      '/chat/list':[{id:'901',brief:'知识回查'}],
      '/chat/901/with_data':{id:'901',datasource:'42',records:[{...meta,id:'902',question:'知识回查',finish:true,data}]},
      '/chat/record/902/usage':meta,'/chat/record/902/data':data,
      '/chat/record/902/log':{...meta,steps}
    }
    if (path.endsWith('/902/log')) logs++
    if (path.includes('/page/')) {
      let rows=[]
      if(url.searchParams.get('ds_list')==='42') {
        if(url.searchParams.get('keyword')==='005') rows=[{id:'8',datasource:'42',REPORT_ID:'005',REPORT_NAME:'当前报表',REPORT_SQL:'SELECT 1',enabled:true}]
        if(url.searchParams.get('word')==='良率') rows=[{id:'12',word:'首次良率',description:'当前公式',other_words:['良率'],specific_ds:true,datasource_ids:[42],datasource_names:['检测数据源'],enabled:true}]
      }
      responses[path]={data:rows,total_count:rows.length,current_page:1}
    }
    return route.fulfill({json:{code:0,data:responses[path]??[]}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'知识回查',exact:true}).click()
  await page.getByRole('button',{name:'执行详情'}).click()
  const drawer=page.locator('.execution-dialog')
  await drawer.locator('.trace-stage > summary').first().click()
  const body=drawer.locator('.execution-dialog-body')
  const frame=page.frameLocator('#admin-frame')
  const button=name=>drawer.getByRole('button',{name,exact:true})
  const groups=drawer.locator('[data-step-id]')
  for (const [index,[tab,expected]] of [['报表','当前报表'],['术语','当前公式'],['数据表','FIELD_ABC']].entries()) {
    const group=groups.nth(index)
    await group.locator(':scope > summary').click()
    const field=group.locator('[data-field="result"]')
    await field.locator('summary').click()
    await expect(field.locator('pre')).toBeVisible()
    await field.getByRole('button',{name:'切换为表格'}).click()
    await expect(field.locator('pre')).toBeHidden()
    if (!index) {
      await button('切换为文本').click()
      await expect(field.locator('pre')).toContainText('REPORT_SQL')
      await button('切换为表格').click()
      await expect(button('产出统计10')).toBeVisible()
      await button('产出统计5').click()
      await expect(field.getByRole('button',{name:/复制|下一页|上一页/})).toHaveCount(0)
    }
    const go=field.locator('button[aria-label^="定位"]').nth(index ? 0 : 5)
    await go.scrollIntoViewIfNeeded()
    if (tab==='报表') {
      await body.evaluate(el=>{el.scrollTop=120})
      await go.scrollIntoViewIfNeeded()
      expect(await body.evaluate(el=>el.scrollTop)).toBeGreaterThan(0)
      if (process.env.MES_LAYOUT_CAPTURE) await drawer.screenshot({path:'output/trace-knowledge.png'})
    }
    const top=await body.evaluate(el=>el.scrollTop)
    await go.click()
    await expect(frame.getByText(expected,{exact:true}).last()).toBeVisible()
    if (tab==='术语') await page.locator('.return-to-trace').click()
    else await page.locator('#chat-tab').click()
    await expect(drawer).toBeVisible()
    await expect(field.locator('.knowledge-list')).toBeVisible()
    await expect.poll(()=>body.evaluate(el=>el.scrollTop)).toBe(top)
    await expect(button('产出统计5')).toHaveAttribute('aria-expanded','true')
  }
  expect(logs).toBe(1)
})

test('新版步骤跨重试、重放和历史重新打开保持一致，旧对话无日志仍保留结果', async ({page}) => {
  const meta = {execution_mode:'preset',execution_status:'success',execution_route:'standard_query',
    execution_meta:{trace_version:2,retry_count:1,sql_execution_count:2,preset:{mode:'preset_roles',headers:'auto',auto_chart:false}},total_tokens:300,duration:5}
  const steps = ['COMPLETE_QUESTION','MATCH_REPORT','GENERATE_SQL','EXECUTE_SQL','GENERATE_SQL','EXECUTE_SQL'].map((operate,i) => ({
    id:String(9007199254740992n + BigInt(i)),record_id:'902',trace_version:2,step_index:i+1,operate,
    stage:i===0?'understand':i===1?'knowledge':'query',attempt_no:i<2?null:i<4?1:2,
    status:i===3?'failed':'success',error:i===3,error_kind:i===3?'syntax':null,
    match_count:i===1?2:null,row_count:i===5?1:null,finish_time:'now',duration:.5,
    total_tokens:i===2?100:i===4?200:0,
  }))
  const data = {fields:['qty'],data:[{qty:17}],report:{version:1}}
  steps.push({id:'mapping',record_id:'902',trace_version:2,step_index:7,operate:'BUILD_RESULT_SCHEMA',
    stage:'report',status:'success',match_count:1,finish_time:'now',duration:.01,
    preset_details:{result:[{value:'qty',name:'合计数量',source:'custom_comment'}]}})
  const schema = {schema_version:1,type:'table',columns:[{value:'qty',name:'合计数量',source:'role_alias',origin:'T.QTY'}],
    axis:{y:{value:'qty',name:'旧轴名'}}}
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    if (path === '/mes/chat/question') {
      const frames = steps.flatMap(s => [
        {...s,type:'execution-step',phase:'start',status:'running',total_tokens:0},
        {...s,type:'execution-step',phase:s.error?'error':'done'},
      ])
      frames.push(frames.at(-1), frames.at(-2), {type:'sql-data'}, {type:'chart',content:JSON.stringify(schema)}, {type:'finish'})
      return route.fulfill({contentType:'text/event-stream',body:frames.map(e=>'data:'+JSON.stringify(e)+'\n\n').join('')})
    }
    const results = {
      '/user/info':{account:'tester'}, '/chat/default-model':{id:'40',name:'测试模型',supplier:7},
      '/datasource/list':[{id:'7',name:'测试产线',type:'mysql'}],
      '/chat/start':{id:'901',datasource:'7',brief:'测试问数'},
      '/chat/list':[{id:'9007199254740993123',brief:'重新打开记录'}],
      '/chat/9007199254740993123/with_data':{id:'9007199254740993123',records:[
        {...meta,id:'902',question:'测试重试',finish:true,data,chart:schema},
        {id:'905',question:'旧版结果',finish:true,data},
      ]},
      '/chat/record/902/data':data, '/chat/record/902/usage':meta,
      '/chat/record/902/log':{...meta,steps}, '/chat/record/905/log':{steps:[]},
    }
    return route.fulfill({json:{code:0,data:results[path] ?? []}})
  })
  await page.goto('/')
  await page.locator('#datasource').selectOption('7')
  await page.locator('#question').fill('测试重试')
  await page.locator('#question').press('Control+Enter')
  for (const history of [false,true]) {
    if (history) {
      await page.reload()
      await page.getByRole('button',{name:'重新打开记录',exact:true}).click()
    }
    const turn = page.locator('.turn').first()
    await expect(turn.locator('.result-panel td')).toHaveText('17')
    await expect(turn.locator('.result-panel th')).toHaveText('合计数量')
    await expect(turn.locator('.report-summary')).toContainText('合计数量 17')
    await expect(turn.locator('.result-panel th button')).toHaveAttribute('aria-description', /命名依据 · 结果别名/)
    await expect(turn.locator('.result-panel th button')).not.toHaveAttribute('aria-description', /T\.QTY/)
    const summary = turn.locator('.execution-steps > summary')
    await expect(summary).toContainText('已完成 · 修正 1 次')
    await expect(summary).toBeHidden()
    await expect(turn.locator('.report-summary + .answer-view')).toBeVisible()
    await turn.locator('xpath=following-sibling::*[1]').getByRole('button',{name:'执行详情'}).click()
    await expect(turn.locator('.process-stage')).toHaveCount(3)
    await expect(turn.locator('.process-stage').last()).toContainText('第 2 次成功，返回 1 行')
    const query = page.locator('.execution-dialog .trace-stage').filter({hasText:'查询数据'})
    await expect(query).toHaveJSProperty('open',false)
    await query.locator(':scope > summary').click()
    await query.locator('.main-result > summary').click()
    await expect(query.locator('td')).toHaveText('17')
    await expect(query.locator('td')).toBeVisible()
    await expect(turn.locator('.execution-steps')).not.toContainText(/整理报表|整理结果字段|字段映射/)
    await expect(query.locator(':scope > summary')).toContainText('第 2 次成功，返回 1 行')
    const mapping = query.locator('[data-step-id="mapping"]')
    await expect(mapping).toHaveJSProperty('open',false)
    await mapping.locator(':scope > summary').click()
    await expect(mapping.locator('pre')).toHaveText('qty → 合计数量（自定义备注）')
    const dialog = page.getByRole('dialog',{name:'执行详情'})
    const expected = '会话 ID：' + (history ? '9007199254740993123' : '901') + '\n本轮记录 ID：902'
    await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{
      configurable:true, value:{writeText:async text => { window.copiedIds = text }},
    }))
    await dialog.getByRole('button',{name:'复制定位信息'}).click()
    await expect.poll(() => page.evaluate(() => window.copiedIds)).toBe(expected)
    await expect(dialog.locator('.execution-stats strong').first()).toHaveText('300')
    await expect(dialog.locator('.trace-stage')).toHaveCount(3)
    await expect(dialog.locator('.rule-picks')).toHaveCount(0)
    await expect(dialog.locator('[data-step-id]')).toHaveCount(7)
    await dialog.getByText('本轮工作流配置').click()
    await expect(dialog.getByText(/自动生成图表 · 关闭/)).toBeVisible()
    await expect(dialog.getByText(/工作模式 · 预设工作流(?!（旧）)/)).toHaveCount(1)
    const failure = dialog.locator('[data-step-id="9007199254740995"]')
    await failure.locator('summary').click()
    await expect(failure).toContainText('SQL 语法或分组错误')
    if (process.env.MES_LAYOUT_CAPTURE && !history) await page.screenshot({path:'output/trace-v2.png'})
    await expect(dialog.locator('[data-step-id="9007199254740997"]')).toContainText('第 2 次 · 执行 SQL')
    await dialog.getByRole('button',{name:'关闭'}).click()
    await expect(dialog).toHaveCount(0)
  }
  const old = page.locator('.turn').last()
  await old.locator('xpath=following-sibling::*[1]').getByRole('button',{name:'执行详情'}).click()
  await expect(page.locator('.execution-dialog')).toContainText('暂无步骤日志')
  await expect(page.locator('.execution-dialog .result-panel td')).toHaveText('17')
  await expect(old.locator('.result-panel td')).toHaveText('17')
})

for (const stopped of [true, false]) {
  test(stopped ? '停止任务等待后台确认后才显示已停止' : '新版问数断流标记状态待确认', async ({page}) => {
    await page.addInitScript(() => {
      sessionStorage.setItem('mesbot.session','fixture-token')
      const original = window.fetch.bind(window)
      window.fetch = (url, options) => {
        if (url !== '/api/v1/mes/chat/question') return original(url, options)
        const stream = new ReadableStream({
          start(controller) {
            const step = {type:'execution-step',trace_version:2,record_id:'902',id:'1',operate:'GENERATE_SQL',
              stage:'query',status:'running',phase:'start',attempt_no:1}
            controller.enqueue(new TextEncoder().encode('data:'+JSON.stringify(step)+'\n\n'))
            options.signal.addEventListener('abort', () => controller.error(new DOMException('Abort','AbortError')))
            window.disconnectTrace = () => controller.close()
            window.confirmStop = () => {
              controller.enqueue(new TextEncoder().encode('data:{"type":"cancelled"}\n\n'))
              controller.close()
            }
          }
        })
        return Promise.resolve(new Response(stream,{headers:{'Content-Type':'text/event-stream'}}))
      }
    })
    await page.route('**/api/v1/**', route => {
      const path = new URL(route.request().url()).pathname.slice(7)
      const data = {
        '/user/info':{account:'tester'}, '/chat/default-model':{id:'40',name:'测试模型',supplier:7},
        '/datasource/list':[{id:'7',name:'测试产线',type:'mysql'}],
        '/chat/start':{id:'901',datasource:'7',brief:'测试中断'},
      }
      return route.fulfill({json:{code:0,data:data[path] ?? []}})
    })
    await page.goto('/')
    await page.locator('#datasource').selectOption('7')
    await page.locator('#question').fill('测试中断')
    await page.locator('#question').press('Control+Enter')
    const steps = page.locator('.execution-steps')
    await expect(steps.locator('.process-stage')).toContainText('执行中')
    if (stopped) {
      const sent = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/mes/chat/record/902/stop'))
      await page.locator('#stop').click()
      await sent
      await expect(steps.locator(':scope > summary')).toContainText('正在停止')
      await expect(page.locator('#stop')).toBeDisabled()
      await page.evaluate(() => window.confirmStop())
      await expect(page.getByText('任务已停止',{exact:true})).toBeVisible()
    } else await page.evaluate(() => window.disconnectTrace())
    await expect(steps.locator(':scope > summary')).toContainText(stopped ? '已停止' : '连接中断')
    await steps.locator(':scope > summary').click()
    await expect(steps.locator('.process-stage')).toContainText(stopped ? '已停止' : '状态待确认')
  })
}

test('预设任务的三行推理预览、独立折叠和历史关键词', async ({page}) => {
  const step = {type:'execution-step',record_id:'902',id:'99',trace_version:2,
    execution_mode:'preset',stage:'understand',step_type:'model',operate:'EXTRACT_KEYWORDS'}
  const inputs = [{role:'system',content:'测试提示词'},{role:'human',content:'样例输入'}]
  const reasoning = '第一行\n第二行\n第三行\n第四行'
  const preset_details = {inputs,reasoning,output:'["产品","日期"]',keywords:'产品,日期',expanded:'产品,日期,时间'}
  const history = {execution_mode:'preset',execution_meta:{trace_version:2},execution_status:'success',
    steps:[{...step,preset_details,status:'success',finish_time:'now',duration:1}]}
  await page.addInitScript(() => {
    sessionStorage.setItem('mesbot.session','fixture-token')
    const original = window.fetch.bind(window)
    window.fetch = (url, options) => {
      if (url !== '/api/v1/mes/chat/question') return original(url, options)
      const stream = new ReadableStream({start(c) {
        window.traceSend = event => c.enqueue(new TextEncoder().encode('data:'+JSON.stringify(event)+'\n\n'))
        window.traceDone = () => { window.traceSend({type:'finish'}); c.close() }
      }})
      return Promise.resolve(new Response(stream,{headers:{'Content-Type':'text/event-stream'}}))
    }
  })
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    const result = {
      '/user/info':{account:'tester'}, '/chat/default-model':{id:'40',name:'测试模型',supplier:7},
      '/datasource/list':[{id:'7',name:'测试产线',type:'mysql'}],
      '/chat/start':{id:'901',datasource:'7',brief:'测试预览'},
      '/chat/record/902/log':history, '/chat/record/902/usage':{...history,steps:[]},
      '/chat/list':[{id:'901',brief:'测试预览'}],
      '/chat/901/with_data':{id:'901',records:[{id:'902',question:'样例输入',finish:true,...history}]},
    }
    return route.fulfill({json:{code:0,data:result[path] ?? []}})
  })
  await page.goto('/')
  await page.locator('#datasource').selectOption('7')
  await page.locator('#question').fill('样例输入')
  await page.locator('#question').press('Control+Enter')
  await page.waitForFunction(() => !!window.traceSend)
  const send = value => page.evaluate(e => window.traceSend(e), {...step,...value})
  await send({phase:'start',status:'running',preset_details:{inputs}})
  await send({phase:'delta',reasoning})
  const preview = page.locator('.preset-preview')
  await expect(preview).toHaveText('第二行 第三行 第四行')
  await page.getByRole('button',{name:'执行详情'}).click()
  const dialog = page.locator('.execution-dialog')
  const row = dialog.locator('[data-step-id="99"]')
  await row.locator(':scope > summary').click()
  await expect(row.locator('.preset-field[open]')).toHaveCount(0)
  await row.getByText('思考过程',{exact:true}).click()
  await expect(row.getByText(/第一行/)).toBeVisible()
  await send({phase:'delta',reasoning:'\n'+'测试换行'.repeat(200)})
  await expect(preview).toContainText('测试换行')
  expect(await preview.evaluate(el => el.offsetHeight <= 3 * parseFloat(getComputedStyle(el).lineHeight) + 1)).toBe(true)
  await send({phase:'delta',output:'["产品","日期"]'})
  await expect(preview).toHaveCount(0)
  await expect(row.locator('[data-field=reasoning]')).toHaveJSProperty('open',true)
  await send({phase:'done',status:'success',preset_details})
  await page.evaluate(() => window.traceDone())
  await expect(row.getByText('提取的关键词',{exact:true})).toBeVisible()
  await page.reload()
  await page.getByRole('button',{name:'测试预览',exact:true}).click()
  await page.getByRole('button',{name:'执行详情'}).click()
  await dialog.locator('.trace-stage > summary').click()
  await row.locator(':scope > summary').click()
  await expect(row.locator('.preset-field[open]')).toHaveCount(0)
  for (const [label,value] of [['系统提示词','测试提示词'],['输入','样例输入'],['思考过程',reasoning],
    ['模型输出',preset_details.output],['提取的关键词','产品,日期'],['扩展关键词','产品,日期,时间']]) {
    const field = row.locator('.preset-field').filter({has:page.getByText(label,{exact:true})})
    await field.locator('summary').click()
    await expect(field.locator('pre')).toHaveText(value)
  }
  await expect(row.locator('.preset-field[open]')).toHaveCount(6)
  await expect(preview).toHaveCount(0)
})

test('会话每批最多80条，触底才翻页，搜索覆盖尚未加载的标题', async ({page}) => {
  const chats = Array.from({length:163},(_,i)=>({id:String(i+1),brief:'历史'+(i+1)}))
  const pages = []
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url())
    const reply = data => route.fulfill({json:{code:0,data}})
    if (url.pathname.endsWith('/user/info')) return reply({id:1,oid:1})
    if (!url.pathname.endsWith('/chat/list')) return reply([])
    const params = url.searchParams
    const offset = Number(params.get('offset'))
    const limit = Number(params.get('limit'))
    if (params.has('title')) return reply(chats.filter(c=>c.brief.includes(params.get('title'))))
    pages.push([offset,limit])
    return reply(chats.slice(offset,offset+limit))
  })
  await page.goto('/')
  const nav = page.locator('#history')
  const rows = nav.locator('.history-row')
  await expect(rows).toHaveCount(80)
  await page.locator('#search-open').click()
  await page.locator('#chat-search-input').fill('历史163')
  await expect(page.locator('#chat-search-results button')).toHaveText('历史163')
  await page.keyboard.press('Escape')
  await nav.evaluate(n=>n.scrollTop=n.scrollHeight/2)
  expect(pages).toEqual([[0,80]])
  for (const count of [160,163]) {
    await nav.evaluate(n=>n.scrollTop=n.scrollHeight)
    await expect(rows).toHaveCount(count)
  }
  expect(pages).toEqual([[0,80],[80,80],[160,80]])
  await expect(rows.last()).toHaveAttribute('data-chat','163')
})

test('项目文件夹折叠、展开、批量移动与删除保留原会话', async ({page}) => {
  const chats = Array.from({length:7},(_,i)=>({id:String(i+1),brief:'会话'+(i+1)}))
  let folders = [{id:'9',name:'质量测试',chats:chats.slice(0,6).map(c=>c.id)}]
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    const reply = data => route.fulfill({json:{code:0,data}})
    if (path === '/chat/list') {
      const ids = new URL(route.request().url()).searchParams.getAll('ids')
      return reply(chats.filter(c=>ids.length ? ids.includes(c.id) : !folders.some(p=>p.chats.includes(c.id))))
    }
    if (path === '/user/info') return reply({id:1,oid:1})
    if (path !== '/chat/projects') return reply([])
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON()
      if (body.action === 'create') folders.push({id:'10',name:body.name,chats:body.chats})
      if (body.action === 'remove') folders = folders.filter(g=>g.id!==body.id)
    }
    return reply(folders)
  })
  await page.goto('/')
  const project = page.locator('.project').first()
  await expect(page.locator('.project-folders')).toBeHidden()
  await page.locator('.project-toggle').click()
  await expect(project.locator('.project-name')).toHaveText('质量测试')
  const create = project.locator('.project-create')
  await expect(create).toHaveCSS('opacity','0')
  await project.locator('.project-name').hover()
  await expect(create).toHaveCSS('opacity','1')
  await expect(create.locator('use')).toHaveAttribute('href','#icon-chat-new')
  await expect(project.locator('.project-list')).toBeHidden()
  await project.locator('.project-name').click()
  await expect(project.locator('.history-row:visible')).toHaveCount(5)
  await expect(project.locator('.project-more')).toHaveText('展开显示')
  for (const open of [true,false,true]) {
    const heights = await project.evaluate(node => {
      node.querySelector('.project-more').click()
      const [animation] = node.querySelector('.project-extra').getAnimations()
      return animation.effect.getKeyframes().map(frame => parseFloat(frame.height))
    })
    expect(heights[1] > heights[0]).toBe(open)
    await project.locator('.project-extra').evaluate(node => Promise.all(node.getAnimations().map(a=>a.finished)))
    await expect(project.locator('.history-row:visible')).toHaveCount(open ? 6 : 5)
  }
  await expect(project.locator('.project-extra .history-title')).toBeEnabled()
  await expect(project.locator('.project-extra .history-more')).toBeEnabled()
  for (const open of [false,true,false]) {
    const heights = await project.evaluate(node => {
      node.querySelector('.project-name').click()
      const [animation] = node.querySelector('.project-list').getAnimations()
      return animation.effect.getKeyframes().map(frame => parseFloat(frame.height))
    })
    expect(heights[1] > heights[0]).toBe(open)
    await expect(project.locator('.project-list')).toBeVisible({visible:open})
    await project.locator('.project-list').evaluate(node => Promise.all(node.getAnimations().map(a=>a.finished)))
  }
  await expect(page.locator('#history .history-title').filter({hasText:'会话1'})).toHaveCount(1)
  await page.locator('#select-start').click()
  await page.getByRole('checkbox',{name:'会话7'}).click()
  await page.locator('#select-project').click()
  await page.getByLabel('目标项目').selectOption('new')
  await page.getByLabel('项目名称').fill('新项目')
  await page.locator('.project-dialog button[type=submit]').click()
  await expect(page.locator('.project').last()).toContainText('会话7')
  await page.reload()
  await page.locator('.project-toggle').click()
  await page.getByRole('button',{name:'项目操作：新项目'}).click()
  await page.getByRole('button',{name:'删除项目'}).click()
  await expect(page.locator('.project-erase input')).not.toBeChecked()
  await page.locator('.project-dialog button[type=submit]').click()
  await expect(page.locator('.history-group').last()).toContainText('会话7')
  await expect(page.locator('.project')).toHaveCount(1)
})

test('查询报表明细内默认展开查询结果，长关联路径从箭头同行开始', async ({page}) => {
  const pathLabel = '关联信息 · '+ 'ORDERS.CUSTOMER_ID → CUSTOMERS.CUSTOMER_ID · '.repeat(3)
  const report = {version:1,columns:[{value:'d0',name:'客户',raw:'CUSTOMER'}],
    groups:[{title:'订单',start:0,end:1},{title:pathLabel,start:0,end:1}],rows:[['甲']]}
  const meta = {execution_status:'success',execution_meta:{trace_version:2,preset:{mode:'preset_roles'}}}
  const steps = ['query','details'].map((stage,index)=>({
    id:String(index+1),stage,trace_version:2,operate:index?'REPORT_DETAILS':'EXECUTE_SQL',finish_time:'now',status:'success',
  }))
  await page.addInitScript(()=>sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**',route=>{
    const path = new URL(route.request().url()).pathname.slice(7)
    const results = {'/user/info':{account:'tester'},'/chat/list':[{id:'300',brief:'测试长路径'}],
      '/chat/300/with_data':{id:'300',records:[{id:'301',question:'测试',finish:true,...meta,data:{data:[{total:1}],report}}]},
      '/chat/record/301/log':{...meta,steps}}
    return route.fulfill({json:{code:0,data:results[path] ?? []}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'测试长路径',exact:true}).click()
  await page.setViewportSize({width:720,height:820})
  await page.getByRole('button',{name:'执行详情'}).click()
  const drawer = page.locator('.execution-dialog')
  const stage = drawer.locator('.trace-stage').last()
  await expect(stage).toHaveJSProperty('open',false)
  await stage.locator(':scope > summary').click()
  const result = stage.locator('.detail-results')
  await expect(result.locator(':scope > summary')).toHaveText('查询结果')
  await expect(result).toHaveJSProperty('open',true)
  const title = result.locator('.report-details > details > summary').last()
  await expect(title).toBeVisible()
  expect(await title.evaluate(node => {
    const label = node.querySelector('span')
    return Math.abs(label.getBoundingClientRect().top - node.getBoundingClientRect().top -
      parseFloat(getComputedStyle(node).paddingTop)) < 2 && label.scrollWidth <= label.clientWidth+1
  })).toBe(true)
  await result.locator(':scope > summary').click()
  await expect(title).toBeHidden()
})

test('项目拖放排序、跨项目移动、移回日期历史和项目内新建', async ({page}) => {
  const chats = ['甲','乙','丙','丁'].map((brief,i)=>({id:String(i+1),brief,create_time:new Date(2026,0,1+i).toISOString()}))
  let folders = [{id:'8',name:'一组',chats:['1','2']},{id:'9',name:'二组',chats:['3']}]
  let created
  await page.addInitScript(()=>sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route=>{
    const path = new URL(route.request().url()).pathname.slice(7)
    const reply = data => route.fulfill({json:{code:0,data}})
    if (path === '/chat/projects') {
      if (route.request().method()==='POST') {
        const change=route.request().postDataJSON()
        if (change.action==='sort') {
          expect(change).toMatchObject({id:'9',anchor:'8',after:false})
          folders.reverse()
        } else {
          const id=change.chats[0]
          for(const f of folders) f.chats=f.chats.filter(key=>key!==id)
          const dest=folders.find(f=>f.id===change.id)
          if(dest) dest.chats.splice(change.anchor ? dest.chats.indexOf(change.anchor)+Number(change.after) : 0,0,id)
        }
      }
      return reply(folders)
    }
    if (path==='/chat/start') {
      created=route.request().postDataJSON()
      return reply({id:'101',brief:'新问数',datasource:'7'})
    }
    if (path==='/mes/chat/question') return route.fulfill({contentType:'text/event-stream',body:'data:{"type":"finish"}\n\n'})
    return reply(({'/chat/list':chats,'/user/info':{id:1,oid:1},'/chat/default-model':{id:'40',name:'测试模型',supplier:7},
      '/datasource/list':[{id:'7',name:'测试产线',type:'mysql'}]})[path]??[])
  })
  await page.goto('/')
  const a=page.locator('.project[data-project="8"]')
  const b=page.locator('.project[data-project="9"]')
  const row=id=>page.locator('[data-chat="'+id+'"] .history-title')
  await expect(page.locator('.project-toggle')).toHaveAttribute('aria-expanded','false')
  await page.locator('.project-toggle').click()
  await expect(a.locator('.project-list')).toBeHidden()
  await a.locator('.project-name').click()
  await expect(a.locator('.project-list')).toBeVisible()
  await expect(b.locator('.project-list')).toBeHidden()
  await expect(a.locator('.history-title')).toHaveText(['甲','乙'])
  await page.locator('.project-folders').evaluate(n=>Promise.all(n.getAnimations().map(a=>a.finished)))
  await row(2).dragTo(row(1),{targetPosition:{x:20,y:4}})
  await expect(a.locator('.history-title')).toHaveText(['乙','甲'])
  await row(1).dragTo(b.locator('.project-name'))
  await expect(b.locator('.history-title')).toHaveText(['甲','丙'])
  await row(1).dragTo(row(4))
  await expect(page.locator('.date-group .history-title')).toHaveText(['丁','甲'])
  await row(4).dragTo(a.locator('.project-name'))
  await expect(a.locator('.history-title')).toHaveText(['丁','乙'])
  await b.locator('.project-name').dragTo(a.locator('.project-name'),{targetPosition:{x:24,y:3}})
  await expect(page.locator('.project').first()).toHaveAttribute('data-project','9')
  await page.reload()
  await expect(page.locator('.project-toggle')).toHaveAttribute('aria-expanded','false')
  await page.locator('.project-toggle').click()
  await expect(b.locator('.project-list')).toBeHidden()
  await expect(a.locator('.project-list')).toBeHidden()
  await page.locator('.project-folders').evaluate(n=>Promise.all(n.getAnimations().map(a=>a.finished)))
  await a.locator('.project-name').hover()
  await a.locator('.project-create').click()
  await expect(page.locator('#title')).toContainText('一组')
  await page.locator('#datasource').selectOption('7')
  await page.locator('#question').fill('新问数')
  await page.locator('#question').press('Enter')
  await expect(a.locator('.history-title').first()).toHaveText('新问数')
  expect(created).toMatchObject({project_id:'8',question:'新问数'})
})

test('大项目仅在展开时取首批，触底按项目顺序追加，末条可直接打开', async ({page}) => {
  const ids = Array.from({length:83},(_,i)=>String(83-i))
  const batches = []
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url())
    const reply = data => route.fulfill({json:{code:0,data}})
    if (url.pathname.endsWith('/user/info')) return reply({id:1,oid:1})
    if (url.pathname.endsWith('/chat/projects')) return reply([{id:'9',name:'质量',chats:ids}])
    if (url.pathname.endsWith('/chat/1/with_data')) return reply({id:'1',brief:'末条已打开',records:[]})
    if (!url.pathname.endsWith('/chat/list')) return reply([])
    const keys = url.searchParams.getAll('ids')
    if (keys.length) batches.push(keys.length)
    return reply(keys.reverse().map(id=>({id,brief:'记录'+id})))
  })
  await page.goto('/')
  const nav = page.locator('#history')
  await expect(nav.locator('.project-folders')).toBeHidden()
  expect(batches).toEqual([])
  await nav.locator('.project-toggle').click()
  await nav.locator('.project-name').click()
  await nav.locator('.project-more').click()
  await expect(nav.locator('.history-title:visible')).toHaveCount(80)
  await nav.locator('.project-extra').evaluate(n=>Promise.all(n.getAnimations().map(a=>a.finished)))
  expect(batches).toEqual([80])
  await nav.evaluate(n=>n.scrollTop=n.scrollHeight)
  await expect(nav.locator('.history-title')).toHaveCount(83)
  expect(batches).toEqual([80,3])
  await expect(nav.locator('.history-title').last()).toHaveText('记录1')
  await nav.locator('.history-title').last().click()
  await expect(page.locator('#title')).toHaveText('末条已打开')
})

test('有图的历史记录仅在生成图表步骤和主表提供图表切换', async ({page}) => {
  const meta = {execution_status:'success',execution_meta:{trace_version:2,preset:{mode:'preset_roles'}}}
  const steps = ['query','chart'].map((stage,i)=>({
    id:String(i+1),stage,trace_version:2,operate:i?'GENERATE_CHART':'EXECUTE_SQL',finish_time:'now',status:'success',
  }))
  await page.addInitScript(()=>sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**',route=>{
    const path = new URL(route.request().url()).pathname.slice(7)
    const chart = {type:'line',title:'趋势',axis:{x:{value:'month'},y:{value:'qty'}}}
    const data = {data:[{month:'01',qty:1},{month:'02',qty:2}]}
    const results = {'/user/info':{account:'tester'},'/chat/list':[{id:'300',brief:'历史图表'}],
      '/chat/300/with_data':{id:'300',records:[{id:'301',question:'测试',finish:true,...meta,data,chart}]},
      '/chat/record/301/log':{...meta,steps}}
    return route.fulfill({json:{code:0,data:results[path] ?? []}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'历史图表',exact:true}).click()
  await expect(page.locator('.answer-view').getByTitle('图表类型')).toBeVisible()
  await page.getByRole('button',{name:'执行详情'}).click()
  const stages = page.locator('.execution-dialog .trace-stage')
  await expect(stages).toHaveCount(2)
  await expect(page.locator('.rule-picks')).toHaveCount(0)
  await expect(stages.first().locator(':scope > summary')).toContainText('查询数据')
  await expect(stages.first()).toHaveJSProperty('open',false)
  await stages.first().locator(':scope > summary').click()
  await stages.first().locator('.main-result > summary').click()
  await expect(stages.first().getByRole('table')).toBeVisible()
  await expect(stages.first().getByTitle('图表类型')).toHaveCount(0)
  await expect(stages.last().locator(':scope > summary')).toContainText('生成图表')
  await stages.last().locator(':scope > summary').click()
  await expect(stages.last().getByTitle('图表类型')).toBeVisible()
  await expect(stages.last().locator('canvas').first()).toBeVisible()
})

test('删除项目需明确勾选才删除全部会话，含尚未加载的项目成员', async ({page}) => {
  const ids = Array.from({length:90},(_,i)=>String(i+1))
  let removal
  await page.addInitScript(()=>sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**',route=>{
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.slice(7)
    const one = {id:'1',brief:'当前会话',records:[]}
    const other = {id:'99',brief:'其他会话'}
    if (path === '/chat/projects' && req.method()==='POST') removal=req.postDataJSON()
    const results = {'/user/info':{account:'tester'},'/chat/list':url.searchParams.has('ids')?[one]:[other],
      '/chat/1/with_data':one,'/chat/projects':removal?[]:[{id:'8',name:'临时项目',chats:ids}]}
    return route.fulfill({json:{code:0,data:results[path] ?? []}})
  })
  await page.goto('/')
  await page.locator('.project-toggle').click()
  await page.locator('.project-name').click()
  await page.getByRole('button',{name:'当前会话',exact:true}).click()
  await expect(page.locator('#title')).toHaveText('当前会话')
  const open = async () => {
    await page.getByRole('button',{name:'项目操作：临时项目'}).click()
    await page.getByRole('button',{name:'删除项目',exact:true}).click()
    const box = page.getByRole('checkbox',{name:'同时删除项目内全部 90 个会话'})
    await expect(box).not.toBeChecked()
    await box.check()
    await expect(page.getByText(/永久删除，无法撤销/)).toBeVisible()
  }
  await open()
  await page.locator('.project-dialog').getByText('取消').click()
  expect(removal).toBeUndefined()
  await open()
  await page.getByRole('button',{name:'删除项目和会话'}).click()
  await expect(page.locator('.project-dialog')).toHaveCount(0)
  expect(removal).toEqual({action:'remove_with_chats',id:'8',chats:ids})
  await expect(page.locator('#title')).not.toHaveText('当前会话')
  await expect(page.locator('.history-title')).toHaveText(['其他会话'])
})

test('历史联动不再提供点击入口或发起查询', async ({page}) => {
  const calls = []
  const record = {id:'801',question:'近三个月工单维修统计',finish:true,sql:'SELECT work_order, repair_count FROM t',
    chart:{type:'table',schema_version:1,title:'维修统计',columns:[{value:'work_order',name:'工单号'},{value:'repair_count',name:'维修数'}]},
    data:{report:{version:1,metrics:true,added:[{value:'part_no',name:'料号'}],raw_scope:[7,[], "stamp"],links:[{key:'work_order',name:'过站记录',kind:'link'},{key:'work_order',name:'质量明细',kind:'detail'}]}, data:[
      {work_order:'002',part_no:'P1',repair_count:4},
      {work_order:'001',part_no:'P1',repair_count:2}]}}
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice(7)
    if (path.endsWith('/details')) {
      calls.push([route.request().method(),path])
      return route.fulfill({json:{code:0,data:{columns:[{name:'序列号',value:'sn'},{name:'关联编号',value:'id'}],
        groups:[{title:'主对象A',start:0,end:1},{title:'关联B',start:1,end:2}],data:[{sn:'RAW-1',id:'B'}],total:null,truncated:true}}})
    }
    if (path.endsWith('/log')) {
      const steps = [{id:'1',trace_version:2,step_index:1,stage:'query',step_type:'model',model_name:'model-test',status:'success'},
        {id:'q',trace_version:2,step_index:2,stage:'query',tool_name:'execute_sql',operate:'EXECUTE_SQL',attempt_no:1,status:'success'},
        {id:'d',trace_version:2,step_index:3,stage:'details',tool_name:'report_details',operate:'EXECUTE_SQL',status:'success'},
        {id:'l',trace_version:2,step_index:4,stage:'query',tool_name:'rule_lookup',operate:'EXECUTE_SQL',finish_time:'2026-12-01',row_count:1,status:'success',preset_details:{action:'测试补列'}},
        {id:'map',trace_version:2,step_index:5,stage:'report',tool_name:'build_result_schema',status:'success'}]
      if (calls.length) steps.push({id:'2',trace_version:2,step_type:'tool',tool_name:'detail_click',
        stage:'interactions',status:'success',finish_time:'2026-12-01',preset_details:{action:'原表明细',
        interaction:{origin:'raw',count:1,total:null}}})
      if (calls.some(c=>c[1].includes('/links/'))) steps.push({id:'3',trace_version:2,tool_name:'detail_click',
        stage:'interactions',status:'success',preset_details:{action:'质量明细',interaction:{origin:'field',count:1}}})
      return route.fulfill({json:{code:0,data:{steps,execution_status:'success',execution_meta:{rule_usage:[
        {name:'统计建议',kind:'prompt',version:3,included:true,status:'prompt',text:'同一批次只计一次'},
        {name:'测试补列',kind:'lookup',version:3,included:true,status:'added',events:[{after:4,status:'added',missing:1,conflicts:0}]},
        {name:'未用规则',kind:'detail',version:3,included:false,status:'report'}]}}}})
    }
    if (path.includes('/links/')) {
      calls.push([route.request().method(),path])
      if (path.endsWith('/0')) return route.fulfill({status:403,json:{code:403}})
      return route.fulfill({json:{code:0,data:{columns:[{name:'序列号',value:'serial_number'}],
        data:[{serial_number:'SN-001'}],total:3}}})
    }
    const results = {'/user/info':{account:'tester'},'/chat/list':[{id:'800',brief:'维修历史'}],
      '/chat/800/with_data':{id:'800',records:[record]}}
    return route.fulfill({json:{code:0,data:results[path] ?? []}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'维修历史',exact:true}).click()
  const answer = page.locator('.answer-view')
  const inspect = page.getByRole('button',{name:'执行详情'})
  await inspect.click()
  const dialog = page.locator('.execution-dialog')
  await expect(dialog).toContainText('model-test')
  await expect(dialog).not.toContainText('明细查询记录')
  await dialog.getByRole('button',{name:'关闭'}).click()
  await expect(dialog).toBeHidden()
  expect(calls).toEqual([])
  await expect(answer.locator('.field-link')).toHaveCount(0)
  await expect(answer.getByRole('button',{name:/切换为详/})).toBeDisabled()
  expect(calls).toEqual([])
})

test('知识库业务规则可配置跨表补列且无联动入口，按数据源保存',async ({page})=>{
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
  }))
  let current = {version:0,rules:[]}
  let prompts = {version:0,rules:[]}
  await page.route('**/api/v1/**',route=>{
    const req=route.request()
    const path=new URL(req.url()).pathname.slice(7)
    const endpoints={
      '/user/info':{account:'admin',id:1,weight:2,language:'zh-CN',oid:1},
      '/datasource/list':[{id:'43',type:'mysql',name:'其他库'},{id:'42',type:'oracle',name:'生产查询'}],
      '/mes/reports/42':[{REPORT_ID:'S1',REPORT_NAME:'入库',MASTER_DETAIL:'Y',MESBOT_ENABLED:'Y'}],
    }
    if(path==='/mes/reports/guidance'){
      if(req.method()==='PUT') prompts={...req.postDataJSON(),version:1}
      return route.fulfill({json:{code:0,data:prompts}})
    }
    if(path==='/mes/reports/42/rules'){
      if(req.method()==='PUT') current={...req.postDataJSON(),version:1}
      return route.fulfill({json:{code:0,data:current}})
    }
    return route.fulfill({json:{code:0,data:path.includes('/page/')?{current_page:1,total_count:0,data:[]}:endpoints[path]??[]}})
  })
  await page.goto('/')
  await page.locator('#knowledge-tab').click()
  await expect(page.frameLocator('#admin-frame').locator('.report-examples')).toBeVisible()
  await page.getByRole('button',{name:'业务规则',exact:true}).click()
  const rules=page.frameLocator('#admin-frame').locator('.business-rules')
  await expect(rules).toBeVisible()
  await expect(page.locator('[data-page="metrics"]')).toHaveCount(0)
  const frame=page.frameLocator('#admin-frame')
  const dlg=frame.getByRole('dialog')
  async function create(name,sources) {
    await rules.getByText('新增业务规则').click()
    await dlg.locator('input').first().fill(name)
    await dlg.locator('.ed-select').first().click()
    for (const source of sources) await frame.locator('.ed-select-dropdown__item:visible').filter({hasText:source}).click()
    await dlg.locator('.ed-select').first().click()
    await dlg.locator('textarea').click()
    await dlg.locator('textarea').fill('同一批次只计一次')
    await expect(dlg.locator('textarea')).toHaveValue('同一批次只计一次')
  }
  await create('按批次数',['其他库','生产查询'])
  await expect(dlg.getByRole('switch')).toBeDisabled()
  await dlg.getByText('保存配置',{exact:true}).click()
  await expect(dlg).toBeHidden()
  await expect(rules.getByRole('status')).toHaveText('已保存，新问数生效')
  expect(prompts.rules[0].sources.sort()).toEqual(['42','43'])
  await expect(rules.locator('.ed-table')).toContainText('按批次数')
  await rules.locator('.ed-table .ed-switch__core').first().click()
  await expect.poll(()=>prompts.rules[0].enabled).toBe(false)
  await create('批次名称',['生产查询'])
  await dlg.locator('.advanced .ed-switch__core').click()
  const add=dlg.locator('fieldset')
  await expect(add.locator('.sample')).toContainText('G_WO_BASE')
  for(const [i,v] of ['LOT_ID','LOT_NAME','LOTS','LOT_ID','LOT_NAME'].entries())
    await add.locator('label > input').nth(i).fill(v)
  await dlg.getByText('保存配置',{exact:true}).click()
  await expect(dlg).toBeHidden()
  await expect(rules.getByRole('status')).toHaveText('已保存，新问数生效')
  expect(current.rules[0].text).toBe('同一批次只计一次')
  expect(current.rules[0].path).toEqual([{table:'LOTS',key:'LOT_ID',value:'LOT_NAME'}])
  await create('必带列',['生产查询'])
  await dlg.locator('.advanced .ed-switch__core').click()
  await expect(add.locator('.choices button')).toHaveCount(2)
  await expect(add).not.toContainText('报表主从')
  await expect(add).not.toContainText('字段联动')
})

async function openMainTable(dialog) {
  const query=dialog.locator('.trace-stage').filter({has:dialog.page().locator('.main-result')})
  if (!await query.evaluate(el=>el.open)) await query.locator(':scope > summary').click()
  await query.locator('.main-result > summary').click()
}
