# MESBot 开发进度与建议

## 当前基线

2026-12-18，基于 ab4b7d76 收敛为一个工作台和一个 API。原版 5180 页面、/console/、仪表盘、助手应用和产品 MCP 入口退役。存量数据库的表和迁移保留。现用管理组件与问数工作台一起发布。

| 需求 | 入口 | 职责 |
| --- | --- | --- |
| 聊天和空间 | web_mesbot/app.js、workspace.js | 会话、流式事件、角色与空间切换 |
| 可视化和导出 | web_mesbot/results.js、plots.js | 中文列名、排序、图表和导出。图表在浏览器渲染 |
| 管理页 | web_mesbot/management/src/router/index.ts | 九个管理视图。管理框架隔离 Vue 样式，沿用当前标签页的会话 |
| 传输和权限 | api/main.py、apps/api.py、apps/system/middleware | 统一注册路由、登录、工作空间权限和测试用户只读限制 |
| 问数编排 | apps/transport/routes.py → apps/agent/workflow.py | 补全、检索、生成、纠错与进度事件 |
| 会话和执行 | apps/chat、apps/db、apps/datasource | 历史、模型调用、SQL 校验、查询与驱动适配 |
| 知识库 | apps/reports、apps/terminology、apps/data_training | 报表、术语和 SQL 示例。大表筛选在 apps/agent/retrieval.py |
| 模型与授权 | apps/ai_model、apps/system | 模型适配、用户、空间策略、参数 |
| 反馈 | [接口和存储](feedback.md) | 反馈、附件和离线导出 |
| 后台任务 | common/utils/metadata_scheduler.py | 元数据向量任务，参见[向量配置决策](../adr/0001-runtime-embedding-configuration.md) |

后端相对路径均以 api 为根。新增查询工具应复用数据源授权和 SQL 校验。模型、数据库驱动与 HTTP 处理分开维护。新领域有实际调用再建包。

## 保留依赖

固定摘要的基础镜像提供 Python、数据库驱动、PostgreSQL、向量模型和已发布的 xpack。审计库启动时导入 apps/dashboard/models/dashboard_model.py 中的 CoreDashboard。删除该映射会导致启动失败。部分旧数据结构和助手参数仍由共享查询代码引用。不要直接删除数据库列。

## 验证记录

- 2026-12-18 在断网临时 PostgreSQL 实例完成空库迁移，43 项测试通过，覆盖身份与权限、工作空间、报表工作簿、反馈和问数恢复。
- 另运行 41 项模型配置、分页、日期导入、锁与入口检查，其中 2 项入口检查同上。341 个 Python 源文件通过语法解析。
- 22 项 Edge 回归使用模拟业务接口，覆盖管理页、空间切换、初始改密、问数与反馈。退役页面的专项测试随入口移除，保留权限拒绝、旧入口不可达及工作台执行错误展示检查。
- 未做全量 pytest、真实模型调用、生产数据库问数或备份恢复演练。

## 下一步

1. 在授权的测试数据源上验收真实问数、Excel 导出和模型策略。对照旧版本记录准确率和延迟。
2. 把 chat/task/llm.py 中会话持久化和模型调用分开，先补足重试与取消覆盖，再移除剩余兼容参数。
3. 评估独立运行时镜像。先验证登录、审计、Oracle 驱动、向量初始化和存量库升级，再替换基础镜像。

[构建与验证](operations.md) · [工程指南](../agents/project.md) · [术语](../CONTEXT.md)
