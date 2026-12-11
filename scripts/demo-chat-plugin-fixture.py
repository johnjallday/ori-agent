#!/usr/bin/env python3
"""Serve two disposable plugin repositories over loopback HTTPS. No remote push.

Usage: python3 scripts/demo-chat-plugin-fixture.py NEW_DIRECTORY [PORT]
Launch the isolated demo server with GIT_SSL_CAINFO=NEW_DIRECTORY/ca.pem.
"""
import http.server
import os
import pathlib
import shutil
import ssl
import subprocess
import sys

root = pathlib.Path(sys.argv[1]).resolve()
root.mkdir(mode=0o700, parents=True, exist_ok=False)
port = int(sys.argv[2]) if len(sys.argv) > 2 else 19443
fixture = pathlib.Path(__file__).resolve().parents[1] / 'tests/fixtures/chat-setup-plugin'
env = {
    'PATH': os.environ['PATH'], 'HOME': str(root),
    'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull,
}
for name in ('notebook', 'offline'):
    path = root / name
    shutil.copytree(fixture, path)
    if name == 'offline':
        manifest = path / '.claude-plugin/plugin.json'
        manifest.write_text(manifest.read_text().replace('chat-setup-demo', 'chat-setup-offline'))
        (path / 'notebook.cjs').write_text('process.exit(1);\n')
        shutil.rmtree(path / 'skills')
    for args in (
        ['init', '-q', '--template='], ['add', '.'],
        ['-c', 'user.name=Demo', '-c', 'user.email=demo@localhost', 'commit', '-qm', 'Demo fixture'],
    ):
        subprocess.run(['git', *args], cwd=path, env=env, check=True)

subprocess.run([
    'openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
    '-keyout', str(root / 'key.pem'), '-out', str(root / 'ca.pem'), '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
backend = pathlib.Path(subprocess.check_output(['git', '--exec-path'], text=True).strip()) / 'git-http-backend'
endpoints = {f'/{repo}/{end}' for repo in ('notebook', 'offline') for end in ('info/refs', 'git-upload-pack')}


class Handler(http.server.BaseHTTPRequestHandler):
    def serve_git(self):
        path, _, query = self.path.partition('?')
        if path not in endpoints:
            self.send_error(404)
            return
        size = int(self.headers.get('Content-Length', '0'))
        if not 0 <= size <= 65536:
            self.send_error(413)
            return
        output = subprocess.run(
            [str(backend)], input=self.rfile.read(size), capture_output=True, timeout=10,
            env={**env, 'GIT_PROJECT_ROOT': str(root), 'GIT_HTTP_EXPORT_ALL': '1', 'PATH_INFO': path,
                 'REQUEST_METHOD': self.command, 'QUERY_STRING': query,
                 'CONTENT_TYPE': self.headers.get('Content-Type', ''), 'CONTENT_LENGTH': str(size)},
        ).stdout
        headers, _, body = output.partition(b'\r\n\r\n')
        items = dict(line.split(': ', 1) for line in headers.decode('ascii').split('\r\n') if ': ' in line)
        self.send_response(int(items.get('Status', '200').split()[0]))
        self.send_header('Content-Type', items.get('Content-Type', 'text/plain'))
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = serve_git


server = http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain(root / 'ca.pem', root / 'key.pem')
server.socket = tls.wrap_socket(server.socket, server_side=True)
print(f'Fixture links: https://127.0.0.1:{port}/notebook and /offline', flush=True)
server.serve_forever()
