"""Workbook contract and deterministic ranking for MES report examples."""
import re
import unicodedata
from io import BytesIO
from zipfile import ZipFile
from openpyxl import Workbook, load_workbook
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from apps.datasource.remark_workbook import records


def original_reports(book):
    """Join the original MES sheets by report ID; keep missing mappings empty."""
    objects = set()
    if "数据表清单" in book:
        for _, (name, schema) in records(book["数据表清单"], ["表名", "前缀/所属Schema"]):
            objects.add((name if "." in name else f"{schema}.{name}").upper())
    mappings = {}
    for _, (key, tables, description) in records(book["报表-数据表对照"], ["报表ID", "涉及的数据表", "AI 生成描述"]):
        if key in mappings:
            raise ValueError(f"重复的对照表编号 {key}")
        mappings[key] = (tables, description)
    raw_fields = [k for k in LEGACY_COLUMNS if k not in ("AI_DESCRIPTION","MAPPED_TABLES","REPORT_SQL_TABLES","DETAIL_SQL_TABLES")]
    for number, values in records(book["所有报表的语句"], raw_fields, literal_columns=("REPORT_SQL","DETAIL_SQL")):
        row = dict(zip(raw_fields, values))
        row["MAPPED_TABLES"], row["AI_DESCRIPTION"] = mappings.get(row["REPORT_ID"], ("",""))
        for field in ("REPORT_SQL","DETAIL_SQL"):
            sql = row[field].replace("_x000D_\n", "\n").replace("_x000D_", "\n")
            row[field] = sql
            code = re.sub(r"'(?:''|[^'])*'|--[^\n]*|/\*.*?\*/", " ", sql, flags=re.S)
            names = re.findall(r"\b([A-Z][\w$#]*)\s*\.\s*([A-Z][\w$#]*)\b", code.upper())
            qualified = (f"{schema}.{name}" for schema, name in names)
            row[field+"_TABLES"] = ", ".join(dict.fromkeys(n for n in qualified if n in objects))
        yield number, row


LEGACY_COLUMNS = """REPORT_ID REPORT_NAME ENABLED REPORT_CN REPORT_TW REPORT_ENG REPORT_DESC
AI_DESCRIPTION REPORT_TYPE_ID DISPLAY_IDX MASTER_DETAIL MAPPED_TABLES REPORT_SQL_TABLES
DETAIL_SQL_TABLES REPORT_SQL DETAIL_SQL UPDATE_USERID UPDATE_TIME""".split()
EXTRA = ("REPORT_TYPE_NAME", "BUSINESS_CATEGORY", "REPORT_SQL_NOTE", "DETAIL_SQL_NOTE",
         "来源表", "RP_ID", "FUN_IDX", "FUN_TYPE")
COLUMNS = [*LEGACY_COLUMNS, *EXTRA]
NAMES = ("REPORT_NAME", "REPORT_CN", "REPORT_TW", "REPORT_ENG")
DATASOURCE_COLUMN = "生效数据源"
ENABLED_COLUMN = "是否启用"
TEMPLATE_HEADERS = {
    "REPORT_ID": "报表编号（必填）",
    "REPORT_NAME": "报表名称（必填）",
    "REPORT_SQL": "主查询 SQL",
    "DETAIL_SQL": "明细查询 SQL",
    "MASTER_DETAIL": "启用主从（Y/N）",
    "REPORT_DESC": "报表描述",
    "MAPPED_TABLES": "涉及的数据表",
    "ENABLED": ENABLED_COLUMN,
}
TEMPLATE_FIELDS = (DATASOURCE_COLUMN, "ENABLED", "REPORT_ID", "REPORT_NAME", "REPORT_CN", "REPORT_TW",
                   "REPORT_ENG", "REPORT_DESC", "AI_DESCRIPTION", "REPORT_TYPE_ID", "REPORT_TYPE_NAME",
                   "BUSINESS_CATEGORY", "MASTER_DETAIL", "MAPPED_TABLES", "REPORT_SQL_TABLES",
                   "DETAIL_SQL_TABLES", "REPORT_SQL", "REPORT_SQL_NOTE", "DETAIL_SQL", "DETAIL_SQL_NOTE",
                   "来源表", "RP_ID", "FUN_IDX", "FUN_TYPE")


def prepared_reports(sheet):
    lines = iter(sheet.values)
    aliases = {label: field for field, label in TEMPLATE_HEADERS.items()} | {"状态（Y/N）": "ENABLED"}
    labels = next(lines, ())
    header = tuple(aliases.get(value, value) for value in labels)
    if not {"REPORT_ID", "REPORT_NAME"}.issubset(header):
        raise ValueError("缺少报表编号或报表名称列")
    if len(set(x for x in header if x)) != sum(bool(x) for x in header):
        raise ValueError("表头存在重复列")
    known_fields = set(COLUMNS) | {"MESBOT_ENABLED", DATASOURCE_COLUMN}
    columns = [(i, name) for i, name in enumerate(header) if name in known_fields]
    for number, cells in enumerate(lines, 2):
        if number > 10_001:
            raise ValueError("工作簿超出 10000 行")
        values = {}
        for i, name in columns:
            if i >= len(cells) or cells[i] is None:
                continue
            value = cells[i]
            if isinstance(value, float) and value.is_integer():
                value = int(value)
            values[name] = str(value) if name in ("REPORT_SQL", "DETAIL_SQL") else str(value).strip()
        if any(values.values()):
            if ENABLED_COLUMN in labels and values.get("ENABLED") and not values.get("MESBOT_ENABLED"):
                values["MESBOT_ENABLED"] = values["ENABLED"]
            values["ENABLED"] = values.get("ENABLED") or "Y"
            if not values.get("MESBOT_ENABLED"):
                values.pop("MESBOT_ENABLED", None)
            yield number, dict.fromkeys(LEGACY_COLUMNS, "") | values


def read_reports(contents):
    if contents.startswith(bytes.fromhex("D0CF11E0A1B11AE1")):
        from types import SimpleNamespace
        import xlrd

        book = xlrd.open_workbook(file_contents=contents, on_demand=True, ragged_rows=True)
        try:
            sheet = book.sheet_by_name("报表示例") if "报表示例" in book.sheet_names() else book.sheet_by_index(0)
            if sheet.nrows > 10_001 or sheet.ncols > 256:
                raise ValueError("工作簿超出 10000 行或 256 列")
            return validated_reports(prepared_reports(SimpleNamespace(values=map(sheet.row_values, range(sheet.nrows)))))
        finally:
            book.release_resources()
    with ZipFile(BytesIO(contents)) as archive:
        if sum(entry.file_size for entry in archive.infolist()) > 64 * 1024**2:
            raise ValueError("工作簿解压后超过 64 MB")
    book = load_workbook(BytesIO(contents), read_only=True, data_only=True)
    try:
        if "报表示例" in book:
            source = prepared_reports(book["报表示例"])
        elif {"所有报表的语句","报表-数据表对照"}.issubset(book.sheetnames):
            source = original_reports(book)
        else:
            source = prepared_reports(book.worksheets[0])
        return validated_reports(source)
    finally:
        book.close()


def validated_reports(source):
    rows, seen = [], set()
    for number, row in source:
        if number > 10_001:
            raise ValueError("工作簿超出 10000 行")
        key = (row.get(DATASOURCE_COLUMN, ""), row["REPORT_ID"])
        if key in seen or not key[1] or len(key[1]) > 64 or not row["REPORT_NAME"]:
            raise ValueError(f"第 {number} 行报表编号重复、无效或名称为空")
        if row["ENABLED"] not in ("Y", "N") or row.get("MESBOT_ENABLED", "Y") not in ("Y", "N"):
            raise ValueError(f"第 {number} 行状态须为 Y 或 N")
        seen.add(key)
        rows.append(row)
    if not rows:
        raise ValueError("没有可导入报表")
    return rows


def report_template():
    book = Workbook()
    sheet = book.active
    sheet.title = "报表示例"
    sheet.append([DATASOURCE_COLUMN, ENABLED_COLUMN, *TEMPLATE_FIELDS[2:]])
    sheet.freeze_panes = "A2"
    for index, field in enumerate(TEMPLATE_FIELDS, 1):
        width = 52 if field.endswith(("_SQL", "_NOTE", "_TABLES", "DESCRIPTION")) else 24
        sheet.column_dimensions[get_column_letter(index)].width = width
        cell = sheet.cell(1, index)
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="E9F2F0")
        cell.alignment = Alignment(vertical="center")
    sheet.row_dimensions[1].height = 24
    sheet.column_dimensions["C"].number_format = "@"
    help_text = {
        DATASOURCE_COLUMN: "填写当前工作空间内唯一的数据源名称。",
        "ENABLED": "Y 启用，N 关闭。新增记录默认启用。",
        "REPORT_ID": "必填。同一数据源内按编号更新。",
        "REPORT_NAME": "必填。报表名称。",
        "REPORT_TYPE_NAME": "原始分类，流程卡可填写 RP_ID。",
        "BUSINESS_CATEGORY": "多个分类用顿号、逗号或分号分隔。",
        "MASTER_DETAIL": "Y 时同时参考主查询及可用的补充查询。N 或留空只参考主查询。",
        "MAPPED_TABLES": "涉及的数据表，以逗号分隔，建议带 Schema。",
        "AI_DESCRIPTION": "业务用途，参与检索。",
        "来源表": "原始配置所在表。流程卡同时保留 RP_ID、FUN_IDX、FUN_TYPE。",
    }
    for index, field in enumerate(TEMPLATE_FIELDS, 1):
        note = help_text.get(field)
        if field.endswith("_NOTE"):
            note = "说明该段 SQL 的参数、关联和统计口径。只随该段引用，导入留空保留同 SQL 的已有说明。"
        if note:
            sheet.cell(1, index).comment = Comment(note, "MESBot")
    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()


def export_reports(rows):
    book = Workbook(write_only=True)
    sheet = book.create_sheet("报表示例")
    fields = TEMPLATE_FIELDS[2:]
    sheet.append([DATASOURCE_COLUMN, ENABLED_COLUMN, *fields])
    from openpyxl.cell import WriteOnlyCell
    for row in rows:
        if isinstance(row, dict):
            payload, enabled, name = row["payload"], row["enabled"], row["datasource_name"]
        else:
            payload, enabled, name = row.payload, row.enabled, ""
        cells = []
        for value in [name, "Y" if enabled else "N", *(payload.get(k, "") for k in fields)]:
            cell = WriteOnlyCell(sheet, value=value)
            cell.data_type = "s"
            cells.append(cell)
        sheet.append(cells)
    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()


def normalize(value):
    return "".join(unicodedata.normalize("NFKC", value).casefold().split())


def search_text(row):
    fields = (*NAMES, "REPORT_DESC", "AI_DESCRIPTION", "REPORT_TYPE_NAME", "BUSINESS_CATEGORY")
    return " ".join(dict.fromkeys(row[k] for k in fields if row.get(k)))


def match_reports(rows, question, terms, vector_scores, limit):
    query = normalize(question)
    tokens = set(filter(None, map(normalize, re.split(r"[,，、;；\n]", terms or ""))))
    chunks = re.split(r"以及|并且|还有|同时|并统计|再查|和|与|，|,", query)
    # Bigrams allow local retrieval when keyword extraction or vectors are disabled.
    fragments = {piece[i:i+2] for piece in chunks for i in range(len(piece)-1)
                 if re.fullmatch(r"[\u3400-\u9fff]{2}", piece[i:i+2])}
    fragments -= {"报表", "查询", "统计", "查看", "多少", "哪些", "可以", "数据"}
    mentioned = set(re.findall(r"(?:报表(?:编号|ID)?|report[_ ]?id)\s*[#：:\s]*([0-9]{4,})", question, re.I))
    candidates = []
    for row in rows:
        if mentioned and row.report_id not in mentioned:
            continue
        data = row.payload
        names = [normalize(data[k]) for k in NAMES if data.get(k)]
        exact_id = row.report_id in mentioned or (not re.search(r"(?:工单|工單|SN)\s*[号號#：:\s]*"+re.escape(row.report_id),question,re.I) and bool(re.search(r"(?<![\w])"+re.escape(row.report_id)+r"(?![\w])", question, re.ASCII)))
        exact_name = any(len(n)>1 and n in query for n in names)
        haystack = normalize(row.search_text)
        hits = {t for t in tokens | fragments if len(t)>1 and t in haystack}
        literal = sum(3 if t in tokens else 1 for t in hits) + sum(2 for t in hits if any(t in n for n in names))
        vector = vector_scores.get(row.id, 0)
        if exact_id or exact_name or literal or vector:
            priority = 2 if exact_id else 1 if exact_name else 0
            reason = "编号" if exact_id else "名称" if exact_name else "关键词" if literal else "描述相似"
            candidates.append((priority, literal, vector, hits, reason, row))
    chosen, covered = [], set()
    while candidates and len(chosen)<limit:
        best = max(candidates, key=lambda c:(c[0], len(c[3]-covered)*3+c[1]+4*c[2], c[2], c[5].report_id))
        candidates.remove(best)
        if chosen and not best[0] and best[3] and not best[3]-covered:
            continue
        covered.update(best[3])
        chosen.append((best[5], best[4]))
        if best[0]==2 and len(mentioned)<=1:
            break
    return chosen
