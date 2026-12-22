import sqlbot_xpack  # noqa: F401
import pytest

from apps.agent.metrics import guidance, metric_intent, review


def check(text, sql):
    return review(sql, "oracle", metric_intent(text))


def test_booking_ranking():
    q = "按门店统计取消率最低的前 3 名"
    assert "直接展示" in guidance(metric_intent(q))
    assert check(q, "SELECT shop, SUM(n) FROM bookings GROUP BY shop ORDER BY SUM(x)/SUM(n)")
    assert not check(q, "SELECT shop, SUM(x)/NULLIF(SUM(n),0) r FROM bookings GROUP BY shop ORDER BY r")
    assert not check(q + "只返回门店", "SELECT shop FROM bookings ORDER BY x/n")


def test_missing_denominator():
    sql = "SELECT NVL(SUM(x)/NULLIF(SUM(n),0),0) AS rate FROM bookings"
    assert check("求取消率", sql)
    assert not check("求取消率，空值按零", sql)
    assert not check("求取消率", "SELECT SUM(NVL(x,0))/NULLIF(SUM(n),0) FROM bookings")


def test_preserve_unmatched_dimensions():
    q = "按地区统计订单数量"
    sql = "SELECT d.label, COUNT(b.id) FROM bookings b JOIN regions d ON d.id=b.region {} GROUP BY d.label"
    assert check(q, sql.format(""))
    assert not check(q, sql.format("WHERE d.enabled=1"))
    assert not check(q, sql.replace("JOIN", "LEFT JOIN").format(""))
    assert not check(q+"仅匹配", sql.format(""))
    assert not check(q, "SELECT COUNT(*) FROM bookings b WHERE EXISTS (SELECT 1 FROM regions d WHERE d.id=b.region)")


@pytest.mark.parametrize("question,sql", [
    ("统计去重人数", "SELECT COUNT(member) FROM bookings"),
    ("消费占比", "SELECT n/SUM(n) OVER () FROM (SELECT n FROM bookings ORDER BY n LIMIT 3) t"),
    ("统计数量", "SELECT SUM(n) FROM bookings CROSS JOIN items"),
])
def test_risks(question, sql):
    assert check(question, sql)


def test_equivalent_forms_and_unsupported():
    assert not check("去重人数", "SELECT COUNT(*) FROM (SELECT DISTINCT member FROM bookings)")
    assert not check("每个地区的销量", "SELECT (")
    assert not guidance(metric_intent("bookings"))


def test_validation_after_permissions_and_one_revision(monkeypatch):
    from types import SimpleNamespace
    from apps.agent.workflow import MESQuestionService, MetricRevision, OperationEnum, LLMService

    service = object.__new__(MESQuestionService)
    service.ds = SimpleNamespace(type="oracle")
    from unittest.mock import Mock
    session = Mock()
    service.record = SimpleNamespace(id=11)
    log = SimpleNamespace(id=33, step_meta={})
    service.current_logs = {OperationEnum.GENERATE_SQL: log}
    state = service.workflow_state
    state.attempt = 1
    state.metric_ops = {"ratio", "rank"}
    sql = "SELECT a FROM bookings ORDER BY a/b"
    monkeypatch.setattr(LLMService, "validate_candidate", lambda *_: (sql, ["bookings"]))
    with pytest.raises(MetricRevision):
        service.validate_candidate(session, "")
    assert log.step_meta["metric_revision"]
    assert service.validate_candidate(session, "") == (sql, ["bookings"])
    assert not log.step_meta["metric_revision"]
    session.execute.assert_called_once()
    session.commit.assert_called_once()

    def reject(*args):
        raise PermissionError()

    monkeypatch.setattr(LLMService, "validate_candidate", reject)
    with pytest.raises(PermissionError):
        service.validate_candidate(session, "")


def test_aggregate_and_filter_grain():
    import sqlite3

    db = sqlite3.connect(":memory:")
    try:
        db.executescript("""
            CREATE TABLE orders (id INTEGER, region INTEGER, sold INTEGER, returned INTEGER);
            CREATE TABLE labels (id INTEGER, label TEXT);
            CREATE TABLE tags (id INTEGER, tag TEXT);
            INSERT INTO orders VALUES (1,1,10,2),(2,2,0,0),(3,3,4,0),(4,4,4,0);
            INSERT INTO labels VALUES (1,'East'),(1,'East'),(2,'East');
            INSERT INTO tags VALUES (1,'x'),(1,'x'),(2,'x'),(3,'x'),(4,'x');
        """)
        sql = """
            SELECT o.region, d.label, SUM(o.sold), SUM(o.returned)*1.0/NULLIF(SUM(o.sold),0)
            FROM orders o LEFT JOIN (SELECT DISTINCT id,label FROM labels) d ON d.id=o.region
            WHERE EXISTS (SELECT 1 FROM tags t WHERE t.id=o.id AND t.tag='x')
            GROUP BY o.region,d.label ORDER BY o.region
        """
        assert not check("按地区统计退货率", sql)
        assert db.execute(sql).fetchall() == [
            (1, "East", 10, 0.2), (2, "East", 0, None), (3, None, 4, 0.0), (4, None, 4, 0.0)
        ]
    finally:
        db.close()
