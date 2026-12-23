"""Serve the website and report on loopback only, with an isolated temporary DB."""
import mimetypes
import os
import tempfile
from pathlib import Path
from wsgiref.simple_server import make_server

site = Path(__file__).resolve().parents[1] / 'website'


def preview(env, start_response):
    path = env['PATH_INFO']
    if path.startswith('/stats'):
        return app(env, start_response)
    file = (site / (path.lstrip('/') or 'index.html')).resolve()
    if not file.is_relative_to(site) or not file.is_file():
        start_response('404 Not Found', [])
        return []
    mime = mimetypes.guess_type(file.name)[0] or 'application/octet-stream'
    start_response('200 OK', [('Content-Type', mime)])
    return [file.read_bytes()]


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as folder:
        os.environ.update(STATS_DB=str(Path(folder) / 'preview.sqlite3'),
                          STATS_ORIGIN='http://127.0.0.1:18765', STATS_PASSWORD='preview')
        from app import app
        print('http://127.0.0.1:18765/   /stats/  admin / preview', flush=True)
        with make_server('127.0.0.1', 18765, preview) as server:
            server.serve_forever()
