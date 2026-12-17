# MESBot 开发

## 运行边界

`web_sqlbot/` 保存原版 Vue 3 控制台。浏览器通过 web 访问同源的 `/api/v1/`、`/xpack_static/` 和 `/assistant.js`。Nginx 关闭代理缓冲以支持流式问数。Vue 使用 hash 路由。

`api_sqlbot/` 保存 FastAPI 业务代码和数据库迁移。Compose 将入口、业务模块、模板、翻译和迁移只读挂载到固定摘要的 SQLBot 运行镜像。Python 环境、数据库驱动、已发布的 xpack wheel、向量模型、内置 PostgreSQL 和图表服务由镜像提供。PostgreSQL 和图表服务仅供容器内部使用。API 容器仍包含上游随包页面，开发和回归的统一入口为 web。

`web_mesbot/` 已提供独立 MES 问数工作台，使用同一个后端。启动与功能见 [MES 客户端说明](mes-client.md)。

## 组合启动

默认项目 `mesbot` 使用固定容器名 `mesbot-api`、`mesbot-web`、`mesbot-mes-web`，数据卷为 `mesbot_database`、`mesbot_files`、`mesbot_excel`、`mesbot_images`、`mesbot_logs`。从旧的 `-1` 容器升级前核对 API 的实际挂载并导出快照。若卷名已一致，在仓库根目录执行 `docker compose down`，再执行 `docker compose up -d --force-recreate`。不要加 `-v`，也不要删除现有 `.env` 和本机覆盖文件。运行离线包验证副本时使用 `--local`，避免与本机开发项目冲突。

完成环境初始化后，在仓库根目录执行 `docker compose up -d --build`。服务为 api、web、mes-web；已有镜像可用 `docker compose up -d` 启动。api 镜像以现有 SQLBot 运行环境为基础，同时包含两套源码。开发环境只读挂载源码。

- SQLBot（5180）使用 `/api/v1/chat/question`。
- MESBot（5182）使用 `/api/v1/mes/chat/question`，入口在 `api_mesbot/routes.py`。纠错策略在 `api_mesbot/workflow.py`，每次尝试均复用基础 SQL 校验、过滤和执行；MES 工作簿预览与解析归属扩展。
- 部署变量 `SQLBOT_EXTENSION_ROUTER=api_mesbot.routes` 注册扩展。两端共享认证、权限、模型、基础提示词及 chat、chat_record、chat_log 数据表。数据库迁移由 api_sqlbot 管理。

## 前端开发

使用 Node.js 22 和 npm，在根目录运行以下命令。先用 README 中的脚本初始化环境。

```powershell
docker compose up -d api
cd web_sqlbot
npm install
npm run dev
```

打开 `http://127.0.0.1:5181`。Vite 默认代理到 `http://127.0.0.1:8100`。若修改了 API 映射端口，启动 Vite 前在当前终端设置 `$env:MESBOT_API_TARGET` 为对应地址。

在根目录执行 `docker compose up -d --build web` 可独立从 Vue 源码构建并更新 web，构建阶段运行 `vue-tsc -b` 和 Vite。需要快速与上游发布版对照时，在根目录的 `.env` 里设置 `MESBOT_WEB_TARGET=release`，再次运行相同命令即可使用配套镜像的预编译页面。切回 `source` 并重新构建即可恢复源码版。

## 后端开发

修改 Python 业务代码后，在根目录执行 `docker compose restart api`。数据库迁移由应用启动流程执行。新增 Python 依赖、升级 xpack 或修改图表服务时，需要按[运行镜像构建说明](agents/packaging.md)构建匹配的 SQLBot 镜像，并在 `.env` 中设置 `SQLBOT_IMAGE`。端口可通过 `MESBOT_WEB_PORT`、`MESBOT_API_PORT`、`MESBOT_MCP_PORT` 覆盖，修改后执行 `docker compose up -d`。

## 验证

1. 运行 `docker compose config -q` 检查配置，再运行 `docker compose ps` 检查 web 和 api。首次启动可用 `docker compose logs --tail 40 api` 查看数据库迁移。
2. 打开 web，在原版登录页登录。进入智能问数、数据源和仪表板，检查浏览器请求发往 web 所在端口。MCP 客户端单独连接 `http://127.0.0.1:8101/mcp`。
3. 使用已配置的测试模型及只读数据源验收问数。提问后核对生成的 SQL、执行结果、流式响应和图表。新实例从空库开始。
4. 浏览器自动化与分层测试命令见[浏览器测试说明](browser-testing.md)和[测试指南](agents/testing.md)。

SQLBot 的上游提交历史保留在本仓库中。项目交付、分支和标签由仓库根目录统一管理。
