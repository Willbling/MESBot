"""Read-only MESBot feedback and runtime log review, Python 3.9+."""
import argparse
import csv
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from collections import deque
from datetime import datetime
from html import escape
from pathlib import Path

RATINGS = dict(correct='完全正确', partial='部分正确', incorrect='结果错误', failed='查询失败', unknown='无法判断')
ISSUES = dict(intent='问题理解错误', filter='查询条件错误', data='数据结果错误', metric='统计口径错误',
              table='数据表选择错误', field='缺少必要字段', empty='查询结果为空', incomplete='返回数据不完整',
              sql='SQL 执行报错', slow='响应速度过慢', display='展示效果不好', other='其他问题')
FIELDS = dict(chat_record_id='记录ID', question_time='提问时间', question='原始问题', rating='结果评价',
              issues='问题类型', description='补充说明', expected_result='预期查询结果', generated_sql='实际 SQL',
              expected_sql='正确 SQL', error_message='错误信息', execution_success='执行成功', result_row_count='结果行数',
              duration_ms='耗时(ms)', completed_question='补全问题', datasource='数据源', model='模型',
              matched_reports='匹配报表', matched_tables='匹配表', extracted_keywords='提取关键词',
              expanded_keywords='扩展关键词', report_name='参考报表', report_id='报表编号', expected_tables='涉及的表',
              notes='其他补充', category='业务场景', frequency='查询频率', rules='特殊业务规则',
              factory='工厂', department='部门', user_name='姓名', employee_id='工号', user_id='用户ID',
              chat_id='会话ID', created_at='反馈时间', updated_at='更新时间', attachments='附件')
MASK = re.compile(r"""(?i)(["']?(?:authorization|x-sqlbot-token|access[_-]?token|refresh[_-]?token|token|password|passwd|secret[_-]?key|api[_-]?key|cookie|set-cookie)["']?\s*[:=]\s*).*""")
CASE = re.compile(r'feedback/(\d{4}-\d{2}/\d+)/(feedback\.json|context\.json|attachments/[a-f0-9]{32})')
EXT = {'.png','.jpg','.jpeg','.webp','.xlsx','.xls','.csv','.txt','.sql','.pdf','.docx','.md'}


def mask(value):
    return '\n'.join(MASK.sub(r'\1[已隐藏]', line) for line in str(value).split('\n'))


def cell(value):
    # Keep Excel from evaluating formulas or rounding long numeric identifiers.
    return "'" + value if re.match(r'^\s*[=+@-]|^[\t\r\n]|\A(?:0\d+|\d{15,})$', value) else value


def display(value):
    if value is None:
        return ''
    if isinstance(value, bool):
        return '是' if value else '否'
    if isinstance(value, list):
        return '、'.join(display(v) for v in value)
    if isinstance(value, dict):
        return mask(json.dumps(value, ensure_ascii=False))
    return mask(value)


def live(project, root, feedback, logs, limit):
    def ps(service):
        return subprocess.check_output(['docker','ps','-q','--filter','label=com.docker.compose.project='+project,
                                        '--filter','label=com.docker.compose.service='+service], text=True).split()
    apis = ps('api')
    if len(apis) != 1:
        raise ValueError('未找到唯一运行中的 API，请用 docker compose ls 核实项目名')
    api = apis[0]
    for name, path in [('files','/opt/sqlbot/data/file/feedback'), ('app','/opt/sqlbot/app/logs'),
                       ('charts','/opt/sqlbot/g2-ssr/logs')]:
        if not (feedback if name == 'files' else logs):
            continue
        cmd = ['docker','exec','-u','0',api]
        if subprocess.run(cmd+['test','-d',path]).returncode == 1:
            continue
        target = root/'files.tar.gz' if name == 'files' else root/'logs'/(name+'.tar.gz')
        folder, item = (path.rsplit('/',1) if name=='files' else (path,'.'))
        with target.open('wb') as stream:
            result = subprocess.run(cmd+['tar','-czf','-','-C',folder,item],stdout=stream)
        if result.returncode == 1 and name != 'files':
            print('注意，采集时日志正在变化，末尾可能不完整', name)
        else:
            result.check_returncode()
    if logs:
        for service in ('api','web','mes-web'):
            for cid in ps(service):
                with (root/'logs'/f'{service}-{cid}.log').open('wb') as stream:
                    subprocess.run(['docker','logs','--timestamps','--tail',str(limit or 'all'),cid],
                                   stdout=stream,stderr=subprocess.STDOUT,check=True)


def verify(root, files):
    hashes = json.loads((root/'manifest.json').read_text('utf8'))['sha256']
    for path in files:
        if not path.resolve().is_relative_to(root.resolve()):
            raise ValueError('快照路径越界')
        h = hashlib.sha256()
        with path.open('rb') as f:
            for block in iter(lambda: f.read(1048576), b''):
                h.update(block)
        if h.hexdigest() != hashes.get(path.relative_to(root).as_posix()):
            raise ValueError('校验失败 '+path.name)


def feedback_rows(path, out, temp):
    cases = {}
    if path.exists():
        with tarfile.open(path,'r|gz') as archive:
            for item in archive:
                match = CASE.fullmatch(item.name.removeprefix('./'))
                if not match or not item.isfile():
                    continue
                key, name = match.groups()
                if item.size > 20*1024*1024:
                    raise ValueError('反馈文件过大 '+key)
                with archive.extractfile(item) as stream:
                    if name.startswith('attachments/'):
                        dst = temp/key/name
                        dst.parent.mkdir(parents=True,exist_ok=True)
                        with dst.open('xb') as dest:
                            shutil.copyfileobj(stream,dest)
                    else:
                        cases.setdefault(key,{})[name] = json.load(stream)
    rows = []
    for key, pair in cases.items():
        if 'feedback.json' not in pair:
            print('忽略无反馈正文的记录',key)
            continue
        data = {**pair.get('context.json',{}), **pair['feedback.json']}
        if 'context.json' not in pair:
            print('缺少问答上下文',key)
        data['rating'] = RATINGS.get(data.get('rating'),'未评价')
        data['issues'] = [ISSUES.get(i,i) for i in data.get('issues',[])]
        links = []
        for n, a in enumerate(data.get('attachments',[]),1):
            if not re.fullmatch('[a-f0-9]{32}',a['id']):
                raise ValueError('附件编号异常 '+key)
            src = temp/key/'attachments'/a['id']
            ext = Path(a['name']).suffix.lower()
            rel = 'attachments/'+key+f'/{n:02d}'+(ext if ext in EXT else '.bin')
            label = FIELDS.get(a.get('category'),'附件')+' · '+a['name']
            if not src.is_file() or src.stat().st_size != a['size']:
                links.append((label+'（缺失或大小异常）',''))
                print('附件异常',key,n)
                continue
            (out/rel).parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(src,out/rel)
            links.append((label,rel))
        data['attachments'] = [label+' '+rel for label,rel in links]
        rows.append(({k:display(data.get(k)) for k in FIELDS},links))
    return sorted(rows,key=lambda row:row[0]['updated_at'],reverse=True)


def logs_to_text(paths, out, limit):
    dest = out/'logs'
    dest.mkdir()
    entries = []
    def write(stream, name):
        rel = f'logs/{len(entries)+1:03d}.txt'
        samples = deque(maxlen=5)
        with (out/rel).open('w', encoding='utf-8-sig') as f:
            for line in (deque(stream,maxlen=limit) if limit else stream):
                text = mask(line.decode('utf8','replace').rstrip('\r\n'))
                f.write(text+'\n')
                if re.search(r'\b(ERROR|CRITICAL|FATAL|Traceback)\b|ORA-\d+',text,re.I):
                    samples.append(text[:350])
        entries.append((name,rel,'\n'.join(samples)))
    for path in sorted(paths):
        if path.name.endswith('.tar.gz'):
            with tarfile.open(path,'r|gz') as archive:
                for item in archive:
                    if item.isfile() and re.search(r'\.log(?:\.\d+)?$',item.name):
                        with archive.extractfile(item) as stream:
                            write(stream,path.name[:-7]+'/'+item.name.removeprefix('./'))
        else:
            with path.open('rb') as stream:
                write(stream,path.name)
    return entries

def render(out, rows, logs, source, limit):
    html = ['''<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'">
<title>MESBot · 问答反馈与日志</title>
<style>
body{font:15px/1.65 system-ui,sans-serif;color:#182937;background:#f4f7fa;max-width:1050px;margin:32px auto;padding:0 18px}
small,dt{color:#566b80}h1{font-size:26px}details,nav{padding:14px 20px;background:white;border:1px solid #dde5ee;border-radius:12px;margin:12px 0}
summary{cursor:pointer;font-weight:600}b,a{color:#11675e}input,select,button{font:inherit;padding:6px 10px;border:1px solid #b8c6d1;border-radius:7px;background:white;max-width:94%;margin:3px}
input{width:42%}dl{display:grid;grid-template-columns:8em minmax(0,1fr)}dt,dd{margin:0;padding:8px;border-top:1px solid #edf1f5}
dd,pre,summary{white-space:pre-wrap;overflow-wrap:anywhere}pre{background:#f1f5f9;padding:12px;margin:0}small{font-weight:400}
</style><h1>MESBot · 问答反馈与日志</h1>''',
            f'<small>来源 {escape(source)}　导出于 {datetime.now():%Y-%m-%d %H:%M:%S}　仅限授权人员查阅</small>']
    if rows is not None:
        with (out/'反馈汇总.csv').open('w',encoding='utf-8-sig',newline='') as f:
            writer = csv.writer(f)
            writer.writerow(FIELDS.values())
            for data,_ in rows:
                writer.writerow([cell(data[k]) for k in FIELDS])
        html.append(f'<h2>用户反馈 · {len(rows)} 条</h2><nav><input placeholder="搜索问题、表名、SQL、记录ID" id="q">'
                    '<select id="rating"><option value="">全部评价</option>')
        for rating in [*RATINGS.values(),'未评价']:
            html.append(f'<option>{rating}</option>')
        html.append('</select> <span id="total"></span>　<a href="反馈汇总.csv">打开 CSV</a></nav>')
        for row,links in rows:
            html.append(f'<details data-rating="{escape(row["rating"])}"><summary><b>{escape(row["rating"])}</b>　'
                        f'{escape(row["question"] or "未记录问题")}<br><small>#{escape(row["chat_record_id"])}　'
                        f'{escape(row["question_time"])}　{escape(row["issues"])}</small></summary><dl>')
            for k,label in FIELDS.items():
                if not row[k]:
                    continue
                value = escape(row[k])
                if k in ('generated_sql','expected_sql'):
                    value = '<pre>'+value+'</pre>'
                if k == 'attachments':
                    value = '<br>'.join(f'<a download href="{rel}">{escape(title)}</a>' if rel else escape(title)
                                       for title,rel in links)
                html.append(f'<dt>{label}</dt><dd>{value}</dd>')
            html.append('</dl></details>')
        html.append('''<script>
const q=document.querySelector('#q'), rating=document.querySelector('#rating');
function filter(){
 let n=0;
 for(const el of document.querySelectorAll('[data-rating]')){
  el.hidden=Boolean((rating.value&&el.dataset.rating!==rating.value)||!el.textContent.toLowerCase().includes(q.value.toLowerCase()));
  if(!el.hidden)n++;
 }
 document.querySelector('#total').textContent='显示 '+n+' 条';
}
q.oninput=rating.onchange=filter;filter()
</script>''')
    if logs is not None:
        scope = f'每份最多保留末尾 {limit} 行' if limit else '保留全部可用行'
        html.append(f'<h2>运行日志 · {len(logs)} 份</h2><p>{scope}。点击文件名查看文本，展开可查看最后 5 条错误线索。</p>')
        for name,rel,samples in logs:
            html.append(f'<details><summary><a href="{rel}">{escape(name)}</a>　'
                        f'<small>{"有错误线索" if samples else "未匹配错误关键词"}</small></summary>'
                        f'<pre>{escape(samples)}</pre></details>')
    (out/'index.html').write_text('\n'.join(html)+'</html>',encoding='utf8')


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--project',help='运行中的 Docker Compose 项目名')
    source.add_argument('--snapshot',type=Path,help='快照时间目录')
    parser.add_argument('--only',choices=['feedback','logs','all'],default='all')
    parser.add_argument('--lines',type=int,default=2000,help='每份日志保留末尾行数，0 表示全部')
    parser.add_argument('--output',type=Path,help='指定尚不存在的输出目录')
    args = parser.parse_args()
    if args.lines < 0:
        parser.error('日志行数不能为负')
    out = (args.output or Path('reports')/datetime.now().strftime('%Y%m%d-%H%M%S-%f')).resolve()
    if out.exists():
        parser.error('输出目录已存在，请更换新目录')
    fb, logs = args.only != 'logs', args.only != 'feedback'
    with tempfile.TemporaryDirectory() as folder:
        temp = Path(folder)
        if args.snapshot:
            root = args.snapshot.resolve()
            label = root.name
            if out.is_relative_to(root):
                parser.error('请将报告放在快照目录之外')
        else:
            root = temp/'input'
            (root/'logs').mkdir(parents=True)
            label = args.project
            live(args.project,root,fb,logs,args.lines)
        files = root/'files.tar.gz'
        paths = [p for p in (root/'logs').iterdir() if p.name.endswith(('.tar.gz','.log'))] if logs else []
        if args.snapshot:
            verify(root,paths+([files] if fb else []))
        out.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=out.parent) as work:
            stage = Path(work)/'report'
            stage.mkdir()
            rows = feedback_rows(files,stage,temp/'files') if fb else None
            entries = logs_to_text(paths,stage,args.lines) if logs else None
            render(stage,rows,entries,label,args.lines)
            if os.name == 'nt':
                shutil.copytree(stage, out)
            else:
                stage.rename(out)
        if fb:
            print('反馈',len(rows),'附件',sum(bool(rel) for _,links in rows for _,rel in links))
        if logs:
            print('日志',len(entries))
        print(out/'index.html')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.CalledProcessError) as exc:
        raise SystemExit(str(exc))
