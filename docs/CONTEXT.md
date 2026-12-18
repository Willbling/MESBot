# MESBot

SQLBot 让业务用户用自然语言提问，基于已配置的数据源生成并安全执行 SQL，然后返回数据、图表、分析和后续问题建议。

## Language

### 工作空间与数据

**Workspace / 工作空间**:
用户、会话、数据源、模型等 SQLBot 资源的隔离边界。
_Avoid_: Organization、tenant

**Workspace ID / 工作空间 ID**:
工作空间的标识。历史上的 `oid` 和 `workspace_id` 字段表示同一个概念。
_Avoid_: 把 `oid` 理解成独立的组织概念

**System Admin / 系统管理员**:
内置的系统级管理员账号，拥有全部管理能力，不属于工作空间角色体系。
_Avoid_: Workspace Admin

**Workspace Admin / 工作空间管理员**:
工作空间内拥有管理能力的成员角色，由成员权重非零标识。
_Avoid_: System Admin

**Datasource / 数据源**:
已配置的外部数据源，以及 SQLBot 用于生成查询的表、字段、关系和 embedding 等元数据。
_Avoid_: Database、connection

**Excel Datasource / Excel 数据源**:
上传的 Excel/CSV 物化到内置库后按 PostgreSQL 处理的导入型数据源。
_Avoid_: 外部连接型数据源、内存数据源

**Dynamic Datasource / 动态数据源**:
高级应用每次会话从宿主 API 实时拉取的数据源，不落库。
_Avoid_: 内置数据源、普通数据源

**Table Relation / 表关系**:
人工在关系图上维护的表关联，为多表查询提供 JOIN 上下文。
_Avoid_: 外键约束（数据库层的约束）

**SQL Example / SQL 示例**:
用于引导 SQL 生成的“问题 + SQL”示例，必须归属于一个数据源或一个高级应用。
_Avoid_: Data training、training data

**Terminology / 术语**:
业务词或短语的解释，由主词和同义词构成，用于提升问题和表结构理解。
_Avoid_: Custom prompt、SQL example

**Custom Prompt / 自定义提示词**:
附加在模型任务上的场景指令，按任务环节（生成 SQL、分析、预测）分类，可按工作空间、数据源或高级应用生效。
_Avoid_: Terminology、SQL example

**Knowledge Scope / 知识作用域**:
术语、SQL 示例和自定义提示词生效的边界：工作空间、数据源或高级应用。高级应用是独立知识域，不继承工作空间级知识。
_Avoid_: 权限——作用域决定向模型注入哪些知识，权限决定用户能访问哪些数据

**Question Completion / 问题补全**:
结合相关会话历史补足本轮省略的查询意图，延续仍适用的条件，按本轮明确要求替换或撤销旧条件，话题改变时不沿用旧话题条件。结果仅在当前问数任务内用于检索准备，不覆盖原始提问或 SQL 生成历史，也不授予访问权限。
_Avoid_: 关键词提取、改写用户原话、保证形式化语义等价

**Knowledge Retrieval / 知识召回**:
根据问题匹配相关术语和 SQL 示例，为问数提供业务解释与查询示例。字面匹配与向量匹配是补充关系。
_Avoid_: 自定义提示词注入、全系统向量化

**Table Selection / 表筛选**:
从当前可访问的候选表中选择与问题相关的表，为生成 SQL 提供表结构上下文。
_Avoid_: 表权限——筛选不授予访问权限

**Datasource Preselection / 数据源预筛选**:
在自动选择数据源之前，缩小与问题相关的数据源候选范围。
_Avoid_: 数据源选择结果——预筛选结果仍是候选集合

**Row Permission / 行权限**（xpack）:
对表追加的行级过滤条件；同一表命中多条时取 AND，经改写 SQL 执行。
_Avoid_: Column Permission

**Column Permission / 列权限**（xpack）:
从可见字段中剔除指定列；同一表命中多条时求交，作用于提供给模型的表结构。
_Avoid_: Row Permission

**Base Model / 基础模型**:
实际调用供应商 API 时使用的模型标识。
_Avoid_: 模型名称（仅显示用，与基础模型无强制关系）

**Default Model / 默认模型**:
默认模型分为系统默认模型和工作空间默认模型。系统默认模型全局唯一；工作空间默认使用它并允许穿透空间授权，也可显式指定一个已授权模型。工作空间启用指定模型但 ID 留空时，禁止该空间所有问数入口的模型调用。显式指定模型时必须验证空间授权。

**Workspace Model Policy / 工作空间模型策略**:
仅系统管理员配置，由 `sys_workspace.enable_custom_model` 和 `custom_model` 持久化。失效的指定 ID 保留，调用时报错、不回退；有效的显式指定模型可替代失效的空间默认模型。策略与授权在每次新操作时读取，正在执行的操作沿用启动时选定的模型。

### 会话

**Chat / 会话**:
用户在一个工作空间内连续提出数据问题的对话。
_Avoid_: Assistant、dashboard

**Chat Origin / 会话来源**:
会话创建入口的溯源标记：页面、MCP 或小助手。
_Avoid_: 助手目标域名（Assistant Domain）

**Chat Record / 会话记录**:
一次问题执行的可持久化结果，包含问题、生成 SQL、查询结果、图表配置、错误以及关联的后续记录。
_Avoid_: Chat

**Opening Record / 开场记录**:
助手会话开始时自动创建的占位记录，无提问，承载数据源配置的推荐问题；不是一次真实的问答。
_Avoid_: 会话中第一条问答记录

**Analysis / 分析**:
基于既有问题结果的模型生成解读。
_Avoid_: Prediction

**Prediction / 预测**:
基于既有问题结果的模型生成前瞻性估计。
_Avoid_: Analysis

**Recommended Problem / 推荐问题**:
与数据源关联的已配置问题。
_Avoid_: Guess question

**Guess Question / 猜测问题**:
由模型根据会话上下文推测的后续问题。
_Avoid_: Recommended problem
