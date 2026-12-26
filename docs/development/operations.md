# 开发、升级和验证

## 报表模板引用和可选模块

报表辅助问数开启时，候选报表默认引用 REPORT_SQL。仅当 MASTER_DETAIL 为 Y、DETAIL_SQL 非空且意图匹配时，选择 DETAIL_SQL。每份报表只向模型提供所选模板，沿用其依赖和权限检查。Oracle 模板符号提示与这一选择均独立于业务规则、明细查询开关。禁止在双关时回退到只判断 DETAIL_SQL 是否存在的旧逻辑。

关闭业务规则时跳过规则提示、强制校验、补列和规则联动。关闭明细查询时跳过原表明细与点击下钻。二者均关闭时，不添加规则或明细占位步骤。主表先完成字段映射，应用补列时保留主表原列的查看与导出，补充结果单列展示。

## 执行详情与本机交付约定

- 硬性要求：执行详情严格按真实执行顺序展示。以服务端步骤序号、时间和依赖为准，重试、补查、补列、联动均在实际发生处显示，不按模块固定排序，不把新增功能统一追加到末尾。交错步骤不得归并到先前阶段。主表和关联表等结果视图与实际执行事件区分。
- 规则筛选与提示注入放在 SQL 生成前，字段检查放在生成后执行前，补列、入口生成等放在主查询后实际发生处。标明模型生成轮次、程序补查和用户点击的区别。旧记录缺少证据时注明未记录，不根据当前配置推断历史。
- MESBot 本机开发默认在修改完成、相关验证通过后部署到 5182，无需再次等待用户提醒。用户指定仅讨论、暂不部署或其他目标时按当次要求执行。先核对实际服务、迁移版本和未完成问数，保护运行数据，迁移前备份，保留回退点。部署后核对服务健康、静态资源和变更入口，并更新本机进程。遇到阻塞要明确说明运行版本与未部署内容。

## 服务器部署包范围

开发机保留 Playwright 依赖和测试输出。服务器交付只取以下两部分，按清单选取，禁止整目录复制。

1. **项目代码**。从指定提交提取 api、web_mesbot 中构建和运行所需文件，包含迁移、依赖清单、Dockerfile、启动脚本、Nginx 配置，以及根目录 docker-compose.yaml 和 LICENSE。排除 .git、测试目录、node_modules、测试输出、开发文档、编辑器配置、日志、缓存和本机覆盖文件。
2. **运行数据快照**。单独受控交付与版本匹配的数据库一致性备份以及需要恢复的上传文件、附件、Excel 和图片。排除历史备份副本和运行日志。快照不进 Git 或镜像。恢复所需密钥和服务器环境变量通过安全渠道单独配置。

打包前核对目标机能否获取基础镜像与构建依赖。离线部署需提前备妥这些资源。交付前核对包内清单并在隔离环境验证恢复和启动。

## 启动和升级

首次安装按[项目说明](../../README.md)初始化。已有实例先备份 .env、本机覆盖文件和五个命名卷。核对项目名及 database、files、excel、images、logs 的实际挂载，禁止对同一个数据库卷并发启动两个 PostgreSQL。旧覆盖文件若含 web 的 legacy profile，仅移除该服务段，保留 api 环境和外部卷声明。

在仓库根执行以下命令。

~~~powershell
docker compose config -q
docker compose config --services
docker compose up -d --build
docker compose ps
~~~

服务应只有 api 和 mes-web。检查 8100 根路径健康、5182 工作台及登录加密脚本。前端发布用 docker compose up -d --build --no-deps mes-web。已挂载的 Python 业务代码更新后执行 docker compose restart api。启动脚本或运行环境变更需要重建 api。保留 /opt/sqlbot 数据路径。回退时使用升级前源码、镜像及匹配的覆盖配置，保留数据卷，不能执行 down -v。

## 自动验证

~~~powershell
npm --prefix tests/browser ci
npm --prefix tests/browser test
~~~

测试默认使用本机 Edge 与 5182，可用 PLAYWRIGHT_BASE_URL 指定隔离站点。浏览器测试模拟业务接口，不验证生产查询。后端构建好后可从根目录运行以下 PowerShell 命令，测试目录仅挂载到临时容器。

~~~powershell
docker run --rm --network none -v "$PWD/api/tests:/opt/sqlbot/app/tests:ro" --entrypoint python mesbot-api -B -m unittest tests/test_product.py tests/test_access.py tests/test_datasource_tables.py tests/test_feedback.py tests/test_recovery.py tests/test_report_catalog.py tests/test_retrieval.py tests/test_routes.py tests/test_schema_health.py tests/test_user_types.py
~~~

自定义 Compose 项目名时替换镜像名。报表数据库测试仅在已迁移的隔离库设置 MES_REPORT_PG_TEST=1。其他 pytest 用例见[测试约定](../agents/testing.md)。

## 测试账号初始化



部署时先运行 Alembic 升级到 084 或更高版本。可以在用户管理中创建测试用户1。首次部署如需通过命令行创建共享 test 账号，执行以下命令，密码在终端隐藏输入，至少 16 位。已有 test 或同名成员时会停止，不会重置或提升原账号。

    docker compose exec api python -c 'from getpass import getpass; from apps.system.create_reviewer import Session, engine, provision; db=Session(engine); provision(db, getpass("Password: ")); db.close()'

用户类型存储于 sys_user.mes_role，独立于工作空间。084 自动保留内置管理员及 083 已标记的测试用户1，其他账号默认为普通用户。降级回 083 会失去新增的管理员授权，只有默认空间的测试身份保留。测试完成后在用户管理中停用共享账号。
