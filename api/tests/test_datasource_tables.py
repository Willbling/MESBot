import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from sqlmodel import Session, create_engine, select

import main  # noqa: F401 - initialize the same imports as the API entry point
from apps.datasource.api.datasource import datasource_list
from apps.datasource.crud import datasource as crud
from apps.datasource.models.datasource import (
    CoreDatasource, CoreField, CoreTable, ImportSummary, TableSelection, WorkbookNotes,
)
from apps.transport import routes


class DatasourceTableTests(unittest.TestCase):
    def setUp(self):
        self.db = create_engine("sqlite://")
        self.addCleanup(self.db.dispose)
        compiler = self.db.dialect.type_compiler_instance
        with patch.object(compiler, "visit_BIGINT", return_value="INTEGER"), patch.object(
            compiler, "visit_JSONB", return_value="JSON", create=True,
        ):
            for model in (CoreDatasource, CoreField, CoreTable):
                model.__table__.create(self.db)
        with Session(self.db) as session:
            session.add_all([
                CoreDatasource(id=1, oid=1, name="configured", type="mysql", num="1/1", table_relation=[
                    {"id": "10", "shape": "er-rect"},
                    {"id": "11", "shape": "er-rect"},
                    {"id": "edge", "source": {"cell": "10"}, "target": {"cell": "11"}},
                ]),
                CoreDatasource(id=2, oid=2, name="separate", type="mysql", num="1/1"),
                CoreTable(id=10, ds_id=1, table_name="EXISTS"),
                CoreTable(id=20, ds_id=2, table_name="OTHER"),
                CoreField(id=100, ds_id=1, table_id=10, field_name="ID"),
            ])
            session.commit()

    def test_import_keeps_missing_table_disabled_and_does_not_query_it(self):
        missing = TableSelection(
            table_name="MISSING", allow_unavailable=True,
            notes=WorkbookNotes(comment="workbook remark", fields={"ID": "field remark"}),
        )
        with Session(self.db) as session, patch.multiple(
            crud, check_status=lambda *_: True,
            getTablesByDs=lambda *_: [SimpleNamespace(tableName="EXISTS"), SimpleNamespace(tableName="UNSELECTED")],
            invalidate_metadata=lambda *_: None, run_save_table_embeddings=lambda *_: None,
            run_save_ds_embeddings=lambda *_: None,
        ), patch.object(crud, "getFieldsByDs", return_value=[
            SimpleNamespace(fieldName="ID", fieldType="NUMBER", fieldComment="", id=None),
        ]) as get_fields:
            for _ in range(2):
                summary = ImportSummary()
                crud.chooseTables(session, str, 1, [TableSelection(table_name="EXISTS"), missing], summary)
                self.assertEqual(summary.missing_fields, ["MISSING.ID"])
            self.assertEqual([call.args[2] for call in get_fields.call_args_list], ["EXISTS", "EXISTS"])
            tables = crud.get_tables_by_ds_id(session, 1)
            self.assertEqual([row.table_name for row in tables], ["EXISTS", "MISSING"])
            existing, imported = tables
            self.assertTrue(existing.checked)
            self.assertFalse(imported.checked)
            self.assertEqual(imported.custom_comment, "workbook remark")
            self.assertTrue(existing.catalogue_present)
            self.assertFalse(imported.catalogue_present)
            self.assertEqual(session.get(CoreDatasource, 1).num, "1/2")
            self.assertIsNone(session.scalar(select(CoreField.id).where(CoreField.table_id == imported.id)))
            with self.assertRaises(HTTPException) as failure:
                crud.updateTable(session, CoreTable(id=imported.id, ds_id=1, checked=True), str)
            self.assertEqual(failure.exception.status_code, 409)

    def test_card_counts_existing_selected_tables_including_disabled(self):
        with Session(self.db) as session, patch.multiple(
            routes, invalidate_metadata=lambda *_: None, run_save_ds_embeddings=lambda *_: None,
        ):
            session.get(CoreDatasource, 1).num = "5/12"
            session.add_all([
                CoreTable(id=11, ds_id=1, table_name="LEGACY_MISSING", checked=False),
                CoreTable(id=12, ds_id=1, table_name="LEGACY_DISABLED", checked=False),
                CoreTable(id=13, ds_id=1, table_name="PRESENT", checked=False, catalogue_present=True),
                CoreTable(id=14, ds_id=1, table_name="REMOVED", catalogue_present=False),
                CoreField(id=101, ds_id=1, table_id=12, field_name="ID"),
                CoreField(id=102, ds_id=1, table_id=14, field_name="ID"),
            ])
            session.commit()
            user = SimpleNamespace(oid=1, isAdmin=False)
            cards = asyncio.run(datasource_list(session, user))
            self.assertEqual([card["num"] for card in cards], ["3/12"])
            remove = routes.delete_datasource_table.__wrapped__
            asyncio.run(remove(session, user, str, 1, 11))
            self.assertEqual(session.get(CoreDatasource, 1).num, "3/12")
            asyncio.run(remove(session, user, str, 1, 13))
            self.assertEqual(session.get(CoreDatasource, 1).num, "2/12")

    def test_remove_table_validates_source_and_workspace_and_removes_fields(self):
        remove = routes.delete_datasource_table.__wrapped__
        with Session(self.db) as session, patch.multiple(
            routes, invalidate_metadata=lambda *_: None, run_save_ds_embeddings=lambda *_: None,
        ):
            for ds_id, table_id in [(1, 20), (2, 20)]:
                with self.assertRaises(HTTPException) as failure:
                    asyncio.run(remove(session, SimpleNamespace(oid=1), str, ds_id, table_id))
                self.assertEqual(failure.exception.status_code, 404)
            asyncio.run(remove(session, SimpleNamespace(oid=1), str, 1, 10))
            self.assertIsNone(session.get(CoreTable, 10))
            self.assertIsNone(session.get(CoreField, 100))
            self.assertIsNotNone(session.get(CoreTable, 20))
            self.assertEqual(session.get(CoreDatasource, 1).num, "0/1")
            self.assertEqual(session.get(CoreDatasource, 1).table_relation, [{"id": "11", "shape": "er-rect"}])
