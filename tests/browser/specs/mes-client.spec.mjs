import { test, expect } from '@playwright/test'

test('在同一会话逐轮切换模型并展示真实事件类型', async ({page}) => {
  const payloads = []
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture-token'))
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1'.length)
    const reply = data => route.fulfill({json:{code:0,data}})
    if (path === '/chat/list') return reply([])
    if (path === '/datasource/list') return reply([{id:'7',name:'测试产线'}])
    if (path === '/chat/model-options') return reply([{id:'30',name:'试验模型'}])
    if (path === '/chat/start') return reply({id:'901',datasource:'7',brief:'测试会话'})
    if (path === '/chat/question') {
      payloads.push(route.request().postDataJSON())
      const events = payloads.length === 1
        ? [{type:'id',id:'902'},{type:'sql-result'},{type:'sql',content:'SELECT 7 AS qty'},
          {type:'sql-data'},{type:'chart',content:JSON.stringify({axis:{x:{value:'line'},y:{value:'qty'}}})},{type:'finish'}]
        : [{type:'error',content:'测试模型不可用'}]
      return route.fulfill({contentType:'text/event-stream',body:events.map(e=>'data:'+JSON.stringify(e)+'\n\n').join('')})
    }
    if (path === '/chat/record/902/data') return reply({fields:['line','qty'],data:[{line:'A',qty:7}]})
    throw Error('Unexpected request: '+path)
  })
  await page.goto('/')
  await page.getByLabel('数据源',{exact:true}).selectOption('7')
  await page.getByLabel('本轮模型').selectOption('30')
  await page.getByLabel('问题',{exact:true}).fill('查询测试产线')
  await page.getByRole('button',{name:'发送 ↑'}).click()
  await expect(page.getByRole('cell',{name:'7',exact:true})).toBeVisible()
  await page.getByText('查看 SQL',{exact:true}).click()
  await expect(page.getByText('SELECT 7 AS qty',{exact:true})).toBeVisible()
  await page.getByText(/数值对比/).click()
  await expect(page.locator('.bar')).toHaveCount(1)
  await page.getByLabel('本轮模型').selectOption('')
  await page.getByLabel('问题',{exact:true}).fill('继续查询')
  await page.getByLabel('问题',{exact:true}).press('Control+Enter')
  await expect(page.getByText('测试模型不可用')).toBeVisible()
  expect(payloads).toEqual([
    {chat_id:'901',question:'查询测试产线',custom_model:'30'},
    {chat_id:'901',question:'继续查询'},
  ])
})
