import sqlite3
import unittest

from apps.datasource.crud.preview_sql import build_preview_sql


class PreviewPageTest(unittest.TestCase):
    def test_oracle_stopkey(self):
        args = ("oracle", "S", "T", ["A", "MES_PREVIEW_RN"], " WHERE (A=1 OR A=2)")
        first = build_preview_sql(*args, 1, 100)
        second = build_preview_sql(*args, 2, 100)
        self.assertNotIn("ORDER BY", first + second)
        self.assertTrue(first.endswith("WHERE (A=1 OR A=2) AND ROWNUM <= 101"))
        self.assertIn('ROWNUM <= 201) WHERE "MES_PREVIEW_RN_" > 100', second)
        self.assertIn(args[-1], second)
        self.assertNotIn("COUNT", first + second)

    def test_filtered_sample_and_count(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("CREATE TABLE sample (id INT, allowed INT)")
        db.executemany("INSERT INTO sample VALUES (?, ?)", [(i, i % 2) for i in range(12)])
        args = ("pg", "main", "sample", ["id"], " WHERE (allowed=1)")
        for page, expected in [(1, [1, 3, 5, 7, 9]), (2, [9, 11]), (3, [])]:
            sql = build_preview_sql(*args, page, 4)
            self.assertEqual([row[0] for row in db.execute(sql)], expected)
        self.assertEqual(db.execute(build_preview_sql(*args, 1, 4, True)).fetchone(), (6,))

    def test_range(self):
        for page, size in [(0, 1), (1, 0), (1, 1001), (1, "1"), (True, 5)]:
            with self.assertRaises(ValueError):
                build_preview_sql("oracle", "S", "T", ["A"], "", page, size)
