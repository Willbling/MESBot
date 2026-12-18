# 开发、升级和验证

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
