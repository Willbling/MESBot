"""Bounded table samples. The caller supplies authorized metadata and row predicates."""


def build_preview_sql(kind, schema, table, fields, where, page, size, count_only=False):
    if type(page) is not int or type(size) is not int or not (1 <= page <= 2147483647 and 1 <= size <= 1000):
        raise ValueError("Invalid preview range")
    left = right = '"'
    if kind in {"mysql", "doris", "starrocks", "hive", "impala"}:
        left = right = chr(96)
    elif kind == "sqlServer":
        left, right = "[", "]"

    def quote(name):
        return left + name.replace(right, right * 2) + right

    source = quote(table)
    if kind in {"oracle", "pg", "excel", "redshift", "kingbase", "dm", "sqlServer"}:
        source = f"{quote(schema)}.{source}"
    if count_only:
        aggregate = "COUNT_BIG" if kind == "sqlServer" else "COUNT"
        return f"SELECT {aggregate}(*) FROM {source}{where}"

    columns = ", ".join(map(quote, fields))
    query = f"SELECT {columns} FROM {source}{where}"
    offset, limit = (page - 1) * size, size + 1
    if kind == "oracle":
        # ORDER BY fields[0] forces a sort even for remote views. Keep ROWNUM stopkey.
        if not offset:
            return query + (" AND " if where else " WHERE ") + f"ROWNUM <= {limit}"
        alias = "MES_PREVIEW_RN"
        while alias in fields:
            alias += "_"
        return (f"SELECT {columns} FROM (SELECT p.*, ROWNUM AS {quote(alias)} "
                f"FROM ({query}) p WHERE ROWNUM <= {offset + limit}) WHERE {quote(alias)} > {offset}")
    if kind == "sqlServer":
        if not offset:
            return f"SELECT TOP {limit} {columns} FROM {source}{where}"
        # SQL Server requires ORDER BY for OFFSET. A constant avoids sorting by a field.
        return f"{query} ORDER BY (SELECT NULL) OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY"
    if offset and kind in {"hive", "mysql", "doris", "starrocks", "ck", "es"}:
        return f"{query} LIMIT {offset}, {limit}"
    return f"{query} LIMIT {limit}" + (f" OFFSET {offset}" if offset else "")
