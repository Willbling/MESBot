from dataclasses import dataclass
from sqlalchemy import select
from sqlalchemy.orm import defer
from apps.ai_model.embedding import EmbeddingModelCache
from apps.ai_model.query_embedding import embed_query, QueryEmbeddingUnavailable
from apps.data_training.models.report_example import ReportExample
from types import SimpleNamespace
from common.utils.utils import SQLBotLogUtil
from apps.reports.catalog import match_reports, NAMES


def retrieve(session, oid, ds_id, question, terms, config):
    scope = (ReportExample.oid==oid, ReportExample.datasource==ds_id, ReportExample.enabled.is_(True))
    # Avoid loading every report's full SQL templates to score a question.
    fields = [ReportExample.payload[name].as_string().label(name) for name in NAMES]
    index = session.execute(select(ReportExample.id, ReportExample.report_id, ReportExample.search_text,
                                   *fields).where(*scope)).mappings()
    rows = [SimpleNamespace(id=item["id"], report_id=item["report_id"], search_text=item["search_text"],
                            payload={k:item[k] for k in NAMES}) for item in index]
    scores = {}
    if rows and config.enabled and session.scalar(select(ReportExample.id).where(*scope, ReportExample.embedding.is_not(None)).limit(1)):
        try:
            with session.begin_nested():
                vector = embed_query(EmbeddingModelCache.get_model(), question, stage="report")
                distance = ReportExample.embedding.cosine_distance(vector)
                hits = session.execute(select(ReportExample.id, distance).where(*scope,
                    distance <= 1-config.report_similarity).order_by(distance, ReportExample.id).limit(config.report_top_count))
                scores = {key:1-d for key,d in hits}
        except QueryEmbeddingUnavailable:
            pass
        except Exception:
            SQLBotLogUtil.warning("Report vector matching unavailable; using literal candidates", exc_info=True)
    hits = match_reports(rows, question, terms, scores, config.report_reference_count)
    if not hits:
        return []
    selected = session.scalars(select(ReportExample).options(defer(ReportExample.embedding)).where(
        *scope, ReportExample.id.in_([row.id for row, _ in hits])))
    by_id = {row.id:row for row in selected}
    return [(by_id[row.id], reason) for row, reason in hits if row.id in by_id]


def reference_payload(data):
    """Keep the management catalog intact; scope health checks to eligible templates."""
    scoped = data.copy()
    # A legacy union cannot identify which table belongs to which SQL.
    if (data.get("DETAIL_SQL") or "").strip() or data.get("DETAIL_SQL_TABLES"):
        scoped.pop("MAPPED_TABLES", None)
    if not (data.get("REPORT_SQL") or "").strip():
        scoped.pop("REPORT_SQL", None)
        scoped.pop("MAPPED_TABLES", None)
    if ("REPORT_SQL" not in scoped or str(data.get("MASTER_DETAIL", "")).strip().upper() != "Y"
            or not (data.get("DETAIL_SQL") or "").strip()):
        scoped.pop("DETAIL_SQL", None)
    return scoped


@dataclass
class ReportHit:
    payload: dict
    reason: str
    parts: dict[str, list[str]]
    skipped: dict[str, str]

    @property
    def dependencies(self):
        return sorted({name for names in self.parts.values() for name in names})

    def trace(self, check):
        return {"报表": self.payload["REPORT_NAME"], "编号": self.payload["REPORT_ID"], "命中": self.reason,
                "主从标志": self.payload.get("MASTER_DETAIL") or "", "查询": list(self.parts),
                "关联表": self.dependencies, "分段依赖": self.parts, "跳过原因": self.skipped,
                "模板字符数": {k: len(self.payload[k]) for k in self.parts}, "依赖检测": check}


def report_hit(data, reason, dialect, check, *, catalog_only=False):
    from apps.datasource.schema_health import report_dependencies

    scoped = reference_payload(data)
    parts, skipped = {}, {}
    for key in ("REPORT_SQL", "DETAIL_SQL"):
        if catalog_only:
            skipped[key] = "仅查询报表目录"
        elif not (data.get(key) or "").strip():
            skipped[key] = "模板为空"
        elif key == "DETAIL_SQL" and "REPORT_SQL" not in parts:
            skipped[key] = "主查询不可用"
        elif key not in scoped:
            skipped[key] = "未开启主从"
        elif any(issue["part"] in ("", key) and issue["code"] not in ("pending", "unreachable")
                 for issue in check.get("issues", ())):
            skipped[key] = "依赖检测未通过"
        else:
            parts[key] = []
    for (owner, table), key in report_dependencies(scoped, "", dialect):
        if key in parts:
            parts[key].append(f"{owner}.{table}" if owner else table)
    return ReportHit(data, reason, parts, skipped)
