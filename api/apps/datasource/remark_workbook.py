from io import BytesIO
from zipfile import ZipFile

from openpyxl import load_workbook


def records(sheet, required, *, literal_columns=()):
    rows = iter(sheet.values)
    header = next(rows, ())
    if any(column not in header for column in required):
        raise ValueError(f"{sheet.title} 缺少列：{', '.join(c for c in required if c not in header)}")
    indexes = [header.index(column) for column in required]
    for number, row in enumerate(rows, 2):
        values = [str(row[i]) if i < len(row) and row[i] is not None else "" for i in indexes]
        values = [value if key in literal_columns else value.strip() for key, value in zip(required, values)]
        if any(values):
            yield number, values


def parse_workbook(contents):
    with ZipFile(BytesIO(contents)) as archive:
        if sum(item.file_size for item in archive.infolist()) > 128 * 1024 * 1024:
            raise ValueError("工作簿解压后超过 128 MB")
    book = load_workbook(BytesIO(contents), read_only=True, data_only=True)
    try:
        if "数据表列表" not in book:
            raise ValueError("缺少工作表：数据表列表")
        tables = {}
        for row, (sheet, name, comment) in records(book["数据表列表"], ["Sheet名称", "表名", "表备注"]):
            if not name:
                raise ValueError(f"数据表列表第 {row} 行缺少表名")
            table = tables.setdefault(name, {"name": name, "row": row, "comment": "", "fields": {}})
            if comment and table["comment"] not in ("", comment):
                raise ValueError(f"第 {row} 行的 {name} 表备注冲突")
            if comment:
                table["comment"] = comment
            if not sheet:
                continue
            if sheet not in book:
                raise ValueError(f"第 {row} 行引用的工作表不存在：{sheet}")
            for number, (field, note) in records(book[sheet], ["字段名", "字段备注"]):
                if not field:
                    raise ValueError(f"{sheet} 第 {number} 行缺少字段名")
                if note and table["fields"].get(field, note) != note:
                    raise ValueError(f"{sheet} 第 {number} 行字段备注冲突：{field}")
                table["fields"][field] = note or table["fields"].get(field, "")
        if not tables:
            raise ValueError("工作簿中没有表名")
        return list(tables.values())
    finally:
        book.close()
