import sqlite3
import time
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest
import sqlbot_xpack  # noqa: F401
from apps.agent.config import PresetConfig
from apps.agent.tools.report_total import count_plan, report_result
from apps.agent.tools.builtin import count_result
from apps.agent.cancellation import cancellable_query, query_timeout, QuestionStopped


def test_full_count_and_metrics():
    sql = "SELECT sn, process_id, elapsed_minutes FROM t WHERE allowed=1 ORDER BY sn LIMIT 2"
    query, full = count_plan(sql, "sqlite", 2, "过站耗时", True)
    assert "LIMIT" not in full and "ORDER BY" in full and "ORDER BY" not in query
    with sqlite3.connect(":memory:") as db:
        db.row_factory = sqlite3.Row
        db.executescript("""CREATE TABLE t(sn,process_id,elapsed_minutes,allowed);
           INSERT INTO t VALUES('a',1,1,1),('a',2,3,1),('b',1,5,1),('c',3,99,0);""")
        assert dict(db.execute(query).fetchone()) == dict(result_total=3,n_sn=2,n_process=2,avg_minutes=3,max_minutes=5)
        for projection in ("DISTINCT sn FROM t WHERE allowed=1","sn,COUNT(*) FROM t WHERE allowed=1 GROUP BY sn"):
            query,_ = count_plan("SELECT "+projection+" LIMIT 2","sqlite",2,"统计",True)
            assert dict(db.execute(query).fetchone()) == {"result_total":2}
    oracle,_ = count_plan('SELECT "t"."X" AS "sn" FROM "T" "t" ORDER BY "sn" FETCH FIRST 1000 ROWS ONLY',
                          "oracle",1000,"全部",True)
    assert 'r."sn"' in oracle and 'FETCH' not in oracle


@pytest.mark.parametrize("q", ["前1000条","Top 1000","最近一千条","仅返回1000行","first 1000"])
def test_business_limit(q):
    assert count_plan("SELECT id FROM t LIMIT 1000","sqlite",1000,q,True) is None


@pytest.mark.parametrize("suffix", ["LIMIT 10","LIMIT 1000 OFFSET 5","WHERE rownum <= 1000","; SELECT 2"])
def test_unsafe_to_expand(suffix):
    assert count_plan("SELECT id FROM t "+suffix,"sqlite",1000,"统计",False) is None


def test_oracle_rownum_only_at_outer_conjunction():
    sql = "SELECT sn FROM t WHERE site=1 AND ROWNUM <= 1000"
    query, full = count_plan(sql, "oracle", 1000, "最近7天过站记录", True)
    assert "ROWNUM" not in query.upper() and "site = 1" in full
    assert not count_plan(sql.replace("AND", "OR"), "oracle", 1000, "记录", True)
    assert not count_plan(sql, "oracle", 1000, "前1000条", True)
    assert not count_plan(sql, "oracle", 500, "记录", True)


def test_timeout_and_cancellation():
    conn = Mock()
    with pytest.raises(TimeoutError), query_timeout(.01), cancellable_query(conn):
        time.sleep(.05)
    conn.cancel.assert_called_once()
    with query_timeout(1), cancellable_query(conn):
        pass
    conn.cancel.assert_called_once()


@pytest.mark.parametrize("response", [2,3,1,TimeoutError,ValueError,QuestionStopped])
def test_fallback(monkeypatch,response):
    service = Mock(preset=PresetConfig(main_rows=2),current_assistant=None,question_run=None)
    service.workflow_state.count_sql = "SELECT COUNT(*) AS result_total FROM t"
    ctx = NS(service=service,session=Mock())
    driver = Mock(return_value={"data":[{"result_total":response}]})
    if isinstance(response,type):
        driver.side_effect = response
    monkeypatch.setattr("apps.db.db.exec_sql",driver)
    if response == QuestionStopped:
        with pytest.raises(QuestionStopped):
            count_result(ctx,shown=2)
    else:
        info = count_result(ctx,shown=2)
        if response in (2,3):
            assert info["total"] == response
        else:
            assert info["reason"] == ("timeout" if response == TimeoutError else "failed")


def test_switches():
    s = NS(preset=PresetConfig(main_rows=2,count_total=False,details=False), current_assistant=None,
           chat_question=NS(question="全部"),enable_sql_row_limit=True,workflow_state=NS(),
           executed_sql="SELECT id FROM t LIMIT 2",ds=NS(type="pg"))
    flow = Mock()
    assert report_result(flow,s,[{},{}])["reason"]=="disabled"
    assert "reached" not in report_result(flow,s,[{}])
    flow.tools.call.assert_not_called()
