import re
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


def query_part(row, intent):
    """Select a SQL reference independently of result drill-down and rule switches."""
    data = row.payload
    field = "REPORT_SQL"
    if (str(data.get("MASTER_DETAIL", "")).strip().upper() == "Y"
            and (data.get("DETAIL_SQL") or "").strip()):
        detail_requested = re.search(r"明细|明細|逐条|逐條|逐笔|逐筆|履历|履歷|哪些.{0,8}(?:SN|序列号)", intent, re.I)
        count_requested = re.search(r"数量|數量|多少|次数|次數|比率|良率|百分比", intent)
        serial_requested = re.search(r"序列[号號]|(?<![a-z0-9])SN(?![a-z0-9])", intent, re.I)
        if detail_requested or (serial_requested and not count_requested):
            field = "DETAIL_SQL"
    deps = data.get(field+"_TABLES") or data.get("MAPPED_TABLES","")
    return field, [n.strip().upper() for n in deps.split(",") if n.strip()]
