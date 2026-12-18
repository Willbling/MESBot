import { test, expect } from '@playwright/test'

for (const role of ['member', 'manager', 'reviewer', 'admin']) {
  test('MES navigation and user management for ' + role, async ({ page }) => {
    const user = { id:role === 'admin' ? '45' : '23', oid:'1', account:role, weight:role === 'manager' ? 1 : 0,
      mes_role:role === 'manager' ? 'member' : role, mes_reviewer:role === 'reviewer', isAdmin:role === 'admin', language:'zh-CN' }
    const writes = []
    const models = [{id:'31',name:'模型甲'},{id:'32',name:'模型乙'}]
    let effective = models[0]
    await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture'))
    await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
      contentType:'application/javascript',
      body:'window.LicenseGenerator={init:async()=>{},generateRouters:()=>{},getLicense:()=>({}),generate:()=>""}'
    }))
    await page.route('**/api/v1/**', route => {
      const req = route.request()
      const path = new URL(req.url()).pathname.split('/api/v1')[1]
      if(req.method() !== 'GET') writes.push(path)
      if (path === '/system/workspace/1/model' && req.method() === 'PUT') {
        const settings = req.postDataJSON()
        effective = models.find(item => item.id === settings.custom_model)
      }
      const data = path === '/chat/default-model' ? effective :
        path === '/chat/model-options' ? models :
        path === '/system/workspace/1/model' ? {enable_custom_model:false,custom_model:null,models} :
        path === '/system/workspace' ? [{id:1,name:'默认工作空间'},{id:2,name:'空间乙'}] :
        path.startsWith('/system/workspace/uws/pager/') ? {items:[{id:42,name:'成员样例',account:'fixture',status:1,weight:0}],total:1} :
        path === '/user/info' ? user : path.startsWith('/user/pager/') ?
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
    if (role === 'reviewer') {
      await page.locator('#space-toggle').click()
      await expect(page.locator('#space-list button')).toHaveText(['默认工作空间'])
      await page.keyboard.press('Escape')
    }
    await expect(page.locator('#knowledge-tab + #members-tab + .rail-divider:has(+ #model-tab)')).toBeVisible({visible:role === 'admin' || role === 'reviewer'})
    if (role === 'admin' && process.env.MES_LAYOUT_CAPTURE) {
      await page.mouse.move(350, 350)
      await page.screenshot({path:'output/mes-client/rail.png',clip:{x:0,y:0,width:220,height:510}})
    }
    const spacesAdmin = page.locator('#users-tab + #spaces-admin-tab')
    const systemAccess = role === 'admin' || role === 'reviewer'
    await expect(spacesAdmin).toBeVisible({visible:systemAccess})
    for (const tab of ['users','parameters','model']) {
      await expect(page.locator('#'+tab+'-tab')).toBeVisible({visible:systemAccess})
    }
    for (const tab of ['ds','knowledge','members']) {
      await expect(page.locator('#'+tab+'-tab')).toBeVisible({visible:role !== 'member'})
    }
    if (role !== 'member') {
      await page.locator('#members-tab').click()
      const members = page.frameLocator('#admin-frame')
      await expect(members.locator('.member')).toBeVisible()
      await expect(members.getByText('成员样例',{exact:true})).toBeVisible()
      await expect(members.getByText('普通成员',{exact:true})).toBeVisible()
      await page.mouse.move(400,400)
      if (role === 'admin' && process.env.MES_LAYOUT_CAPTURE) await page.screenshot({path:'output/mes-client/members.png'})
      await members.getByRole('button',{name:/添加成员/}).click()
      await expect(members.getByRole('dialog')).toBeVisible({visible:role !== 'reviewer'})
      if (role === 'manager') {
        user.weight = 0
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await expect(page.locator('#members-tab')).toBeHidden()
        await expect(page.locator('#admin-frame')).toBeHidden()
        return
      }
    }
    if (role === 'reviewer') {
      await spacesAdmin.click()
      const spaces = page.frameLocator('#admin-frame')
      await spaces.getByRole('button',{name:/添加成员/}).click()
      await expect(spaces.getByRole('dialog')).toHaveCount(0)
      await spaces.getByRole('button',{name:/模型管理/}).click()
      const modelDialog = spaces.getByRole('dialog',{name:'模型管理'})
      await expect(modelDialog).toBeVisible()
      await expect(modelDialog.getByRole('button',{name:/保存/})).toHaveCount(0)
    }
    if (role === 'admin') {
      await page.locator('#chat-tab').click()
      await page.locator('#model').selectOption('31')
      await spacesAdmin.click()
      const admin = page.frameLocator('#admin-frame')
      await expect(admin.getByRole('button',{name:/添加成员/})).toBeVisible()
      await admin.getByRole('button',{name:/模型管理/}).click()
      const dialog = admin.getByRole('dialog',{name:'模型管理'})
      await dialog.getByText('指定模型',{exact:true}).click()
      await dialog.getByRole('combobox').click()
      await admin.getByRole('option',{name:'模型乙'}).click()
      const saveModel = page.waitForRequest(req => req.method() === 'PUT' && req.url().endsWith('/system/workspace/1/model'))
      await dialog.getByRole('button',{name:/保存/}).click()
      expect((await saveModel).postDataJSON()).toMatchObject({enable_custom_model:true,custom_model:'32'})
      await expect(dialog).toBeHidden()
      await admin.getByText('空间乙',{exact:true}).click()
      await expect(admin.locator('.table-name .name')).toContainText('空间乙')
      if (process.env.MES_LAYOUT_CAPTURE) await page.screenshot({path:'output/mes-client/spaces-admin.png'})
      await page.locator('#chat-tab').click()
      await expect(page.locator('#model option:checked')).toHaveText('默认 · 模型乙')
      await expect(page.locator('#model')).toHaveValue('')
    }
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
    await expect(frame.getByText('测试用户1',{exact:true}).first()).toBeVisible()
    for (const label of ['普通用户','测试用户1','管理员']) {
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
      await expect(edit.getByText('测试用户1',{exact:true}).first()).toBeVisible()
      await expect(edit.getByRole('combobox',{name:'用户类型'})).toBeEnabled()
      await edit.getByText('测试用户1',{exact:true}).first().click()
      await frame.getByRole('option',{name:'管理员',exact:true}).click()
      const changed = page.waitForRequest(req => req.method() === 'PUT' && req.url().endsWith('/user'))
      await edit.getByRole('button',{name:/保存/}).click()
      expect((await changed).postDataJSON()).toMatchObject({mes_role:'admin'})
      await expect(edit).toBeHidden()
      await add.click()
      const form = frame.getByRole('dialog').first()
      await expect(form).toBeVisible()
      await expect(form.getByText('工作空间',{exact:true})).toHaveCount(0)
      await expect(form.getByText('普通用户',{exact:true}).first()).toBeVisible()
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

test('工作空间面板开关、失败重试及切换后刷新数据', async ({ page }) => {
  const spaces = [{id:1,name:'空间甲'}, {id:'7534417625980342272',name:'空间乙'}]
  let current = spaces[0]
  let writes = 0
  let release
  const pending = new Promise(resolve => { release = resolve })
  let failRefresh = true
  await page.addInitScript(() => sessionStorage.setItem('mesbot.session','fixture'))
  await page.route('**/api/v1/**', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname.split('/api/v1')[1]
    if (path === '/chat/list' && current === spaces[1] && failRefresh) {
      failRefresh = false
      return route.fulfill({json:{code:1,msg:'会话暂不可用'}})
    }
    if (req.method() === 'PUT' && path === '/user/ws/' + spaces[1].id) {
      if (++writes === 1) return route.fulfill({json:{code:1,msg:'切换失败'}})
      await pending
      current = spaces[1]
    }
    const data = {
      '/user/info': {id:23,oid:String(current.id),mes_role:'member',account:'fixture'},
      '/user/ws': spaces,
      '/chat/list': [{id:42,brief:current.name + '会话'}],
      '/datasource/list': [{id:3,name:current.name + '数据源'}],
      '/chat/model-options': [{id:4,name:current.name + '模型'}],
    }[path] ?? []
    return route.fulfill({json:{code:0,data}})
  })
  await page.goto('/')
  const toggle = page.locator('#space-toggle')
  const panel = page.locator('#spaces')
  await expect(page.locator('#history')).toContainText('空间甲会话')
  await expect(toggle).toHaveText('空间甲')
  await toggle.click()
  const selected = panel.locator('[aria-current]')
  await expect(selected).toContainText('空间甲')
  await expect(selected).toHaveCSS('color', 'rgb(0, 0, 0)')
  await expect(selected).toHaveCSS('font-weight', '400')
  const search = panel.getByRole('searchbox')
  await expect(search).toBeFocused()
  await panel.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished)))
  const icon = await toggle.boundingBox()
  const box = await panel.boundingBox()
  expect(icon.y).toBe(0)
  expect(Math.abs(icon.x + icon.width / 2 - page.viewportSize().width / 2)).toBeLessThan(1)
  expect(Math.abs(box.x + box.width / 2 - page.viewportSize().width / 2)).toBeLessThan(1)
  expect(box.y).toBeGreaterThanOrEqual(icon.height)
  if (process.env.MES_LAYOUT_CAPTURE) await page.screenshot({
    path:'output/mes-client/spaces.png',clip:{x:0,y:0,width:1280,height:285}
  })
  await search.fill('乙')
  await expect(panel.locator('button:visible')).toHaveText(['空间乙'])
  await search.fill('丙')
  await expect(panel).toContainText('未找到匹配')
  await search.clear()
  await expect(panel.locator('button:visible')).toHaveCount(2)
  await search.fill('甲')
  await toggle.click()
  await expect(panel).toBeHidden()
  await toggle.click()
  await expect(search).toHaveValue('')
  await page.locator('#chat-tab').click()
  await expect(panel).toBeHidden()
  await toggle.click()
  await panel.getByText('空间乙').click()
  await expect(panel).toContainText('切换失败')
  const navigations = []
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations.push(frame.url()) })
  await panel.getByText('空间乙').click()
  const loading = page.locator('#space-loading')
  await expect(loading).toBeVisible()
  await expect(loading.locator('.space-spinner')).toHaveCSS('animation-iteration-count','infinite')
  expect(await loading.evaluate(node => getComputedStyle(node,'::backdrop').backdropFilter)).toContain('blur')
  await page.keyboard.press('Escape')
  await expect(loading).toBeVisible()
  await expect(page.locator('#login')).toBeHidden()
  if (process.env.MES_LAYOUT_CAPTURE) await page.screenshot({path:'output/mes-client/space-loading.png'})
  release()
  await page.locator('#space-retry').click()
  await expect(loading).toBeHidden()
  expect(navigations).toEqual([])
  await expect(toggle).toHaveText('空间乙')
  await expect(page.locator('#history')).toContainText('空间乙会话')
  await expect(page.locator('#history')).not.toContainText('空间甲')
  await expect(page.locator('#datasource')).toContainText('空间乙数据源')
  await expect(page.locator('#model')).toContainText('空间乙模型')
  await toggle.click()
  await expect(panel.locator('[aria-current]')).toContainText('空间乙')
  expect(writes).toBe(2)
})

test('独立工作台完成强制初始改密，旧入口不可访问', async ({ page, request }) => {
  for (const path of ['/console/', '/assistant.js', '/management.html']) {
    expect((await request.get(path)).status()).toBe(404)
  }
  await page.route('**/xpack_static/license-generator.umd.js*', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.LicenseGenerator={init:async()=>{},sqlbotEncrypt:s=>"encoded-"+s}',
  }))
  await page.route('**/api/v1/login/access-token', route => route.fulfill({
    json: { code: 0, data: { need_change_pwd: true } },
  }))
  await page.route('**/api/v1/login/change-pwd', route => {
    expect(route.request().postDataJSON()).toEqual({
      account: 'encoded-fixture', pwd: 'encoded-original', new_pwd: 'encoded-updated',
    })
    return route.fulfill({ json: { code: 0, data: { id: 3 } } })
  })
  await page.goto('/')
  await page.fill('#account', 'fixture')
  await page.fill('#password', 'original')
  await page.click('#sign-in')
  await expect(page.locator('#password-title')).toHaveText('请修改初始密码')
  await page.fill('#current-password', 'original')
  await page.fill('#new-password', 'updated')
  await page.fill('#confirm-password', 'updated')
  await page.click('#save-password')
  await expect(page.locator('#password-message')).toContainText('密码已修改')
  await page.click('#cancel-password')
  await expect(page.locator('#password')).toBeFocused()
})
