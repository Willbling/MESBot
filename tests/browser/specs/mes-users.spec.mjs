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
    await page.locator('#profile').click()
    await expect(page.locator('#settings')).toBeVisible()
    await expect(page.locator('#change-password')).toBeVisible({visible:role !== 'reviewer'})
    await page.locator('#profile').click()
    await expect(page.locator('#settings')).toBeHidden()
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

test('设置入口切换与本地账号自助改密', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture'))
  let writes = 0
  await page.route('**/api/v1/**', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname.slice('/api/v1'.length)
    if (req.method() !== 'GET') {
      expect(path).toBe('/user/pwd')
      expect(req.method()).toBe('PUT')
      expect(req.postDataJSON()).toEqual({pwd:'fixture-old',new_pwd:'fixture-new'})
      if (++writes === 1) return route.fulfill({status:400,json:{detail:'invalid'}})
      return route.fulfill({json:{code:0,data:{id:2}}})
    }
    const data = path === '/user/info' ? {id:2,account:'fixture',origin:0,mes_role:'member'} : []
    await route.fulfill({json:{code:0,data}})
  })
  await page.goto('/')
  const settings = page.locator('#settings')
  const menu = page.locator('#settings-toggle')
  const avatar = page.locator('#profile')
  await expect(avatar).toHaveAttribute('aria-label','fixture')
  const checkAvatar = async () => {
    const offset = await avatar.evaluate(button => {
      const outer = button.getBoundingClientRect()
      const inner = button.querySelector('#initial').getBoundingClientRect()
      return Math.max(Math.abs(inner.left + inner.right - outer.left - outer.right),
        Math.abs(inner.top + inner.bottom - outer.top - outer.bottom)) / 2
    })
    expect(offset).toBeLessThan(0.5)
    await expect(avatar).toHaveCSS('background-color','rgba(0, 0, 0, 0)')
    await expect(avatar).toHaveCSS('box-shadow','none')
  }
  for (const width of [1280, 600]) {
    await page.setViewportSize({width,height:800})
    await checkAvatar()
    for (const trigger of [menu,avatar]) {
      await trigger.click()
      await expect(settings).toBeVisible()
      await expect(avatar).toHaveAttribute('aria-expanded','true')
      await checkAvatar()
      await trigger.click()
      await expect(settings).toBeHidden()
    }
  }
  await page.setViewportSize({width:1280,height:800})
  await avatar.click()
  await menu.click()
  await expect(settings).toBeHidden()
  await menu.click()
  const change = page.getByRole('button',{name:'修改密码'})
  await change.click()
  await expect(settings).toBeHidden()
  const dialog = page.getByRole('dialog',{name:'修改密码'})
  const current = dialog.getByLabel('当前密码')
  const next = dialog.getByLabel('新密码',{exact:true})
  const confirm = dialog.getByLabel('确认新密码')
  const save = dialog.getByRole('button',{name:'保存'})
  await current.fill('fixture-old')
  await page.keyboard.press('Escape')
  await avatar.click()
  await change.click()
  await expect(current).toHaveValue('')
  await current.fill('fixture-old')
  await next.fill('short')
  await confirm.fill('short')
  await save.click()
  await expect(dialog.getByRole('status')).toContainText('6 至 20')
  await next.fill('fixture-new')
  await save.click()
  await expect(dialog.getByRole('status')).toContainText('不一致')
  expect(writes).toBe(0)
  await confirm.fill('fixture-new')
  await save.click()
  await expect(dialog.getByRole('status')).toContainText('修改失败')
  await expect(current).toHaveValue('')
  await current.fill('fixture-old')
  await save.click()
  await expect(dialog.getByRole('status')).toContainText('密码已修改')
  await expect(dialog.locator('input').nth(1)).toHaveValue('')
  await dialog.getByText('关闭').click()
  await expect(dialog).toBeHidden()
  expect(writes).toBe(2)
})
