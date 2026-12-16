import { test, expect } from '@playwright/test'

for (const role of ['member', 'reviewer', 'admin']) {
  test('MES navigation and user management for ' + role, async ({ page }) => {
    const user = { id:role === 'admin' ? '45' : '23', oid:'1', account:role, weight:0,
      mes_role:role, mes_reviewer:role === 'reviewer', isAdmin:role === 'admin', language:'zh-CN' }
    const writes = []
    await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture'))
    await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
      contentType:'application/javascript',
      body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
    }))
    await page.route('**/api/v1/**', route => {
      const req = route.request()
      const path = new URL(req.url()).pathname.split('/api/v1')[1]
      if(req.method() !== 'GET') writes.push(path)
      const data = path === '/user/info' ? user : path.startsWith('/user/pager/') ?
        {items:[{id:'23',account:'test',name:'试用账号',mes_role:'reviewer',email:'test@example.com',oid:1,oid_list:[1],origin:0,status:1},
          {id:'24',account:'member24',name:'成员甲',mes_role:'member',origin:0,status:1},
          {id:'25',account:'manager25',name:'管理员乙',mes_role:'admin',origin:0,status:1}],total:3} : []
      return route.fulfill({json:{code:0,data}})
    })
    await page.goto(role === 'member' ? '/?view=report-examples' : '/')
    await expect(page.locator('#profile')).toHaveAttribute('aria-label', role)
    if(role === 'member') {
      await expect(page.locator('#workspace .rail [id$="-tab"]:visible')).toHaveCount(1)
      await expect(page.locator('#chat-tab')).toBeVisible()
      await expect(page.locator('#admin-frame')).not.toHaveAttribute('src', /console/)
      return
    }
    await page.locator('#users-tab').click()
    const frame = page.frameLocator('#admin-frame')
    const add = frame.getByRole('button',{name:/添加用户/})
    await expect(add).toBeVisible()
    await expect(frame.getByText('用户类型',{exact:true}).first()).toBeVisible()
    await expect(frame.getByText('测试成员',{exact:true}).first()).toBeVisible()
    for (const label of ['普通成员','测试成员','管理员']) {
      await expect(frame.locator('.mes-role-tag').getByText(label,{exact:true})).toHaveCSS('font-size','14px')
    }
    await expect(frame.getByText('工作空间',{exact:true})).toBeHidden()
    if (role === 'reviewer') {
      await expect(add).toHaveCSS('cursor','not-allowed')
      await add.click()
      const toggle = frame.getByRole('switch').first()
      await toggle.press('Space')
      await expect(toggle).toBeChecked()
      await expect(frame.getByRole('dialog')).toHaveCount(0)
      expect(writes).toEqual([])
      user.mes_role = 'member'
      user.mes_reviewer = false
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(page.locator('#users-tab')).toBeHidden()
      await expect(page.locator('#admin-frame')).toBeHidden()
      user.mes_role = 'reviewer'
      user.mes_reviewer = true
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(page.locator('#users-tab')).toBeVisible()
    } else {
      await frame.locator('.table-operate .action-btn').first().click()
      const edit = frame.getByRole('dialog').first()
      await expect(edit.getByText('测试成员',{exact:true}).first()).toBeVisible()
      await expect(edit.getByRole('combobox',{name:'用户类型'})).toBeEnabled()
      await edit.getByText('测试成员',{exact:true}).first().click()
      await frame.getByRole('option',{name:'管理员',exact:true}).click()
      const changed = page.waitForRequest(req => req.method() === 'PUT' && req.url().endsWith('/user'))
      await edit.getByRole('button',{name:/保存/}).click()
      expect((await changed).postDataJSON()).toMatchObject({mes_role:'admin'})
      await expect(edit).toBeHidden()
      await add.click()
      const form = frame.getByRole('dialog').first()
      await expect(form).toBeVisible()
      await expect(form.getByText('工作空间',{exact:true})).toHaveCount(0)
      await expect(form.getByText('普通成员',{exact:true}).first()).toBeVisible()
      await form.getByRole('textbox',{name:/姓名/}).fill('memberdemo')
      await form.getByRole('textbox',{name:/账号/}).fill('membername')
      await form.getByRole('textbox',{name:/邮箱/}).fill('member@example.com')
      const created = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/user'))
      await form.getByRole('button',{name:/添加|保存|确认|确定/}).last().click()
      expect((await created).postDataJSON()).toMatchObject({oid:1,oid_list:[1],mes_role:'member'})
    }
  })
}
