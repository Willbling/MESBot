# MESBot 问答反馈设计与维护

[用户使用说明](../product/feedback.md)

## 边界

工作台对已结束或已记录错误的问答提供反馈入口。前端入口在 web_mesbot/app.js，面板逻辑在 feedback.js，样式在 feedback.css。api/apps/transport/routes.py 注册 feedback/routes.py，feedback/store.py 负责表单校验和文件存取。沿用登录、会话权限和 PostgreSQL 问答记录，不创建反馈表，也不向模型发送反馈。原始案例必须经过人工核验才能用作标准答案。

## 接口

以下路径相对于 /api/v1/mes/feedback。C 为 chat.id，R 为 chat_record.id，A 为后端生成的附件 ID。使用工作台现有登录令牌。普通 JSON 响应沿用系统包装，附件按二进制下载。

| 请求 | 用途 |
| --- | --- |
| GET /{C} | 按记录 ID 返回已保存的 rating、revision，供历史列表恢复标记 |
| GET /{C}/{R} | 返回问题、提问时间、模型与数据源 ID、feedback。未填写时 feedback 为空对象 |
| PUT /{C}/{R} | multipart/form-data，payload 为 JSON 字符串，files 为可重复的新增文件字段。返回保存后的反馈 |
| DELETE /{C}/{R}?revision=当前版本 | 单独删除反馈、快照和附件 |
| GET /{C}/{R}/attachments/{A} | 验证会话、记录及当前附件清单后下载 |
| GET /{C}/{R}/options/{ds_id} | 校验工作空间、问答归属及已启用的数据源，返回报表名称和编号、表名、备注及最近结构检测状态 |

feedback-options.js 在浏览器内筛选当前记录数据源的候选。管理员可见该数据源中已配置的报表和表，普通用户仅获取已启用报表及问数可见且存在可用字段的表。接口不返回报表 SQL、字段明细或连接配置。状态取自 structure_status 的已保存检测快照。expected_tables 仍使用字符串，每张表一行，兼容旧反馈中的逗号、分号和换行。候选仅供提示，手工填写不会改变数据源配置或知识库。

首次提交示例，传入 multipart 的 payload 字段即可。

```json
{
  "revision": "",
  "rating": "partial",
  "issues": ["metric"],
  "expected_result": "按工序统计，同一工序内同一 SN 只计一次",
  "keep": []
}
```

更新是全量替换。传入上次读取的 revision，keep 列出保留的原附件 ID。缺失的旧附件在保存成功后移除。快捷评价也会先读取当前反馈。旧版本提交和删除被拒绝，避免覆盖其他人的编辑。写入者锁定对应的 ChatRecord 行，锁内重新读取文件版本。上传采用随机文件名，先写新附件和首次快照，再原子替换 feedback.json，最后清理移除的附件。文件操作与数据库事务不能整体回滚，中断后可能遗留未被清单引用的文件。

## 存储和字段

容器中默认路径为 `/opt/sqlbot/data/file/feedback/YYYY-MM/R/`，按记录创建月份分组。目录来自 settings.UPLOAD_DIR 和数据库记录。附件原名仅用于显示和下载，文件系统使用 attachments/ 下的随机 ID。不要公开挂载为静态目录。

| 文件 | 内容 |
| --- | --- |
| feedback.json | 当前反馈的完整表单、附件清单及版本 |
| context.json | 首次提交时采集的问答快照。后续编辑不刷新 |
| attachments/ | 上传的原始文件。每个文件不超过 20 MiB，总数不超过 10 |

两个 JSON 均包含 chat_id、chat_record_id、workspace_id、user_id 和 question_time。服务端验证用户与工作空间归属，拒绝访问不匹配的记录。共用账号无法按实际填写人隔离。恢复旧库后若记录号与遗留案例冲突，先由管理员核对归属和时间，切勿直接覆盖。

### feedback.json

| 字段 | 含义 |
| --- | --- |
| version / revision | 格式版本 1 和每次写入生成的并发控制版本 |
| created_at / updated_at | 首次写入和最近保存时间，使用 UTC |
| rating | correct 完全正确、partial 部分正确、incorrect 结果错误、failed 查询失败、unknown 无法判断或空字符串 |
| issues | 多选。intent 理解、filter 条件、data 结果、metric 口径、table 选表、field 字段、empty 空结果、incomplete 不完整、sql 执行、slow 耗时、display 展示、other 其他 |
| description / expected_result | 实际差异、预期结果 |
| report_name / report_id / expected_tables / expected_sql / notes | 报表名称与编号、参考表、正确 SQL 和其他信息 |
| user_name / employee_id / department / factory / category / frequency / rules | 姓名、工号、部门、厂区、业务场景、查询频率、特殊规则 |
| attachments | 附件对象数组，各项包含 id、name、size（字节）、category（用途） |

上传时 payload.file_categories 数组与本次新增的 files 按顺序一一对应，数量不匹配或出现未知值时拒绝写入。description 表示问题说明，expected_result 表示预期结果，expected_sql 表示正确 SQL，notes 表示其他补充信息。keep 中已有附件的用途保持不变。旧客户端未提供数组时，新增文件按 notes 保存。历史附件缺少 category 时显示在「其他补充信息」，不推断为正确答案。单份反馈四处合计最多 10 个附件。

### context.json

- chat_record 提供 question、datasource_id、model_id、extracted_keywords、expanded_keywords、generated_sql、error_message、execution_success、duration_ms。result_row_count 只统计已保存的结果行，可能受行数限制。数据源名称从当前工作空间读取。
- chat_log 通过 type=CHAT、pid=R 关联。COMPLETE_QUESTION 读取实际采用的 completion.question，缺失时沿用原问题。MATCH_REPORT 记录报表名称与编号。CHOOSE_TABLE 从结构文本提取表名。model 取日志的基础模型标识。缺失的历史信息允许为空。
- 不复制完整结果集、提示词或模型推理。问题、生成的 SQL、报错和手工上传的附件仍可能包含业务数据，按内部资料管理。

## 部署、备份及清理

1. 挂载 API 源码的开发环境执行 `docker compose restart api` 和 `docker compose up -d --build --no-deps mes-web`。离线部署需同步 API、前端静态文件（包括 feedback.js 和 feedback.css）和 nginx.conf。反馈上传路由允许 202 MiB 请求体，其他路径仍为 20 MiB。若有外层代理，也要检查该路由的上传限制。
2. 持久化目录属于 files 卷。26.12.11 离线部署包 data-sync/sync.py 的 VOLUMES 包含该卷。备份前暂停写入，成套保存数据库和 files 卷。恢复到隔离实例后抽查记录 ID、附件名、大小和下载内容。不要用不匹配的库和文件卷覆盖现有环境。
3. 删除会话后，反馈和附件仍留存在卷中。需要清理时，由维护人员核对申请人、工作空间、月份、记录 ID、问题和保留要求。确认原记录已删除并暂停相关写入，先核实目录位于 feedback 下且不含符号链接，仅移除确认过的单条案例目录。不要删除整月目录或 files 卷。备份副本按内部保留要求另行处理。
4. 目录空间不足或写入中断后，检查卷可写性、剩余容量及清单一致性。核对 attachments 文件与清单 ID，再处理残留临时文件。文件类型检查无法替代病毒扫描，勿直接执行附件或参考 SQL。

## 回归

- 后端在 api 目录运行 `python -m unittest discover -s tests -p test_feedback.py`，反馈用例使用临时 SQLite 和临时目录。
- 前端在 tests/browser 运行 `node node_modules/@playwright/test/cli.js test --config=mes-client.config.mjs`。设置 PLAYWRIGHT_BASE_URL 可指定测试站点。反馈用例使用合成数据，设置 FEEDBACK_DOCS=1 可重新生成使用说明截图。
- 部署后核对登录保护、历史回显、失败记录、重复编辑和附件下载。使用授权测试账号和非敏感资料验证真实环境，避免污染正式评测案例。
