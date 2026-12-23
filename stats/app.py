"""Bob Work website statistics. Mount this WSGI app at /stats/ without stripping the prefix."""
import base64
import hmac
import os
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from html import escape
from json import loads
from pathlib import Path
from urllib.parse import parse_qs

ROOT = Path(__file__).resolve().parent
TEMPLATE = (ROOT / 'report.html').read_text(encoding='utf-8')
DB = os.environ.get('STATS_DB', str(ROOT / 'usage.sqlite3'))
ORIGIN = os.environ.get('STATS_ORIGIN', 'https://work.bob-api.com')
PASSWORD = os.environ.get('STATS_PASSWORD', '')
PERIODS = {1: '今天', 7: '近 7 天', 30: '近 30 天', 90: '近 90 天'}
PACKAGES = {
    'win-exe': 'Windows 安装版',
    'win-zip': 'Windows 免安装版',
    'win-mirror': 'Windows 国内镜像',
    'mac-arm64': 'macOS Apple 芯片',
    'mac-x64': 'macOS Intel',
}


def today():
    return datetime.now(timezone(timedelta(hours=8))).date()


def prune(db):
    db.execute('DELETE FROM usage WHERE day < ?', ((today() - timedelta(days=89)).isoformat(),))


with closing(sqlite3.connect(DB)) as db, db:
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('''CREATE TABLE IF NOT EXISTS usage (
        day TEXT, visitor TEXT, source TEXT, package TEXT, hits INTEGER,
        PRIMARY KEY(day, visitor, source, package)
    ) WITHOUT ROWID''')
    prune(db)


def record(db, body):
    data = loads(body.decode('utf-8'))
    if not isinstance(data, dict) or data.keys() != {'visitor', 'source', 'platform'}:
        return False
    visitor, source, package = data['visitor'], data['source'], data['platform']
    if not isinstance(visitor, str) or not re.fullmatch(
            r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}', visitor):
        return False
    if not isinstance(source, str) or not re.fullmatch(r'[\w.-]{1,100}', source):
        return False
    if package is not None and (not isinstance(package, str) or package not in PACKAGES):
        return False
    with db:
        prune(db)
        db.execute('''INSERT INTO usage VALUES (?, ?, ?, ?, 1)
            ON CONFLICT(day, visitor, source, package) DO UPDATE SET hits = hits + 1''',
            (today().isoformat(), visitor, source, package or ''))
    return True


def report(db, days):
    end = today()
    start = end - timedelta(days=days - 1)
    params = (start.isoformat(), end.isoformat())
    scope = ' FROM usage WHERE day BETWEEN ? AND ?'
    visitors, views, clicks, people = db.execute('''
        SELECT count(DISTINCT visitor), coalesce(sum(hits) FILTER (WHERE package = ''), 0),
               coalesce(sum(hits) FILTER (WHERE package != ''), 0),
               count(DISTINCT visitor) FILTER (WHERE package != '')''' + scope, params).fetchone()
    totals = dict(db.execute('SELECT package, sum(hits)' + scope + ' GROUP BY package', params))
    packages = []
    for key, name in PACKAGES.items():
        count = totals.get(key, 0)
        ratio = count / max(clicks, 1)
        packages.append(f'<tr><td>{name}<meter value="{ratio}"></meter></td>'
                        f'<td>{count:,}</td><td>{ratio:.1%}</td></tr>')
    channels = []
    for source, users, downloads in db.execute('''
        SELECT source, count(DISTINCT visitor), sum(CASE WHEN package != '' THEN hits ELSE 0 END)
        ''' + scope + ' GROUP BY source ORDER BY 2 DESC, 3 DESC, source', params):
        label = '直接访问或来源未知' if source == 'direct' else escape(source)
        channels.append(f'<tr><td>{label}</td><td>{users:,}</td><td>{downloads:,}</td></tr>')
    links = []
    for n, name in PERIODS.items():
        active = ' aria-current="page"' if days == n else ''
        links.append(f'<a href="?days={n}"{active}>{name}</a>')
    values = dict(periods=''.join(links), range=f'{start} 至 {end}', visitors=f'{visitors:,}',
                  views=f'{views:,}', clicks=f'{clicks:,}', people=f'{people:,}',
                  platforms=''.join(packages), sources=''.join(channels) or
                  '<tr><td colspan="3" class="empty">所选日期内暂无访问记录</td></tr>')
    return re.sub(r'{{(\w+)}}', lambda m: values[m[1]], TEMPLATE)


def app(env, start_response):
    def respond(status, body='', extra=()):
        headers = [('Cache-Control', 'private, no-store'), ('X-Content-Type-Options', 'nosniff'),
                   ('Referrer-Policy', 'no-referrer'), ('X-Robots-Tag', 'noindex'),
                   ('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'")]
        if body:
            headers.append(('Content-Type', 'text/html; charset=utf-8'))
        start_response(status, headers + list(extra))
        return [body.encode('utf-8')]

    path, method = env['PATH_INFO'], env['REQUEST_METHOD']
    if path == '/stats/event' and method == 'POST':
        if env.get('HTTP_ORIGIN') != ORIGIN:
            return respond('403 Forbidden')
        if env.get('CONTENT_TYPE', '').split(';')[0] != 'application/json':
            return respond('415 Unsupported Media Type')
        try:
            size = int(env.get('CONTENT_LENGTH') or '0')
            if not 0 < size <= 1024:
                return respond('413 Payload Too Large')
            with closing(sqlite3.connect(DB)) as db:
                if record(db, env['wsgi.input'].read(size)):
                    return respond('204 No Content')
        except (ValueError, RecursionError):
            pass
        return respond('400 Bad Request')

    if path in ('/stats', '/stats/') and method == 'GET':
        if not PASSWORD:
            return respond('503 Service Unavailable')
        expected = b'Basic ' + base64.b64encode(('admin:' + PASSWORD).encode())
        if not hmac.compare_digest(expected, env.get('HTTP_AUTHORIZATION', '').encode()):
            return respond('401 Unauthorized', extra=[('WWW-Authenticate', 'Basic realm="Bob Work"')])
        days = parse_qs(env.get('QUERY_STRING', '')).get('days', ['7'])[0]
        period = next((n for n in PERIODS if str(n) == days), 7)
        with closing(sqlite3.connect(DB)) as db:
            return respond('200 OK', report(db, period))
    return respond('404 Not Found')


if __name__ == '__main__':
    with closing(sqlite3.connect(DB)) as db, db:
        prune(db)
