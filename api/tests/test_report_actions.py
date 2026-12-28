"""Independent business domains exercise the same rules without a question matcher."""
from types import SimpleNamespace as NS
from unittest.mock import Mock

import orjson
import pytest
import sqlbot_xpack  # noqa: F401

from apps.agent.config import PresetConfig
from apps.agent.workflows.preset import WorkflowState
from apps.datasource.models.datasource import CoreDatasource
from apps.reports.actions import apply_knowledge, load_knowledge, visible, instructions
from apps.reports.relations import Catalog
from apps.reports.rules import RuleSet, Edit
from apps.reports.retrieval import report_hit


@pytest.fixture
def setup(monkeypatch):
    user = NS(oid=8, id=2)
    ds = CoreDatasource(oid=8, id=45, type="oracle", enabled=True)
    def table(id, name, fields):
        return NS(schema="TEST",table=NS(id=id,table_name=name),
                  fields=[NS(id=i,field_name=f) for i,f in enumerate(fields.split())])
    tables = [table(1,"EVENTS","JOB_ID ITEM_ID EVENT_TIME EVENT_ID"),
              table(2,"JOBS","JOB_ID ITEM_ID"),table(3,"ITEMS","ITEM_ID SKU")]
    monkeypatch.setattr("apps.datasource.crud.datasource.get_table_obj_by_ds",lambda *a:tables)
    monkeypatch.setattr("apps.datasource.crud.datasource.get_ds",lambda *a:ds)
    monkeypatch.setattr("apps.datasource.crud.permission.get_row_permission_filters",lambda *a,**kw:[])
    monkeypatch.setattr("apps.agent.config.load_preset",lambda s:PresetConfig())
    rules = Edit(version=1,rules=[
        dict(kind="lookup",name="物料",field="JOB_ID",output="SKU",
             path=[dict(table="JOBS",key="JOB_ID",value="ITEM_ID"),dict(table="ITEMS",key="ITEM_ID",value="SKU")])])
    saved = RuleSet(oid=8,datasource=45,version=1,rules=rules.model_dump()["rules"])
    master = NS(id=1,payload={"REPORT_ID":"R1","MASTER_DETAIL":"Y",
                "REPORT_SQL":"SELECT JOB_ID,COUNT(*) FROM TEST.EVENTS GROUP BY JOB_ID",
                "DETAIL_SQL":"SELECT EVENT_ID, EVENT_TIME FROM TEST.EVENTS WHERE JOB_ID = :job"})
    link = NS(id=2,payload={"REPORT_ID":"R2","REPORT_SQL":"SELECT ITEM_ID FROM JOBS WHERE JOB_ID=:job"})
    def scalar(stmt):
        params = stmt.compile().params
        return {"R1":master,"R2":link}.get(params.get("report_id_1"),saved)
    session = NS(scalar=scalar)
    state = WorkflowState()
    service = Mock(ds=ds, current_user=user, current_assistant=None, preset=PresetConfig(),
                  workflow_state=state, report_hits=[report_hit(master.payload, "", "oracle", {})],
                  question_run=None,record=NS(id=1))
    service.executed_sql = ("SELECT e.JOB_ID AS job, COUNT(*) AS qty FROM TEST.EVENTS e "
                            "WHERE e.EVENT_TIME >= 5 GROUP BY e.JOB_ID")
    state.knowledge = load_knowledge(service, session)
    rows = [{"job":"001","qty":5},{"job":"002","qty":2},{"job":"003","qty":6}]
    data = {"datasource":45,"data":rows,"report":{"version":1,"shown":3,"detail_limit":100}}
    record = NS(datasource=45,sql=service.executed_sql)
    monkeypatch.setattr("apps.chat.curd.chat.get_chat_record_for_user",lambda *a:record)
    driver = Mock(return_value={"data":[{"source_key":"001","mapped_value":"A","issue":0},
                                        {"source_key":"002","mapped_value":"B","issue":2}]})
    monkeypatch.setattr("apps.db.db.exec_sql",driver)
    return NS(**locals())


@pytest.mark.parametrize("rules", [False, True])
@pytest.mark.parametrize("details", [False, True])
def test_rule_gates(setup, monkeypatch, rules, details):
    from apps.agent.tools.report_details import visible_report
    from apps.reports.guidance import applicable, GuidanceSet

    f = setup
    apply_knowledge(f.service, f.session, f.data)
    f.record.data = orjson.dumps(f.data)
    f.service.preset = PresetConfig(details=details, business_rules=rules)
    monkeypatch.setattr("apps.agent.config.load_preset", lambda s: f.service.preset)
    audit = []
    loaded = load_knowledge(f.service, f.session, audit)
    expected = ["lookup"] if rules else []
    assert [a.rule.kind for a in loaded] == expected
    guidance = GuidanceSet(oid=8, version=1, rules=[dict(name="hint", text="show item", sources=[45])])
    f.service.chat_question = NS(question="test")
    assert bool(applicable(f.service, NS(scalar=lambda _: guidance), audit)) == rules
    assert bool(audit) == rules
    report = dict(f.data["report"], raw_scope=[1], links=[{"key":"job"}])
    view = visible_report(report, f.session, f.user)
    assert "raw_scope" not in view
    assert "links" not in view


@pytest.mark.parametrize("kind", ["link", "detail"])
def test_retired_actions_rejected(setup, kind):
    legacy = dict(kind=kind, name="legacy", field="JOB_ID", report="R1")
    with pytest.raises(ValueError):
        Edit(version=1, rules=[legacy])
    setup.saved.rules.append(legacy)
    assert [a.rule.kind for a in load_knowledge(setup.service, setup.session)] == ["lookup"]


def test_lookup_preserves_rows(setup):
    f = setup
    assert "auto_lookup" in instructions(f.state.knowledge)
    apply_knowledge(f.service, f.session, f.data)
    assert [row["sku"] for row in f.rows] == ["A", None, None]
    assert [row["qty"] for row in f.rows] == [5, 2, 6]
    assert f.data["report"]["added"][0]["conflicts"] == 1
    assert f.data["report"]["added"][0]["missing"] == 1
    assert visible(f.session, f.user, f.data)


@pytest.mark.parametrize("flag",["Y","N","","?"])
def test_report_role(flag):
    row = {"MASTER_DETAIL": flag, "REPORT_SQL": "SELECT 1", "DETAIL_SQL": "SELECT 2"}
    assert ("DETAIL_SQL" in report_hit(row, "", "oracle", {}).parts) == (flag == "Y")


def test_rules_postgres_versioning_and_workspace(setup, monkeypatch):
    import asyncio
    import os
    from fastapi import HTTPException
    from sqlmodel import Session
    from sqlalchemy import text
    from common.core.db import engine
    from apps.reports.routes import list_rules, save_rules
    if os.environ.get("MES_REPORT_PG_TEST") != "1":
        pytest.skip("isolated database required")
    f=setup
    with engine.connect() as connection, connection.begin() as tx:
        connection.execute(text("CREATE TEMP TABLE core_datasource ON COMMIT DROP AS SELECT * FROM public.core_datasource WITH NO DATA"))
        connection.execute(text("CREATE TEMP TABLE mes_report_rules (LIKE public.mes_report_rules INCLUDING ALL) ON COMMIT DROP"))
        connection.execute(text("INSERT INTO core_datasource(id, oid, type, enabled, name, configuration) VALUES (45,8,'oracle',true,'test','synthetic')"))
        with Session(bind=connection,join_transaction_mode="create_savepoint") as session:
            form=Edit(version=0,rules=f.saved.rules[:1])
            save=lambda:asyncio.run(save_rules.__wrapped__(session,f.user,45,form))
            assert save()["version"]==1
            assert asyncio.run(list_rules.__wrapped__(session,f.user,45))["rules"]==f.saved.rules[:1]
            with pytest.raises(HTTPException) as exc:
                save()
            assert exc.value.status_code==409
            with pytest.raises(HTTPException) as exc:
                asyncio.run(list_rules.__wrapped__(session,NS(oid=9),45))
            assert exc.value.status_code==404
            form.version=1
            form.rules=[]
            assert save()=={"version":2,"rules":[]}
        tx.rollback()


def test_required_fields_use_real_projection(setup):
    from apps.reports.actions import compile_rule, required_columns
    from apps.reports.rules import Rule
    f=setup
    config = Rule(kind="require",name="携带物料",field="JOB_ID",output="ITEM_ID")
    action = compile_rule(config,1,Catalog.load(f.session,f.user,f.ds))
    assert required_columns([action],"SELECT JOB_ID FROM EVENTS")
    assert required_columns([action],"SELECT JOB_ID AS id, 1 AS ITEM_ID FROM EVENTS")
    assert not required_columns([action],"SELECT JOB_ID, ITEM_ID AS part FROM EVENTS")
    assert not required_columns([action],"SELECT COUNT(*) FROM EVENTS")


def test_changed_wording_always_uses_model():
    from apps.agent.tools.builtin import generate_sql
    model = Mock(return_value=[{"content":"model sql"}])
    for q in ("帮我查一下维修表近3个月有哪些工单的维修数据","按工单汇总本月维修次数","按批次统计入库记录"):
        ctx=NS(service=NS(generate_sql=model,chat_question=NS(question=q)), session=object())
        assert list(generate_sql(ctx))==[{"content":"model sql"}]
        model.assert_called_with(ctx.session)
    assert model.call_count==3


def test_capped_main_query_uses_bound_keys(setup):
    f=setup
    f.service.executed_sql="SELECT * FROM ("+f.service.executed_sql+") WHERE ROWNUM <= 3"
    apply_knowledge(f.service,f.session,f.data)
    assert "links" not in f.data["report"]
    assert f.state.added_columns[0]["name"]=="物料"


def test_row_filters_block_catalog_and_history(setup,monkeypatch):
    f=setup
    apply_knowledge(f.service,f.session,f.data)
    f.record.data=orjson.dumps(f.data)
    f.driver.reset_mock()
    monkeypatch.setattr("apps.datasource.crud.permission.get_row_permission_filters",lambda *a,**kw:["scope"])
    assert not load_knowledge(f.service,f.session)
    assert not visible(f.session, f.user, f.data)
    f.driver.assert_not_called()


def test_guidance_is_source_scoped_and_auditable(setup):
    from apps.reports.guidance import GuidanceEdit, GuidanceSet, applicable
    f = setup
    f.service.chat_question = NS(question="检查上周工序")
    form = GuidanceEdit(version=0, rules=[
        dict(name="工序", text="按发生工序", keywords=["工序"], sources=[45, 46]),
        dict(name="未命中", text="other", keywords=["小时"], sources=[45]),
        dict(name="停用", text="disabled", enabled=False, sources=[45]),
        dict(name="其他库", text="private", sources=[46])])
    saved = GuidanceSet(oid=8, version=1, rules=form.model_dump()["rules"])
    audit = []
    result = applicable(f.service, NS(scalar=lambda _: saved), audit)
    assert result == [{"name":"工序", "guidance":"按发生工序"}]
    assert [a["status"] for a in audit] == ["prompt","keyword","disabled"]
    f.ds.oid = 7
    assert not applicable(f.service, NS(), [])
    with pytest.raises(ValueError):
        GuidanceEdit(version=0, rules=[dict(name="x",text="a",sources=[])])


def test_rule_usage_outcomes(setup):
    f = setup
    audit = []
    f.service.workflow_state.knowledge = load_knowledge(f.service, f.session, audit)
    assert len(audit) == 1 and all(entry["included"] for entry in audit)
    apply_knowledge(f.service, f.session, f.data)
    assert audit[0]["status"] == "added"
    assert "links" not in f.data["report"]


def test_guidance_postgres(setup):
    import asyncio
    import os
    from fastapi import HTTPException
    from sqlmodel import Session
    from sqlalchemy import text
    from common.core.db import engine
    from apps.reports.guidance import GuidanceEdit
    from apps.reports.routes import save_guidance, list_guidance
    if os.environ.get("MES_REPORT_PG_TEST") != "1":
        pytest.skip("isolated database required")
    with engine.connect() as conn, conn.begin():
        conn.execute(text("CREATE TEMP TABLE core_datasource(id bigint,oid bigint) ON COMMIT DROP"))
        conn.execute(text("INSERT INTO core_datasource VALUES(45,8),(46,8),(47,9)"))
        conn.execute(text("CREATE TEMP TABLE mes_rule_guidance (LIKE public.mes_rule_guidance INCLUDING ALL) ON COMMIT DROP"))
        with Session(bind=conn,join_transaction_mode="create_savepoint") as s:
            form = GuidanceEdit(version=0, rules=[dict(name="r",text="note",sources=[45,46])])
            save = lambda: asyncio.run(save_guidance.__wrapped__(s,setup.user,form))
            assert save()["version"] == 1
            assert not asyncio.run(list_guidance.__wrapped__(s, NS(oid=9)))["rules"]
            with pytest.raises(HTTPException) as exc:
                save()
            assert exc.value.status_code == 409
            form.version = 1
            assert save()["version"] == 2
            form.rules[0].sources = [47]
            with pytest.raises(HTTPException) as exc:
                save()
            assert exc.value.status_code == 404


def test_oracle_template_help_is_context_only():
    from apps.agent.workflow import MESQuestionService
    sql = "SELECT a.id FROM A a, B b [WHERE a.ts BETWEEN :T] AND a.id=b.id(+)"
    row = dict(REPORT_ID="R", REPORT_NAME="test", REPORT_SQL=sql)
    svc = NS(preset=PresetConfig(), current_assistant=None, ds=NS(type="oracle"), chat_question=NS(data_training=""),
             report_hits=[report_hit(row, "", "oracle", {})])
    MESQuestionService.append_report_references(svc, [], 1)
    prompt = svc.chat_question.data_training
    assert sql in prompt and "外连接" in prompt and "必须明确两端" in prompt
    svc.preset = PresetConfig(business_rules=False, details=False)
    svc.chat_question.data_training = ""
    MESQuestionService.append_report_references(svc, [], 1)
    assert svc.chat_question.data_training == prompt


@pytest.mark.parametrize("rules", [True, False])
@pytest.mark.parametrize("details", [True, False])
def test_report_reference_independent_of_result_actions(rules, details):
    from apps.agent.workflow import MESQuestionService

    data = dict(REPORT_ID="R", REPORT_NAME="report", REPORT_SQL="SELECT id FROM jobs",
                DETAIL_SQL="SELECT sn FROM events", MAPPED_TABLES="JOBS, EVENTS")
    svc = NS(preset=PresetConfig(business_rules=rules, details=details), current_assistant=None,
             ds=NS(type="oracle"), chat_question=NS(data_training=""))
    for flag in ("N", "", "?", "Y", " y "):
        data["MASTER_DETAIL"] = flag
        hit = report_hit(data, "hit", "oracle", {})
        svc.report_hits = [hit]
        svc.chat_question.data_training = ""
        MESQuestionService.append_report_references(svc, [], 1)
        prompt = svc.chat_question.data_training
        both = flag.strip().upper() == "Y"
        assert data["REPORT_SQL"] in prompt
        assert (data["DETAIL_SQL"] in prompt) == both
        assert hit.dependencies == (["EVENTS", "JOBS"] if both else ["JOBS"])
        assert MESQuestionService.selection_sources(svc, "")["reports"] == [data[k] for k in hit.parts]


def test_segment_dependency_gates_and_fallbacks():
    data = dict(REPORT_ID="R", REPORT_NAME="r", MASTER_DETAIL="Y", REPORT_SQL="SELECT id FROM jobs",
                DETAIL_SQL="SELECT count(*) FROM events", MAPPED_TABLES="JOBS, EVENTS")
    for part in ("REPORT_SQL", "DETAIL_SQL"):
        check = {"issues": [{"part": part, "code": "missing_table"}]}
        hit = report_hit(data, "", "oracle", check)
        assert hit.dependencies == (["JOBS"] if part == "DETAIL_SQL" else [])
        assert part in hit.skipped
        assert not report_hit(dict(data, **{part: " "}), "", "oracle", {}).parts.get("DETAIL_SQL")
    assert not report_hit(data, "", "oracle", {}, catalog_only=True).parts
    data.update(REPORT_SQL="SELECT 1", REPORT_SQL_TABLES="JOBS", MASTER_DETAIL="N")
    assert report_hit(data, "", "oracle", {}).dependencies == ["JOBS"]
    data.pop("REPORT_SQL_TABLES")
    assert not report_hit(data, "", "oracle", {}).dependencies
    data.pop("DETAIL_SQL")
    assert report_hit(data, "", "oracle", {}).dependencies == ["EVENTS", "JOBS"]


def test_main_schema_unchanged_after_rule_lookup():
    from apps.reports.actions import enriched_schema
    schema = dict(columns=[dict(value="job", name="作业")])
    enriched = enriched_schema(schema, [dict(value="sku", name="物料")], "auto")
    assert [c["name"] for c in enriched["columns"]] == ["作业", "物料"]
    assert len(schema["columns"]) == 1


def test_extended_rule_matches_once_and_records_position(setup):
    from apps.agent.tracing import ExecutionTrace
    from apps.chat.models.chat_model import OperationEnum
    f = setup
    f.service.chat_question = NS(question="show batch")
    f.saved.rules[0].update(text="Show linked SKU", keywords=["BATCH"])
    f.service.execution_trace = trace = ExecutionTrace(index=5, attempt=1)
    audit = []
    f.state.knowledge = load_knowledge(f.service, f.session, audit)
    assert instructions(f.state.knowledge).count("Show linked SKU") == 1
    f.service._start_step.side_effect = lambda **kw: NS(**trace.start(kw["operate"], True))
    apply_knowledge(f.service, f.session, f.data)
    assert audit[0]["events"][0]["after"] == 6
    assert audit[0]["events"][0]["status"] == "added"
    assert not trace.lookup_active
    log = f.service._end_step.call_args.kwargs["log"]
    assert log.tool_name == "rule_lookup" and log.attempt_no is None
    assert trace.start(OperationEnum.EXECUTE_SQL, True)["attempt_no"] == 1
    f.service.chat_question.question = "other"
    assert all(a.rule.kind != "lookup" for a in load_knowledge(f.service, f.session))


def test_convert_guidance_to_bound_rule(setup):
    import asyncio
    import os
    from sqlalchemy import text
    from sqlmodel import Session
    from common.core.db import engine
    from apps.reports.routes import CombinedEdit, save_rules, list_guidance
    if os.environ.get("MES_REPORT_PG_TEST") != "1":
        pytest.skip("isolated database required")
    with engine.connect() as conn, conn.begin():
        conn.execute(text("CREATE TEMP TABLE core_datasource ON COMMIT DROP AS SELECT * FROM public.core_datasource WITH NO DATA"))
        conn.execute(text("INSERT INTO core_datasource(id,oid,type,enabled,name,configuration) VALUES (45,8,'oracle',true,'test','synthetic')"))
        for table in ("mes_rule_guidance", "mes_report_rules"):
            conn.execute(text(f"CREATE TEMP TABLE {table} (LIKE public.{table} INCLUDING ALL) ON COMMIT DROP"))
        with Session(bind=conn,join_transaction_mode="create_savepoint") as s:
            form = CombinedEdit(version=0, rules=setup.saved.rules[:1], guidance=dict(version=0,rules=[]))
            result = asyncio.run(save_rules.__wrapped__(s,setup.user,45,form))
            assert result["version"] == 1
            assert result["guidance"] == asyncio.run(list_guidance.__wrapped__(s,setup.user))
