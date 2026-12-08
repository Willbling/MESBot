# MESBot

基础后端位于 `api_sqlbot/`，MES 专属问数入口和备注工作簿解析位于 `api_mesbot/`，MES 生产问数前端位于 `web_mesbot/`，原版 SQLBot 控制台位于 `web_sqlbot/`。

已初始化环境后，在仓库根目录运行 `docker compose up -d --build`，即可启动一个 API 容器和两个前端。

[启动与文档目录](docs/README.md)

[打开 MESBot 工作台](http://127.0.0.1:5182) · [独立客户端开发说明](docs/mes-client.md)
