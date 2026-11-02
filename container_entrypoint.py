"""Supervise nginx and Gunicorn; exit on HTTP failure so Docker can restart us."""

import json
import os
import signal
import subprocess
import sys
import time
import urllib.request


def check_health():
    # Test the complete nginx -> Gunicorn -> Flask path, without environment proxies.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open('http://127.0.0.1:5678/healthz', timeout=2) as response:
        return response.status == 200 and json.loads(response.read(128)) == {'ok': True}


def main():
    stopping = False
    children = []

    def stop(_signum, _frame):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    failures = 0
    try:
        children.append(subprocess.Popen(
            ['gunicorn', '--config', '/app/gunicorn.conf.py', 'server:app'],
            start_new_session=True,
        ))
        children.append(subprocess.Popen(
            ['nginx', '-g', 'daemon off;'], start_new_session=True,
        ))
        next_check = time.monotonic() + 10
        while not stopping:
            if any(child.poll() is not None for child in children):
                print('A service process exited; restarting container.', flush=True)
                return 1
            if time.monotonic() >= next_check:
                try:
                    healthy = check_health()
                except Exception as exc:
                    print(f'HTTP health check failed: {exc}', flush=True)
                    healthy = False
                failures = 0 if healthy else failures + 1
                if failures >= 3:
                    print('HTTP health check failed 3 times; restarting container.', flush=True)
                    return 1
                next_check = time.monotonic() + 10
            time.sleep(0.25)
        return 0
    finally:
        for child in children:
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        deadline = time.monotonic() + 5
        for child in children:
            try:
                child.wait(timeout=max(0, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()


if __name__ == '__main__':
    if sys.argv[1:] == ['--check']:
        try:
            sys.exit(0 if check_health() else 1)
        except Exception:
            sys.exit(1)
    sys.exit(main())
