# MESBot 生产问数前端

在仓库根目录运行：

```powershell
./scripts/init-env.ps1
docker compose up -d api
docker compose up -d --build mes-web
```

浏览器访问 [生产问数工作台](http://127.0.0.1:5182)。端口可通过根目录 `.env` 的 `MESBOT_CLIENT_PORT` 设置。原版管理台使用 [5180 端口](http://127.0.0.1:5180)，用于维护数据源、模型、术语和工作空间授权。生产前端支持现代 Edge 和 Chrome。

## 开发

`web_mesbot/` 为独立的浏览器客户端。页面、样式和交互分别位于 `index.html`、`styles.css` 和 `app.js`。无 npm 构建依赖。修改文件后运行 `docker compose up -d --build mes-web`，刷新页面即可。修改挂载的 Python 源码后运行 `docker compose restart api`。

Nginx 将 API 和登录所需的脚本请求转发给 `api` 服务。客户端在登录时使用后端运行环境提供的 `license-generator.umd.js` 完成传输加密。脚本由当前后端提供，web 镜像仅包含本客户端的文件。SQLBot 后端、原版控制台和相关扩展各自的许可仍然适用。

## 使用

- 选择可用数据源并发送问题。可从历史会话继续追问，也可新建会话切换数据源。
- 在发送旁选择本轮模型。模型列表仅包含工作空间显式授权的模型，默认项由服务端解析。同一会话在当前浏览器标签页记住最近的选择。若管理员更改授权，发送时仍由服务端重新校验。
- 展开“执行过程”可查看后端确实发出的选源、生成 SQL、执行、生成图表或失败事件。“停止接收”关闭本地流，后端任务可能继续执行，可稍后重开会话。
- 有查询结果时可查看 SQL、按页追加表格行或导出 Excel。带有类别轴、非负数值指标的结果支持首个指标前 12 行的条形对比。历史回放展示已保存的结果和可核实的阶段。
- 当前提供中文界面和本地账号登录。如账号要求先改密，请在原版控制台完成后再登录。模型配置、管理权限和复杂仪表板继续使用原版控制台。

## 验证

浏览器夹具使用合成数据和事件，验证选择模型、继续追问、显示 SQL、结果表、数值对比和后端错误。按[测试说明](browser-testing.md)准备 Playwright 后，在本目录的仓库根运行：

```powershell
npm --prefix tests/browser test -- --config=mes-client.config.mjs
```

后端策略回归为 `api_mesbot/tests/test_workspace_model_policy.py`。真实问数验收需要已获授权的测试数据源和模型。
