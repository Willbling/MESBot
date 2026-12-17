import { test, expect } from '@playwright/test'

test('MES reviewer can browse table samples without an automatic count', async ({ page }) => {
  const user = {id:'23', oid:'1', account:'reviewer', weight:0, mes_role:'reviewer', mes_reviewer:true, language:'zh-CN'}
  const ds = {id:1,name:'FixtureDB',type:'oracle',enabled:true,status:'Success'}
  const table = {id:2, ds_id:1, table_name:'SAMPLE', checked:true}
  const calls = []
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture'))
  await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
    contentType:'application/javascript',
    body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
  }))
  await page.route('**/api/v1/**', route => {
    const req = route.request()
    const path = new URL(req.url()).pathname.split('/api/v1')[1]
    let data = {
      '/user/info':user, '/datasource/list':[ds], '/datasource/get/1':ds,
      '/datasource/tableList/1':[table], '/mes/datasource/1/structureStatus':{tables:{}},
      '/datasource/fieldList/1/2':[{id:3,field_name:'CODE',custom_comment:'工单号',field_comment:'旧备注'},
        {id:4,field_name:'qty',field_comment:'数量'}]
    }[path] || []
    if (path === '/datasource/previewData/1') {
      const args = req.postDataJSON()
      calls.push(args)
      const start = (args.page - 1) * args.page_size
      data = args.count_only ? {total:205} : {fields:['code','qty'],has_more:start+args.page_size<205,
        data:Array.from({length:Math.min(args.page_size,205-start)},(_,i)=>({code:'WO-'+(start+i+1),qty:2}))}
    }
    return route.fulfill({json:{code:0,data}})
  })
  await page.goto('/')
  await page.locator('#ds-tab').click()
  const f = page.frameLocator('#admin-frame')
  await f.locator('.card').first().click()
  await f.getByText('SAMPLE',{exact:true}).first().click()
  await f.getByRole('button',{name:'数据预览',exact:true}).click()
  const grid = f.locator('.data-preview')
  await expect(grid.getByText('工单号')).toBeVisible()
  await expect(grid.getByText('数量')).toBeVisible()
  await expect(grid.getByText('WO-100',{exact:true})).toHaveCount(1)
  expect(calls).toHaveLength(1)
  await grid.locator('.btn-next').click()
  await expect(grid.getByText('WO-101',{exact:true})).toBeVisible()
  const size = grid.locator('.preview-options input')
  await size.fill('25')
  await size.press('Enter')
  await expect(grid.getByText('本页 25 条')).toBeVisible()
  await expect(grid.getByText('WO-1',{exact:true})).toBeVisible()
  await grid.getByText('统计总数').click()
  await expect(grid.getByText(/共\s*205/)).toBeVisible()
  const jump = grid.locator('footer input')
  await jump.fill('9')
  await jump.press('Enter')
  await expect(grid.getByText('本页 5 条')).toBeVisible()
  await expect(grid.locator('.btn-next')).toBeDisabled()
  expect(calls.map(a => [a.page,a.page_size,a.count_only])).toEqual([[1,100,false],[2,100,false],[1,25,false],[1,25,true],[9,25,false]])
})
