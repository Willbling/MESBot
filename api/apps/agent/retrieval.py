"""MES table retrieval: preserve complete intent for vectors and score event evidence locally."""
import json
import re
from collections import Counter, deque
from time import monotonic

from apps.datasource.embedding.table_embedding import calc_keyword_score, calc_table_embedding

_SEPARATORS = re.compile(r"[,，、;；\n]+")
_MEASURE = re.compile(r"(?:的)?(?:次数|数量|笔数|总数|件数|记录数|明细)$")
_REFERENCE = re.compile(r"代码表|字典|配置表|^(维护|定义|配置).{0,15}(代码|类型|规则)")
_EVENT = re.compile(r"记录|明细|流水|履历|事件")


def keywords(text):
    text = text.strip()
    fence = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", text, re.I | re.S)
    if fence:
        text = fence[1]
    if text.startswith("["):
        try:
            items = json.loads(text)
        except ValueError:
            items = None
        if isinstance(items, list):
            text = ",".join(x for x in items if isinstance(x, str))
    return ",".join(dict.fromkeys(x.strip() for x in _SEPARATORS.split(text) if x.strip()))


def subjects(question, terms):
    result = []
    for term in keywords(terms).split(","):
        stem = _MEASURE.sub("", term)
        if stem != term and len(stem) >= 2:
            result.append(stem)
    # Handles absent keywords, and models emitting “维修” and “次数” separately.
    for match in re.finditer(r"(?:的|统计|查询|查看|^)([\u4e00-\u9fff]{2,8}?)(?:次数|笔数|记录数)", question):
        stem = match[1].rsplit("的", 1)[-1]
        if len(stem) >= 2:
            result.append(stem)
    return tuple(dict.fromkeys(result))


def event_score(terms, name, note, fields, topics):
    literal = calc_keyword_score(terms, name, note, fields)
    description = re.split(r"[。；;]|主要字段|客户端", note or "", maxsplit=1)[0]
    if not topics:
        return literal
    if not any(topic in description for topic in topics):
        return 0.65 * literal
    if _REFERENCE.search(description):
        return literal * 0.5
    if not _EVENT.search(description):
        return max(literal, 0.45)
    # Reward visible grouping fields on an event source. A work order master table
    # cannot win this bonus merely because its fields match the GROUP BY.
    coverage = calc_keyword_score(terms, "", "", fields)
    return min(0.99, max(literal, 0.78 + 0.35 * coverage))


def rank_tables(tables, question, *, keywords=None, retrieval_question=None, **options):
    intent = retrieval_question or question
    topics = subjects(intent, keywords or "")

    def score(terms, name, note, fields):
        return event_score(terms, name, note, fields, topics)

    return calc_table_embedding(tables, question, keywords=keywords, retrieval_question=intent,
                                vector_query=intent, keyword_scorer=score, **options)


# PREPROCESS_CHAR_LIMIT = 4096
PREPROCESS_CHAR_LIMIT = 16384


def guarded_chunks(response, started, *, seconds=30, characters=PREPROCESS_CHAR_LIMIT,
                   thinking=0, output=0):
    # Approximate streamed text only. Never report these counters as provider usage.
    spent = {"reasoning_content": 0, "content": 0}
    recent = deque(maxlen=12)
    pending = ""
    total = 0
    for chunk in response:
        text = (chunk.get("reasoning_content") or "") + (chunk.get("content") or "")
        total += len(text)
        for key, limit in (("reasoning_content", thinking), ("content", output)):
            if limit:
                spent[key] += sum(1 if c.isascii() else 4 for c in (chunk.get(key) or ""))
                if spent[key] > limit * 4:
                    raise PreprocessLimit("达到思考预算" if key == "reasoning_content" else "达到输出预算")
        if monotonic() - started >= seconds or total > characters:
            raise PreprocessLimit("达到预处理预算")
        lines = (pending + text).split("\n")
        pending = lines.pop()
        recent.extend(line.strip() for line in lines if len(line.strip()) >= 5)
        if any(count >= 5 for count in Counter(recent).values()):
            raise PreprocessLimit("检测到重复输出")
        yield chunk


class PreprocessLimit(Exception):
    pass
