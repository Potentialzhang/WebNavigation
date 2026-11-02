#!/usr/bin/env python3
"""
网页导航 - 后端 API 服务
增量接口：每个操作只修改对应数据，锁内原子读-改-写，彻底避免并发覆盖
"""

import json
import os
import re
import time
import threading
import html as html_lib
import hmac
import secrets
from datetime import timedelta
import urllib.request
from urllib.parse import urljoin, quote
from flask import Flask, jsonify, request, session, send_from_directory
from werkzeug.security import check_password_hash

app = Flask(__name__)

# 登录配置：不需要账户，整站共用一个密码。
# NAV_PASSWORD_HASH 优先于 NAV_PASSWORD，适合不在环境变量中保存明文密码的部署方式。
_configured_password = os.environ.get('NAV_PASSWORD', '')
_configured_password_hash = os.environ.get('NAV_PASSWORD_HASH', '')
_secret_source = os.environ.get('NAV_SECRET_KEY') or _configured_password or secrets.token_hex(32)
app.config.update(
    SECRET_KEY=_secret_source,
    PERMANENT_SESSION_LIFETIME=timedelta(days=int(os.environ.get('NAV_SESSION_DAYS', '7'))),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE='Lax',
    SESSION_COOKIE_SECURE=os.environ.get('NAV_COOKIE_SECURE', '').lower() in ('1', 'true', 'yes'),
)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
# 容器部署时通过 NAV_DATA_DIR 将数据落到挂载卷；非容器运行继续默认使用项目目录。
DATA_DIR = os.environ.get('NAV_DATA_DIR', BASE_DIR)
DATA_FILE = os.environ.get('NAV_DATA_FILE', os.path.join(DATA_DIR, 'data.json'))
_lock = threading.Lock()

DEFAULT_DATA = {
    "settings": {"theme": "light", "thumbMode": "favicon", "columnCount": "auto"},
    "tabs": [{"id": "all", "name": "全部", "icon": "🏠", "protected": True}],
    "bookmarks": []
}


# ─── 内部工具 ────────────────────────────────────────────────────

def read_data():
    if not os.path.exists(DATA_FILE):
        return json.loads(json.dumps(DEFAULT_DATA))
    with open(DATA_FILE, 'r', encoding='utf-8') as f:
        return json.load(f)


def write_data(data):
    data['lastModified'] = int(time.time() * 1000)  # ms 时间戳，用于客户端判断新旧
    os.makedirs(os.path.dirname(DATA_FILE), exist_ok=True)
    with open(DATA_FILE, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def ok():
    return jsonify({'ok': True})


def err(msg, code=400):
    return jsonify({'error': msg}), code


# ─── 登录认证 ──────────────────────────────────────────────────

_login_attempts = {}
_login_attempts_lock = threading.Lock()
_MAX_LOGIN_ATTEMPTS = 5
_LOGIN_WINDOW_SECONDS = 300


def _password_is_valid(password):
    if _configured_password_hash:
        try:
            return check_password_hash(_configured_password_hash, password)
        except (ValueError, TypeError):
            return False
    if not _configured_password:
        return False
    return hmac.compare_digest(password, _configured_password)


def _login_is_rate_limited(client_ip):
    now = time.time()
    with _login_attempts_lock:
        attempts = [t for t in _login_attempts.get(client_ip, [])
                    if now - t < _LOGIN_WINDOW_SECONDS]
        _login_attempts[client_ip] = attempts
        return len(attempts) >= _MAX_LOGIN_ATTEMPTS


def _record_login_failure(client_ip):
    with _login_attempts_lock:
        _login_attempts.setdefault(client_ip, []).append(time.time())


@app.before_request
def require_login():
    """保护所有 API；静态文件由同一个容器内的 Flask/Gunicorn 提供。"""
    if not request.path.startswith('/api/'):
        return None
    if request.endpoint in ('auth_status', 'login'):
        return None
    if not session.get('authenticated'):
        return err('请先登录', 401)
    # 浏览器同源请求携带会话 Cookie，同时必须携带会话内的 CSRF token。
    if request.method not in ('GET', 'HEAD', 'OPTIONS'):
        csrf_token = request.headers.get('X-CSRF-Token', '')
        expected = session.get('csrf_token', '')
        if not expected or not hmac.compare_digest(csrf_token, expected):
            return err('CSRF 校验失败，请刷新页面后重试', 403)
    return None


@app.route('/api/auth/status', methods=['GET'])
def auth_status():
    authenticated = bool(session.get('authenticated'))
    return jsonify({
        'authenticated': authenticated,
        'csrfToken': session.get('csrf_token', '') if authenticated else '',
    })


@app.route('/api/auth/login', methods=['POST'])
def login():
    if not _configured_password and not _configured_password_hash:
        return err('服务端尚未配置 NAV_PASSWORD 或 NAV_PASSWORD_HASH', 503)

    client_ip = request.headers.get('X-Real-IP', request.remote_addr or 'unknown')
    if _login_is_rate_limited(client_ip):
        return err('登录尝试过于频繁，请 5 分钟后再试', 429)

    payload = request.get_json(silent=True) or {}
    password = payload.get('password', '')
    if not isinstance(password, str) or not _password_is_valid(password):
        _record_login_failure(client_ip)
        return err('密码错误', 401)

    session.clear()
    session.permanent = True
    session['authenticated'] = True
    session['csrf_token'] = secrets.token_urlsafe(32)
    return jsonify({'ok': True, 'csrfToken': session['csrf_token']})


@app.route('/api/auth/logout', methods=['POST'])
def logout():
    session.clear()
    return ok()


# ─── 前端静态文件（与 API 一起由同一个容器提供）──────────────

@app.route('/healthz')
def health():
    return jsonify({'ok': True})


@app.route('/')
def index():
    return send_from_directory(BASE_DIR, 'index.html')


@app.route('/<path:filename>')
def frontend_file(filename):
    # 不让未知的 /api/ 路径被 SPA fallback 吞掉，便于正确返回 API 404。
    if filename == 'api' or filename.startswith('api/'):
        return err('接口不存在', 404)
    # 仅允许前端资源被 Flask 直接提供，避免 data.json、server.py 等文件泄露。
    allowed_files = {'app.js', 'style.css', 'logo.svg', 'index.html'}
    if filename in allowed_files:
        return send_from_directory(BASE_DIR, filename)
    return err('页面不存在', 404)


@app.errorhandler(Exception)
def handle_exception(e):
    """兜底：所有未捕获异常统一返回 JSON，避免 Flask 默认 HTML 错误页"""
    return jsonify({'error': str(e)}), 500

@app.errorhandler(404)
def handle_404(e):
    return jsonify({'error': '接口不存在'}), 404

@app.errorhandler(405)
def handle_405(e):
    return jsonify({'error': '方法不允许'}), 405


# ─── 网页信息抓取（服务端执行，绕过浏览器跨域限制）─────────────

@app.route('/api/fetch-info')
def fetch_info():
    url = request.args.get('url', '').strip()
    if not url:
        return err('缺少 url 参数')
    # 对 URL 中的非 ASCII 字符（如中文路径）进行编码，保留合法 URL 字符
    try:
        url.encode('ascii')
    except UnicodeEncodeError:
        url = quote(url, safe=':/?#[]@!$&\'()*+,;=%')
    try:
        req = urllib.request.Request(
            url,
            headers={'User-Agent': 'Mozilla/5.0 (compatible; NavFetcher/1.0)'}
        )
        with urllib.request.urlopen(req, timeout=8) as resp:
            # 尝试从 Content-Type 拿编码，否则默认 utf-8
            ct = resp.headers.get('Content-Type', '')
            charset = 'utf-8'
            if 'charset=' in ct:
                charset = ct.split('charset=')[-1].split(';')[0].strip()
            raw = resp.read(400_000)  # 最多读 400KB

        page = raw.decode(charset, errors='ignore')

        # 提取 title
        m = re.search(r'<title[^>]*>([^<]+)</title>', page, re.I)
        title = html_lib.unescape(m.group(1).strip())[:80] if m else ''

        # 提取 description
        desc = ''
        for pat in [
            r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']{1,300})["\']',
            r'<meta[^>]+content=["\']([^"\']{1,300})["\'][^>]+name=["\']description["\']',
        ]:
            m = re.search(pat, page, re.I)
            if m:
                desc = html_lib.unescape(m.group(1).strip())[:160]
                break

        # 提取 <base href> 作为相对路径解析基准（如 Grafana）
        base_url = url
        base_m = re.search(r'<base[^>]+href=["\']([^"\']+)["\']', page, re.I)
        if base_m:
            base_url = urljoin(url, base_m.group(1).strip())

        # 提取 favicon：优先 apple-touch-icon，再 shortcut icon，再普通 icon
        favicon = ''
        for rel_kw in ['apple-touch-icon', 'shortcut icon', 'icon']:
            for pat in [
                rf'<link[^>]+rel=["\'][^"\']*{re.escape(rel_kw)}[^"\']*["\'][^>]+href=["\']([^"\']+)["\']',
                rf'<link[^>]+href=["\']([^"\']+)["\'][^>]+rel=["\'][^"\']*{re.escape(rel_kw)}[^"\']*["\']',
            ]:
                m = re.search(pat, page, re.I)
                if m:
                    favicon = urljoin(base_url, m.group(1).strip())
                    break
            if favicon:
                break

        # 没找到 <link> 标签时直接返回空，不猜测
        if not favicon:
            pass

        return jsonify({'title': title, 'desc': desc, 'favicon': favicon})

    except urllib.error.URLError as e:
        return err(f'无法访问目标网址：{e.reason}', 502)
    except Exception as e:
        return err(str(e), 500)


# ─── 全量读取（初始加载 & 自动刷新用）────────────────────────────

@app.route('/api/data', methods=['GET'])
def get_data():
    try:
        return jsonify(read_data())
    except Exception as e:
        return err(str(e), 500)


# ─── 书签（增量）────────────────────────────────────────────────

@app.route('/api/bookmarks', methods=['POST'])
def add_bookmark():
    """新增书签"""
    bm = request.get_json(force=True)
    if not bm or not bm.get('id') or not bm.get('url'):
        return err('缺少必要字段 id / url')
    with _lock:
        data = read_data()
        if any(b['id'] == bm['id'] for b in data['bookmarks']):
            return err('id 已存在', 409)
        data['bookmarks'].append(bm)
        write_data(data)
    return ok()


@app.route('/api/bookmarks/reorder', methods=['PUT'])
def reorder_bookmarks():
    """按传入 id 列表重排书签顺序"""
    ids = request.get_json(force=True)
    if not isinstance(ids, list):
        return err('invalid data')
    with _lock:
        data = read_data()
        bm_map = {b['id']: b for b in data['bookmarks']}
        ordered = [bm_map[i] for i in ids if i in bm_map]
        # 保留未出现在列表里的书签（容错）
        present = set(ids)
        for bm in data['bookmarks']:
            if bm['id'] not in present:
                ordered.append(bm)
        data['bookmarks'] = ordered
        write_data(data)
    return ok()


@app.route('/api/bookmarks/<bm_id>', methods=['PUT'])
def update_bookmark(bm_id):
    """更新书签（只改传入的字段，id 不可修改）"""
    updates = request.get_json(force=True)
    if not isinstance(updates, dict):
        return err('invalid data')
    updates.pop('id', None)  # 不允许修改 id
    # 仅更新点击次数时不修改 lastModified，避免触发客户端同步仲裁覆盖本地未同步的编辑
    clicks_only = set(updates.keys()) <= {'clicks'}
    with _lock:
        data = read_data()
        for bm in data['bookmarks']:
            if bm['id'] == bm_id:
                bm.update(updates)
                if clicks_only:
                    # 直接写文件，跳过 lastModified 更新，避免触发客户端同步仲裁
                    with open(DATA_FILE, 'w', encoding='utf-8') as f:
                        json.dump(data, f, ensure_ascii=False, indent=2)
                else:
                    write_data(data)
                return ok()
    return err('书签不存在', 404)


@app.route('/api/bookmarks/<bm_id>', methods=['DELETE'])
def delete_bookmark(bm_id):
    """删除书签"""
    with _lock:
        data = read_data()
        before = len(data['bookmarks'])
        data['bookmarks'] = [b for b in data['bookmarks'] if b['id'] != bm_id]
        if len(data['bookmarks']) == before:
            return err('书签不存在', 404)
        write_data(data)
    return ok()


# ─── 分类（增量）────────────────────────────────────────────────

@app.route('/api/tabs/reorder', methods=['PUT'])
def reorder_tabs():
    """按传入 id 列表重排分类顺序"""
    ids = request.get_json(force=True)
    if not isinstance(ids, list):
        return err('invalid data')
    with _lock:
        data = read_data()
        tab_map = {t['id']: t for t in data['tabs']}
        ordered = [tab_map[i] for i in ids if i in tab_map]
        present = set(ids)
        for t in data['tabs']:
            if t['id'] not in present:
                ordered.append(t)
        data['tabs'] = ordered
        write_data(data)
    return ok()


@app.route('/api/tabs', methods=['POST'])
def add_tab():
    """新增分类"""
    tab = request.get_json(force=True)
    if not tab or not tab.get('id') or not tab.get('name'):
        return err('缺少必要字段 id / name')
    with _lock:
        data = read_data()
        if any(t['id'] == tab['id'] for t in data['tabs']):
            return err('id 已存在', 409)
        data['tabs'].append(tab)
        write_data(data)
    return ok()


@app.route('/api/tabs/<tab_id>', methods=['PUT'])
def update_tab(tab_id):
    """更新分类"""
    updates = request.get_json(force=True)
    if not isinstance(updates, dict):
        return err('invalid data')
    updates.pop('id', None)
    updates.pop('protected', None)  # 不允许修改保护标记
    with _lock:
        data = read_data()
        for tab in data['tabs']:
            if tab['id'] == tab_id:
                tab.update(updates)
                write_data(data)
                return ok()
    return err('分类不存在', 404)


@app.route('/api/tabs/<tab_id>', methods=['DELETE'])
def delete_tab(tab_id):
    """删除分类（不级联删除该分类下的书签，由前端自行处理）"""
    with _lock:
        data = read_data()
        tab = next((t for t in data['tabs'] if t['id'] == tab_id), None)
        if not tab:
            return err('分类不存在', 404)
        if tab.get('protected'):
            return err('该分类受保护，不可删除', 403)
        data['tabs'] = [t for t in data['tabs'] if t['id'] != tab_id]
        write_data(data)
    return ok()


# ─── 设置（增量）────────────────────────────────────────────────

@app.route('/api/settings', methods=['PUT'])
def update_settings():
    """更新设置（只改传入的 key）"""
    updates = request.get_json(force=True)
    if not isinstance(updates, dict):
        return err('invalid data')
    with _lock:
        data = read_data()
        data.setdefault('settings', {}).update(updates)
        write_data(data)
    return ok()


# ─── 批量操作（仅用于导入 & 清空）──────────────────────────────

@app.route('/api/data', methods=['POST'])
def replace_all():
    """全量替换，仅供数据导入和清空使用"""
    new_data = request.get_json(force=True)
    if not isinstance(new_data, dict) or 'tabs' not in new_data or 'bookmarks' not in new_data:
        return err('数据格式错误')
    with _lock:
        write_data(new_data)
    return ok()


if __name__ == '__main__':
    app.run(host='0.0.0.0', port=5678, debug=False)
