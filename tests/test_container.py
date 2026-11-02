"""Real TCP regression tests. Run after building: NAV_TEST_IMAGE=... python3 -m unittest discover -s tests -v."""

import http.cookiejar
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.error
import urllib.request
import uuid


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True).strip()


class ContainerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.name = 'web-nav-test-' + uuid.uuid4().hex[:10]
        cls.data = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.data.cleanup)
        docker('run', '-d', '--name', cls.name, '--restart', 'on-failure:3',
               '--health-interval=1s', '--health-start-period=0s',
               '-e', 'NAV_PASSWORD=test-password', '-e', 'NAV_SECRET_KEY=test-secret',
               '-v', cls.data.name + ':/data', '-p', '127.0.0.1::5678',
               os.environ.get('NAV_TEST_IMAGE', 'web-nav:latest'))
        cls.addClassCleanup(lambda: docker('rm', '-f', cls.name))
        cls.port = int(docker('port', cls.name, '5678/tcp').rsplit(':', 1)[1])
        cls.base = f'http://127.0.0.1:{cls.port}'
        cls.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        cls.wait_ready()

    @classmethod
    def wait_ready(cls, timeout=15):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                # Docker may assign another ephemeral host port after a restart.
                cls.port = int(docker('port', cls.name, '5678/tcp').rsplit(':', 1)[1])
                cls.base = f'http://127.0.0.1:{cls.port}'
                with cls.opener.open(cls.base + '/healthz', timeout=1) as response:
                    if response.status == 200:
                        return
            except (OSError, ValueError, IndexError, subprocess.CalledProcessError):
                pass
            time.sleep(0.2)
        raise AssertionError('Container did not become ready:\n' + docker('logs', cls.name))

    def test_health_and_private_backend(self):
        with self.opener.open(self.base + '/healthz', timeout=2) as response:
            self.assertEqual(json.load(response), {'ok': True})
        for path in ('/', '/app.js', '/style.css', '/logo.svg'):
            with self.opener.open(self.base + path, timeout=2) as response:
                self.assertEqual(response.status, 200)
                self.assertGreater(len(response.read()), 100)
        docker('exec', self.name, 'python', '/app/container_entrypoint.py', '--check')
        # A container's non-loopback interface must not expose Gunicorn.
        result = docker('exec', self.name, 'python', '-c',
                        'import socket; s=socket.socket(); s.settimeout(1); '
                        'print(s.connect_ex((socket.gethostbyname(socket.gethostname()),5679)))')
        self.assertNotEqual(result, '0')

    def test_login_large_bookmark_and_csrf(self):
        browser = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

        def request(path, method='GET', body=None, csrf=None):
            headers = {'Content-Type': 'application/json'}
            if csrf:
                headers['X-CSRF-Token'] = csrf
            req = urllib.request.Request(
                self.base + path, method=method, headers=headers,
                data=json.dumps(body).encode() if body is not None else None)
            with browser.open(req, timeout=5) as response:
                return json.load(response)

        with self.assertRaises(urllib.error.HTTPError) as error:
            request('/api/data')
        self.assertEqual(error.exception.code, 401)
        token = request('/api/auth/login', 'POST', {'password': 'test-password'})['csrfToken']
        bookmark = {'id': 'regression', 'url': 'https://example.com',
                    'thumb': 'data:image/png;base64,' + 'A' * (3 * 1024 * 1024)}
        with self.assertRaises(urllib.error.HTTPError) as error:
            request('/api/bookmarks', 'POST', bookmark)
        self.assertEqual(error.exception.code, 403)
        self.assertTrue(request('/api/bookmarks', 'POST', bookmark, token)['ok'])
        self.assertEqual(request('/api/data')['bookmarks'], [bookmark])
        self.assertTrue(request('/api/bookmarks/regression', 'DELETE', csrf=token)['ok'])
        self.assertEqual(request('/api/data')['bookmarks'], [])
        self.assertEqual(json.loads(Path(self.data.name, 'data.json').read_text())['bookmarks'], [])

    def test_oversized_body_is_rejected_before_upload(self):
        with socket.create_connection(('127.0.0.1', self.port), timeout=2) as conn:
            conn.sendall(b'POST /api/auth/login HTTP/1.1\r\nHost: localhost\r\n'
                         b'Content-Length: 67108865\r\n\r\n')
            self.assertIn(b' 413 ', conn.recv(4096))

    def test_slow_clients_do_not_exhaust_threads_and_are_closed(self):
        payloads = [
            b'',  # Idle TCP client.
            b'GET / HTTP/1.1\r\nHost: localhost\r\nX-Slow: ',
            b'POST /api/auth/login HTTP/1.1\r\nHost: localhost\r\n'
            b'Content-Type: application/json\r\nContent-Length: 1000\r\n\r\n{',
            b'POST /api/auth/login HTTP/1.1\r\nHost: localhost\r\n'
            b'Transfer-Encoding: chunked\r\n\r\n100\r\na',
        ]
        connections = []
        try:
            for payload in payloads:
                for _ in range(8):
                    conn = socket.create_connection(('127.0.0.1', self.port), timeout=2)
                    connections.append(conn)
                    if payload:
                        conn.sendall(payload)
            time.sleep(0.5)
            for _ in range(5):
                with self.opener.open(self.base + '/api/auth/status', timeout=2) as response:
                    self.assertEqual(response.status, 200)
                    self.assertFalse(json.load(response)['authenticated'])
            deadline = time.monotonic() + 13
            for conn in connections:
                conn.settimeout(max(0.1, deadline - time.monotonic()))
                try:
                    response = conn.recv(4096)
                except ConnectionResetError:
                    response = b''
                self.assertTrue(not response or b' 408 ' in response, response)
            self.wait_ready()
        finally:
            for conn in connections:
                conn.close()

    def test_y_failed_deploy_restores_previous_container(self):
        previous_id = docker('inspect', '-f', '{{.Id}}', self.name)
        with tempfile.TemporaryDirectory() as deployment:
            config = Path(deployment, 'config')
            config.mkdir()
            Path(config, 'nav.env').write_text('NAV_PASSWORD=test-password\nNAV_SECRET_KEY=test-secret\n')
            env = dict(os.environ, NAV_CONTAINER=self.name, NAV_DEPLOY_DIR=deployment,
                       NAV_IMAGE=os.environ.get('NAV_TEST_IMAGE', 'web-nav:latest'),
                       NAV_HOST_PORT='invalid-port')
            result = subprocess.run(
                ['bash', str(Path(__file__).resolve().parents[1] / 'docker-deploy.sh')],
                env=env, capture_output=True, text=True, timeout=30)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('恢复旧容器', result.stderr)
        self.assertEqual(docker('inspect', '-f', '{{.Id}}', self.name), previous_id)
        self.wait_ready()

    def test_z_watchdog_restarts_a_live_but_frozen_backend(self):
        before = int(docker('inspect', '-f', '{{.RestartCount}}', self.name))
        # Freeze the master too, so Gunicorn's own heartbeat cannot rescue us.
        docker('exec', self.name, 'python', '-c',
               'import os,signal; from pathlib import Path; '
               'pids=Path("/proc/1/task/1/children").read_text().split(); '
               'pid=next(int(p) for p in pids if b"gunicorn" in '
               'Path(f"/proc/{p}/cmdline").read_bytes()); '
               'os.killpg(pid, signal.SIGSTOP)')
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if int(docker('inspect', '-f', '{{.RestartCount}}', self.name)) > before:
                self.wait_ready()
                return
            time.sleep(1)
        self.fail('Watchdog did not restart frozen backend:\n' + docker('logs', self.name))


if __name__ == '__main__':
    unittest.main()
