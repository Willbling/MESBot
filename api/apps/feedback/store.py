"""Private feedback files. Writers hold the corresponding chat_record row lock."""
import json
import os
import re
import shutil
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from uuid import uuid4

from PIL import Image
from pydantic import BaseModel, ConfigDict, Field

LIMIT = 20 * 1024 * 1024
IMAGES = {'.jpg': 'JPEG', '.jpeg': 'JPEG', '.png': 'PNG', '.webp': 'WEBP'}
Category = Literal['description', 'expected_result', 'expected_sql', 'notes']


class Feedback(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True, str_max_length=32000)
    revision: str = ''
    keep: list[str] = Field(default_factory=list, max_length=10)
    file_categories: list[Category] | None = Field(default=None, max_length=10)
    rating: Literal['', 'correct', 'partial', 'incorrect', 'failed', 'unknown'] = ''
    issues: list[Literal['intent', 'filter', 'data', 'metric', 'table', 'field', 'empty',
                         'incomplete', 'sql', 'slow', 'display', 'other']] = Field(default_factory=list, max_length=12)
    description: str = ''
    expected_result: str = ''
    report_name: str = ''
    report_id: str = ''
    expected_tables: str = ''
    expected_sql: str = ''
    notes: str = ''
    user_name: str = ''
    employee_id: str = ''
    department: str = ''
    factory: str = ''
    category: str = ''
    frequency: str = ''
    rules: str = ''


def validate_file(upload):
    name = upload.filename or ''
    if not 0 < len(name.encode()) <= 240 or re.search(r'[/\\:\x00-\x1f\x7f]', name):
        raise ValueError
    stream = upload.file
    size = stream.seek(0, os.SEEK_END)
    if not 0 < size <= LIMIT:
        raise ValueError
    stream.seek(0)
    header = stream.read(16)
    ext = Path(name).suffix.lower()
    if ext in IMAGES:
        with Image.open(stream, formats=[IMAGES[ext]]) as image:
            if image.width * image.height > 40000000:
                raise ValueError
            image.verify()
    elif ext in ('.docx', '.xlsx'):
        entry = 'word/document.xml' if ext == '.docx' else 'xl/workbook.xml'
        with zipfile.ZipFile(stream) as archive:
            if entry not in archive.namelist() or '[Content_Types].xml' not in archive.namelist():
                raise ValueError
    elif ext in ('.sql', '.csv', '.txt', '.md'):
        stream.seek(0)
        if b'\0' in stream.read() and not header.startswith((b'\xff\xfe', b'\xfe\xff')):
            raise ValueError
    elif ext == '.pdf' and header.startswith(b'%PDF-'):
        pass
    elif ext == '.xls' and header.startswith(bytes.fromhex('d0cf11e0a1b11ae1')):
        pass
    else:
        raise ValueError
    stream.seek(0)
    return dict(id=uuid4().hex, name=name, size=size)


def publish(path, data):
    temp = path.with_name(uuid4().hex + '.tmp')
    try:
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


class Case:
    def __init__(self, root, record, user):
        self.folder = root / record.create_time.strftime('%Y-%m') / str(record.id)
        self.manifest = self.folder / 'feedback.json'
        self.files = self.folder / 'attachments'
        self.identity = dict(chat_id=str(record.chat_id), chat_record_id=str(record.id),
                             workspace_id=str(user.oid), user_id=str(user.id),
                             question_time=record.create_time.isoformat())

    def read(self):
        try:
            data = json.loads(self.manifest.read_text(encoding='utf-8'))
        except FileNotFoundError:
            return {}
        if any(data.get(key) != value for key, value in self.identity.items()):
            raise PermissionError
        return data

    def attachment(self, item):
        if not re.fullmatch('[a-f0-9]{32}', item['id']):
            raise ValueError
        return self.files / item['id']

    def save(self, old, form, uploads, context):
        fields = form.model_dump(exclude={'revision', 'keep', 'file_categories'})
        categories = form.file_categories
        if categories is None:  # Earlier clients had one shared upload area.
            categories = ['notes'] * len(uploads)
        if len(categories) != len(uploads):
            raise ValueError
        previous = old.get('attachments', [])
        kept = [item for item in previous if item['id'] in form.keep]
        if len(kept) != len(form.keep) or len(kept) + len(uploads) > 10:
            raise ValueError
        if not (any(fields.values()) or kept or uploads):
            raise ValueError
        added = [dict(validate_file(f), category=category)
                 for f, category in zip(uploads, categories, strict=True)]
        now = datetime.now(timezone.utc).isoformat()
        data = dict(**fields, **self.identity, version=1, revision=uuid4().hex,
                    created_at=old.get('created_at', now), updated_at=now, attachments=kept + added)
        self.files.mkdir(parents=True, exist_ok=True)
        try:
            for item, upload in zip(added, uploads):
                with self.attachment(item).open('xb') as dest:
                    shutil.copyfileobj(upload.file, dest)
            if not old:
                publish(self.folder / 'context.json', {**self.identity, **context})
            publish(self.manifest, data)
        except Exception:
            for item in added:
                self.attachment(item).unlink(missing_ok=True)
            if not old:
                (self.folder / 'context.json').unlink(missing_ok=True)
            raise
        for item in previous:
            if item not in kept:
                self.attachment(item).unlink(missing_ok=True)
        return data

    def delete(self):
        # The directory name comes solely from the authorized database record.
        if self.folder.exists():
            shutil.rmtree(self.folder)
