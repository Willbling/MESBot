import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import sqlbot_xpack
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine
from PIL import Image

from apps.chat.models.chat_model import Chat, ChatRecord, ChatLog, TypeEnum, OperationEnum
from apps.datasource.models.datasource import CoreDatasource, CoreTable, CoreField
from apps.data_training.models.report_example import ReportExample
from api_mesbot.schema_health import SchemaInspection, config_signature
from apps.system.models.system_model import WorkspaceModel, UserWsModel
from apps.system.schemas.permission import RequestContextMiddleware
from common.core.db import get_session
from api_mesbot.feedback_routes import router, settings


@compiles(JSONB, 'sqlite')
def jsonb_sqlite(*args, **kwargs):
    return 'JSON'


class FeedbackTests(unittest.TestCase):
    def setUp(self):
        from datetime import datetime
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.enterContext(patch.object(settings, 'UPLOAD_DIR', folder.name))
        db = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
        self.addCleanup(db.dispose)
        self.enterContext(patch('apps.system.schemas.permission.engine', db))
        self.db = db
        for model in (Chat, ChatRecord, ChatLog, WorkspaceModel, UserWsModel, CoreDatasource,
                      CoreTable, CoreField, ReportExample, SchemaInspection):
            model.__table__.create(db)
        with Session(db) as session:
            session.add_all([WorkspaceModel(id=9, name='test'), UserWsModel(uid=10, oid=9),
                             UserWsModel(uid=11, oid=9), Chat(id=5, oid=9, create_by=10, engine_type='test'),
                             ChatRecord(id=6, chat_id=5, create_by=10, create_time=datetime(2026, 1, 2),
                                        question='测试', finish=True, data='{"data":[{"secret":"never copy"}]}'),
                             ChatRecord(id=7, chat_id=5, create_by=10, create_time=datetime(2026, 1, 2),
                                        question='失败', error='test error'),
                             ChatLog(id=1, pid=6, type=TypeEnum.CHAT, operate=OperationEnum.COMPLETE_QUESTION,
                                     messages=json.dumps([{'completion': {'question': '工单数量'}}])),
                             ChatLog(id=2, pid=6, type=TypeEnum.CHAT, operate=OperationEnum.MATCH_REPORT,
                                     messages=[{'报表':'工单统计','编号':'1000'}]),
                             ChatLog(id=3, pid=6, type=TypeEnum.CHAT, operate=OperationEnum.CHOOSE_TABLE,
                                     messages='# Table: WORK_ORDER, 工单')])
            session.commit()
        app = FastAPI()
        app.include_router(router)
        app.add_middleware(RequestContextMiddleware)

        self.weight = 0

        @app.middleware('http')
        async def identity(request, call_next):
            request.state.current_user = SimpleNamespace(id=int(request.headers.get('test-user',10)), oid=9,
                                                         isAdmin=False, weight=self.weight, language='en')
            return await call_next(request)

        def sessions():
            with Session(db) as session:
                yield session

        app.dependency_overrides[get_session] = sessions
        self.client = self.enterContext(TestClient(app))
        self.url = '/mes/feedback/5/6'

    def save(self, fields, files=()):
        return self.client.put(self.url, data={'payload': json.dumps(fields)}, files=files)

    def test_choices_are_scoped_and_only_include_display_metadata(self):
        ds = CoreDatasource(id=12, oid=9, name='MES', type='oracle', configuration='test')
        table = CoreTable(id=19, ds_id=12, table_name='G_TEST', custom_comment='工单')
        with Session(self.db, expire_on_commit=False) as session:
            session.get(ChatRecord, 6).datasource = 12
            session.add_all([ds, table, CoreDatasource(id=13, oid=9, name='other', type='oracle'),
                             SchemaInspection(datasource=12, signature=config_signature(ds),
                                              result={'schema':'MES','names':['G_TEST'],'fields':{'G_TEST':{}}})])
            for code, source, enabled in [('01',12,True), ('02',13,True), ('03',12,False)]:
                session.add(ReportExample(id=int(code), oid=9, datasource=source, report_id=code,
                            enabled=enabled, search_text='test', payload={'REPORT_NAME':'工单',
                            'REPORT_SQL':'SELECT private FROM G_TEST'}))
            session.commit()
        path = self.url + '/options/'
        with patch('api_mesbot.feedback_routes.get_table_obj_by_ds',
                   return_value=[SimpleNamespace(table=table, fields=['ID'])]):
            response = self.client.get(path+'12')
            self.assertEqual(response.json(), {'reports':[{'name':'工单','id':'01','status':'normal','code':'normal'}],
                'tables':[{'name':'G_TEST','detail':'工单','status':'normal'}]})
            self.assertEqual(self.client.get(path+'13').status_code,404)
            self.assertEqual(self.client.get(path+'12',headers={'test-user':'11'}).status_code,403)
        self.weight = 1
        result = self.client.get(path+'12').json()
        self.assertEqual([r['id'] for r in result['reports']], ['01','03'])
        self.assertEqual(result['tables'], [{'name':'G_TEST','detail':'工单','status':'normal'}])
        self.assertNotIn('private', json.dumps(result))
        with Session(self.db) as session:
            session.get(CoreTable, 19).checked = False
            session.commit()
        report = self.client.get(path+'12').json()['reports'][0]
        self.assertEqual(report, {'id':'01','name':'工单','status':'abnormal','code':'disabled_table'})

    def test_lifecycle(self):
        image = io.BytesIO()
        Image.new('RGB', (3, 3)).save(image, format='PNG')
        result = self.save({'expected_result':'统计工单'}, [('files', ('结果.png', image.getvalue()))])
        self.assertEqual(result.status_code, 200, result.text)
        data = result.json()
        path = self.root / 'feedback/2026-01/6'
        context = (path/'context.json').read_text(encoding='utf8')
        self.assertNotIn('never copy', context)
        self.assertEqual(json.loads(context)['completed_question'], '工单数量')
        self.assertEqual(json.loads(context)['matched_reports'], [{'name':'工单统计','id':'1000'}])
        self.assertEqual(json.loads(context)['matched_tables'], ['WORK_ORDER'])
        self.assertEqual(self.client.get(self.url).json()['feedback'], data)
        self.assertIn('6', self.client.get('/mes/feedback/5').json())
        link = self.url+'/attachments/'+data['attachments'][0]['id']
        self.assertEqual(self.client.get(link).content, image.getvalue())
        for url in (link, self.url, '/mes/feedback/5'):
            self.assertEqual(self.client.get(url,headers={'test-user':'11'}).status_code, 403)
        self.assertEqual(self.save({'rating':'correct'}).status_code, 409)
        keep = self.save({'revision':data['revision'],'keep':[data['attachments'][0]['id']]}).json()
        self.assertEqual(keep['attachments'], data['attachments'])
        data = keep
        update = self.save({'rating':'partial','revision':data['revision']}).json()
        self.assertEqual(self.client.get(link).status_code,404)
        self.assertFalse(list((path/'attachments').iterdir()))
        self.assertEqual(self.client.delete(self.url+'?revision='+data['revision']).status_code,409)
        self.assertEqual(self.client.delete(self.url+'?revision='+update['revision']).status_code,200)
        self.assertFalse(path.exists())

    def test_markdown_is_downloaded_as_text_attachment(self):
        content = '# 工单说明\n\n**统计口径**'.encode()
        response = self.save({'file_categories':['notes']}, [('files',('说明.MD',content))])
        self.assertEqual(response.status_code, 200)
        item = response.json()['attachments'][0]
        download = self.client.get(self.url+'/attachments/'+item['id'])
        self.assertEqual(download.content, content)
        self.assertIn('attachment', download.headers['content-disposition'])
        self.assertEqual(self.save({'revision':response.json()['revision']},
                                   [('files',('binary.md',b'a\x00b'))]).status_code, 422)

    def test_upload_categories(self):
        categories = ['description', 'expected_result', 'expected_sql', 'notes']
        files = [('files', ('same.txt', b'example'))] * 4
        for invalid in (['notes'], ['unknown'] * 4):
            self.assertEqual(self.save({'file_categories': invalid}, files).status_code, 422)
        data = self.save({'file_categories': categories}, files).json()
        items = data['attachments']
        self.assertEqual([item['category'] for item in items], categories)
        self.assertEqual(len({item['id'] for item in items}), 4)
        self.save({'keep': [items[1]['id']], 'revision': data['revision']})
        self.assertEqual(self.client.get(self.url).json()['feedback']['attachments'], [items[1]])

    def test_invalid_and_failed(self):
        self.assertEqual(self.save({}).status_code,422)
        for name in ('../escape.txt', 'malware.exe', 'fake.png', 'fake.xlsx'):
            self.assertEqual(self.save({}, [('files',(name,b'abc'))]).status_code,422)
        self.assertEqual(self.save({}, [('files',('a.csv',b'a,b'))]*11).status_code,422)
        with patch('api_mesbot.feedback_store.LIMIT', 4):
            self.assertEqual(self.save({}, [('files',('a.csv',b'12345'))]).status_code,422)
        self.assertEqual(self.client.get('/mes/feedback/5/888').status_code,404)
        self.url = '/mes/feedback/5/7'
        self.assertEqual(self.save({'rating':'failed'}).status_code,200)
