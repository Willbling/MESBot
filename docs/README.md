# MESBot

MESBot 是基于 SQLBot 的本地开发项目。一个 Git 仓库维护共享后端和原版 Vue 控制台。当前控制台用于智能问数、数据源和模型管理，以及原有功能回归。独立的 MESBot 工作台用于生产问数，原版控制台用于管理和回归。

## 首次启动

在项目根目录运行以下 PowerShell 命令，需要 Docker Desktop 使用 Linux 容器。

```powershell
./scripts/init-env.ps1
docker compose up -d --build
docker compose ps
```

后端状态变为 `healthy` 后，打开 [原版控制台](http://127.0.0.1:5180)。新数据库的上游初始登录是 `admin` / `SQLBot@123456`。首次使用请修改密码，并在设置中配置用于问数的模型和有读取权限的数据源。

| 服务 | 本机端口 | 用途 |
| --- | --- | --- |
| mes-web | 5182 | [MESBot 生产问数工作台](http://127.0.0.1:5182) |
| web | 5180 | 独立 Nginx 提供 Vue 页面，同源转发 API、上传、流式响应及助手脚本 |
| api | 8100 | FastAPI，接口前缀为 `/api/v1` |
| MCP | 8101 | [MCP 事件流入口](http://127.0.0.1:8101/mcp) |
| Vite | 5181 | 使用前端源码热更新时手动启动 |

`docker compose stop` 暂停，`docker compose start` 恢复。Compose 项目名为 `mesbot`，数据库、上传文件、图片和日志保存在各自的命名卷中。初始化脚本生成的本地 `.env` 应与这些卷一起备份。原 SQLBot 实例的数据源、术语、示例和模型凭据需要在新环境单独配置。

## 开发入口

- [MESBot 独立前端使用与开发](mes-client.md)

- [前后端开发、构建和验证](mesbot-development.md)
- [领域词汇](CONTEXT.md) · [工程约定](agents/project.md)
- [SQLBot 上游说明](README.SQLBot.md) · [许可证](../LICENSE)

源码起点为 SQLBot `527885933a6b19079ddf7537c0a8339c7a2739fb`。原版控制台保留 SQLBot 标识及版权信息。

## 专项开发文档

- [后端开发](api-development.md) · [浏览器回归](browser-testing.md)
- [贡献指南](CONTRIBUTING.md) · [开发用 MCP](codex-mcp.md) · [图表服务](agents/g2-ssr.md)
