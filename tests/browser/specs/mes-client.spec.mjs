import { test, expect } from '@playwright/test'

test('在同一会话逐轮切换模型并展示真实事件类型', async ({page}) => {
  const payloads = []
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1'.length)
    const reply = data => route.fulfill({json:{code:0,data}})
    if (path === '/chat/default-model') return reply({id:'40',name:'默认试验模型',supplier:7})
    if (path === '/user/info') return reply({account:'admin',name:'Administrator'})
    if (path === '/chat/list') return reply([])
    if (path === '/datasource/list') return reply([{id:'7',name:'测试产线',type:'mysql'}])
    if (path === '/chat/model-options') return reply([{id:'30',name:'试验模型',supplier:3}])
    if (path === '/chat/start') return reply({id:'901',datasource:'7',brief:'测试会话'})
    if (path === '/mes/chat/question') {
      payloads.push(route.request().postDataJSON())
      const events = payloads.length === 1
        ? [{type:'id',id:'902'},{type:'execution-step',id:'1',record_id:'902',operate:'CHOOSE_TABLE',phase:'start'},
          {type:'execution-step',id:'1',record_id:'902',operate:'CHOOSE_TABLE',phase:'done',table_count:2},
          {type:'execution-step',id:'2',record_id:'902',operate:'GENERATE_SQL',phase:'delta',reasoning:'核对工单字段'},
          {type:'execution-step',id:'2',record_id:'902',operate:'GENERATE_SQL',phase:'done'},{type:'sql',content:'SELECT 7 AS qty'},
          {type:'sql-data'},{type:'chart',content:JSON.stringify({axis:{x:{value:'line'},y:{value:'qty'}}})},{type:'finish'}]
        : [{type:'error',content:'测试模型不可用'}]
      return route.fulfill({contentType:'text/event-stream',body:events.map(e=>'data:'+JSON.stringify(e)+'\n\n').join('')})
    }
    if (path === '/chat/record/902/log') return reply({steps:[{operate:'GENERATE_SQL', finish_time:'now',
      message:[{type:'system',content:'仅查询工单'}], reasoning_content:'核对工单字段'},
      {operate:'CHOOSE_TABLE',finish_time:'now',local_operation:true,summary:'补查加入：维修处理记录',
       message:{'首次候选':['工单主表'],'补查新增':['维修处理记录']}}]})
    if (path === '/chat/record/902/data') return reply({fields:['line','qty'],data:[{line:'A',qty:7}]})
    throw Error('Unexpected request: '+path)
  })
  await page.goto('/')
  await expect(page.locator('#model selectedcontent')).toContainText('默认试验模型')
  await expect(page.locator('#model selectedcontent img')).toHaveAttribute('src',/icon_openai/)
  await page.locator('#history-toggle').click()
  await expect(page.locator('#history')).toBeHidden()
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
  await page.getByLabel('问题',{exact:true}).fill('查询测试产线')
  await page.getByRole('button',{name:'发送 ↑'}).click()
  await expect(page.getByRole('cell',{name:'7',exact:true})).toBeVisible()
  await expect(page.locator('.user-bubble')).toHaveText('查询测试产线')
  await expect(page.getByText('匹配数据表 · 2 张表 · 完成')).toBeVisible()
  await page.getByRole('button',{name:'执行详情'}).click()
  const dialog = page.getByRole('dialog',{name:'执行详情'})
  await dialog.locator('summary').first().click()
  await expect(dialog.getByText('仅查询工单')).toBeVisible()
  await expect(dialog.getByText('核对工单字段')).toBeVisible()
  await dialog.locator('summary').last().click()
  await expect(dialog.getByText('补查加入：维修处理记录')).toBeVisible()
  await dialog.getByText('关闭').click()
  await page.getByText('查看 SQL',{exact:true}).click()
  await expect(page.getByText('SELECT 7 AS qty',{exact:true})).toBeVisible()
  await page.getByText(/数值对比/).click()
  await expect(page.locator('.bar')).toHaveCount(1)
  await page.getByLabel('本轮模型').selectOption('')
  await page.getByLabel('问题',{exact:true}).fill('继续查询')
  await page.getByLabel('问题',{exact:true}).press('Control+Enter')
  await expect(page.getByText('测试模型不可用')).toBeVisible()
  expect(payloads).toEqual([
    {chat_id:'901',trace_steps:true,question:'查询测试产线',custom_model:'30'},
    {chat_id:'901',trace_steps:true,question:'继续查询'},
  ])
})

test('长回答滚到底时末行位于输入框上方，滚动区域延伸到视口底部', async ({page}) => {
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
  for (const size of [{width:1280,height:720},{width:700,height:540}]) {
    await page.setViewportSize(size)
    const geometry = await page.evaluate(() => {
      const scroll = document.querySelector('#chat-scroll')
      scroll.scrollTop = scroll.scrollHeight
      const rect = selector => document.querySelector(selector).getBoundingClientRect()
      return {
        hasOverflow: scroll.scrollTop > 0,
        trackGap: innerHeight - scroll.getBoundingClientRect().bottom,
        contentGap: rect('#composer').top - rect('.turn').bottom,
        composerGap: innerHeight - rect('#composer').bottom,
      }
    })
    expect(geometry.hasOverflow).toBe(true)
    expect(Math.abs(geometry.trackGap)).toBeLessThanOrEqual(1)
    expect(geometry.contentGap).toBeGreaterThan(0)
    expect(geometry.composerGap).toBeGreaterThanOrEqual(0)
  }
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
    return reply(path === '/user/info' ? {account:'admin'} : [])
  })
  await page.goto('/')
  await page.getByRole('button',{name:'原始会话',exact:true}).click()
  await page.getByRole('button',{name:'会话操作：原始会话'}).click()
  page.once('dialog', dialog => dialog.accept('新名称'))
  await page.getByRole('button',{name:'重命名',exact:true}).click()
  await expect(page.locator('#title')).toHaveText('新名称')
  for (const confirm of [false,true]) {
    await page.getByRole('button',{name:'会话操作：新名称'}).click()
    page.once('dialog', dialog => confirm ? dialog.accept() : dialog.dismiss())
    await page.getByRole('button',{name:'删除',exact:true}).click()
    if (!confirm) await expect(page.locator('#title')).toHaveText('新名称')
  }
  await expect(page.locator('#history .history-row')).toHaveCount(0)
  await expect(page.locator('#title')).toHaveText('生产问数')
  expect(deletes).toBe(1)
})
