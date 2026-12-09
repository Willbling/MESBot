# MESBot

**面向制造执行系统（MES）的自然语言问数工作台。**

MESBot 基于 SQLBot 二次开发，面向生产、品质和工程人员。用户可以用中文查询工单、产出、不良和过站记录。系统结合工作空间授权的数据表、MES 报表示例和业务术语生成只读 SQL，并在工作台展示结果、生成的 SQL 和执行过程。上游项目为 [DataEase SQLBot](https://github.com/dataease/SQLBot)。

## 主要功能

- **生产问数**　选择数据源和模型，输入自然语言问题，在同一会话中补充条件或追问。结果支持查看 SQL、表格与适用的图表，并可导出 Excel。
- **MES 知识库**　维护报表示例、术语和 SQL 示例。报表示例支持 Excel 批量导入，可按数据源绑定。命中的报表及关联表会辅助生成本轮查询。
- **批量选表和导入备注**　通过备注工作簿一次选择相关数据表，并补充表和字段的业务说明。
- **执行追踪和 SQL 修订**　查看命中的报表、表结构和执行步骤。遇到可识别的字段或语法错误时，系统会根据错误和授权表结构尝试修订。

## 工作原理

```mermaid
flowchart TB
    user["业务用户"] -->|中文提问与追问| desk["MESBot 问数工作台"]
    desk --> prep["问数服务 · 问题补全与关键词提取"]
    prep --> retrieval["检索报表、术语和 SQL 示例，筛选授权表"]

    subgraph context["管理员维护的工作空间配置"]
        direction LR
        knowledge["报表示例 · 术语 · SQL 示例"]
        schema["数据源 · 表结构 · 字段备注"]
    end
    knowledge -.-> retrieval
    schema -.-> retrieval

    retrieval -->|问题、相关知识与表结构| model["大语言模型生成 SQL"]
    model --> validation["SQL 校验 · 表权限检查"]
    validation -->|只读查询| database[("MES 数据库")]
    database --> output["结果表格 · 图表 · 执行记录"]
    output -->|返回结果| desk

    classDef config fill:#edf7f6,stroke:#6a9e99,color:#173f3c;
    classDef data fill:#eef4fa,stroke:#7797b6,color:#172f4c;
    class knowledge,schema config;
    class database data;
```

报表示例里的历史 SQL 可以保留 MES 模板参数。问数服务会参考其字段和筛选逻辑，结合本轮问题生成独立查询。若提问是查找有哪些报表，工作台可直接返回匹配的报表目录。

## Docker 部署

准备 Git 和 Docker Compose v2。Windows 上使用 Docker Desktop 的 Linux 容器模式。构建时需要能访问容器镜像仓库和 npm 软件包仓库。

```sh
git clone https://github.com/Willbling/MESBot.git
cd MESBot
```

### 首次初始化

**Windows PowerShell**

```powershell
./scripts/init-env.ps1
```

**Linux shell**（需要 OpenSSL）

```sh
if [ ! -e .env ]; then
  (
    set -e
    umask 077
    set -C
    secret_key=$(openssl rand -hex 32)
    postgres_password=$(openssl rand -hex 32)
    printf 'SECRET_KEY=%s\nPOSTGRES_PASSWORD=%s\n' "$secret_key" "$postgres_password" > .env
  )
fi
```

初始化会生成 `.env`，用于保存本次部署的密钥和 PostgreSQL 密码。请将它与 Compose 数据卷一起备份。

### 构建并启动

在仓库根目录运行以下命令，启动共享后端及两套前端。首次构建完成后，用 `docker compose ps` 查看服务，等待 `api` 显示为 `healthy`。

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

暂停和恢复分别使用 `docker compose stop` 和 `docker compose start`。数据库、上传文件、图片和日志保存在 Compose 命名卷中。

### 默认访问端口

| 服务 | 本机地址 | 端口配置项 |
| --- | --- | --- |
| MESBot 问数工作台 | [127.0.0.1:5182](http://127.0.0.1:5182/) | `MESBOT_CLIENT_PORT` |
| 原版 SQLBot 控制台 | [127.0.0.1:5180](http://127.0.0.1:5180/) | `MESBOT_WEB_PORT` |
| FastAPI 后端 | `http://127.0.0.1:8100/api/v1` | `MESBOT_API_PORT` |
| MCP 服务 | `http://127.0.0.1:8101/mcp` | `MESBOT_MCP_PORT` |

默认端口均绑定在部署主机的 `127.0.0.1`。需要调整端口时，在根目录 `.env` 设置对应变量后重新运行 `docker compose up -d`。部署在另一台主机时，可通过 SSH 端口转发访问本机监听的页面。

## 基础使用

1. **首次登录**　打开原版 SQLBot 控制台。全新数据库的初始账号为 `admin`，初始密码为 `SQLBot@123456`。登录后修改密码。
2. **配置模型**　在「AI 模型配置」添加可用的模型，设置默认模型，并授权给使用它的工作空间。
3. **配置数据源**　进入「数据源」添加 MES 数据库连接，选中需要查询的表。已有 Excel 表和字段说明时，可通过「从备注 Excel 选表」批量维护。
4. **导入报表示例**　进入 MESBot 的「知识库 → 报表示例 → 批量导入」，下载模板并填写「生效数据源」「是否启用」。状态填写 `Y` 或 `N`。重复导入时，同一数据源下的相同报表编号会更新原记录。
5. **开始问数**　打开 MESBot 工作台，新建会话并选择数据源。例如询问「统计昨天各线别的过站数量」。查询完成后可以查看生成的 SQL 与执行详情，也可以接着问「只看 A 线」。

## 代码与文档

| 目录 | 职责 |
| --- | --- |
| [`web_mesbot/`](web_mesbot/) | MESBot 问数工作台及管理页 |
| [`api_mesbot/`](api_mesbot/) | MES 问数流程、报表示例和备注工作簿处理 |
| [`web_sqlbot/`](web_sqlbot/) | 原版 SQLBot 控制台 |
| [`api_sqlbot/`](api_sqlbot/) | 共享 API、数据权限和数据库迁移 |

- [MESBot 工作台使用说明](docs/mes-client.md)
- [开发、构建和验证](docs/mesbot-development.md)
- [完整文档目录](docs/README.md)

## 许可证

本项目基于 SQLBot 开发，保留原版控制台的标识和版权信息。许可证条款见 [LICENSE](LICENSE)。
