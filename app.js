/* ===== app.js - 网页导航应用逻辑 ===== */

// ─── 数据初始化 ───────────────────────────────────────────────
const DEFAULT_DATA = {
  settings: { theme: 'light', thumbMode: 'favicon', columnCount: 'auto' },
  tabs: [
    { id: 'all', name: '全部', icon: '🏠', protected: true },
    { id: 'tab_work', name: '工作', icon: '💼' },
    { id: 'tab_tools', name: '工具', icon: '🛠️' },
    { id: 'tab_entertainment', name: '娱乐', icon: '🎮' },
  ],
  bookmarks: [
    { id: 'bm_github', title: 'GitHub', url: 'https://github.com', desc: '代码托管平台', category: 'tab_work', thumb: '' },
    { id: 'bm_google', title: 'Google', url: 'https://google.com', desc: '搜索引擎', category: 'tab_tools', thumb: '' },
  ]
};

const API = '/api/data';
const LS_KEY = 'nav_data';
const AUTH = { csrfToken: '', ready: false };
let appStarted = false;
let autoRefreshStarted = false;

function setAuthMessage(message, type = '') {
  const el = document.getElementById('authMessage');
  if (!el) return;
  el.textContent = message || '';
  el.className = 'auth-message' + (type ? ` ${type}` : '');
}

function showLoginScreen(message = '') {
  appStarted = false;
  document.getElementById('appShell').classList.remove('authenticated');
  document.getElementById('loginScreen').classList.add('visible');
  document.getElementById('loginPassword').focus();
  setAuthMessage(message);
}

function showApp() {
  document.getElementById('loginScreen').classList.remove('visible');
  document.getElementById('appShell').classList.add('authenticated');
}

async function checkAuth() {
  try {
    const resp = await fetch('/api/auth/status', { cache: 'no-store' });
    const data = await resp.json();
    if (data.authenticated) {
      AUTH.csrfToken = data.csrfToken || '';
      AUTH.ready = true;
      showApp();
      return true;
    }
    showLoginScreen();
    return false;
  } catch {
    showLoginScreen('无法连接服务器，请检查后端服务是否已启动。', 'error');
    return false;
  }
}

document.getElementById('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const passwordInput = document.getElementById('loginPassword');
  const submitBtn = document.getElementById('loginSubmitBtn');
  const password = passwordInput.value;
  if (!password) {
    setAuthMessage('请输入密码', 'error');
    passwordInput.focus();
    return;
  }
  submitBtn.disabled = true;
  submitBtn.textContent = '登录中…';
  setAuthMessage('');
  try {
    const resp = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `登录失败（HTTP ${resp.status}）`);
    AUTH.csrfToken = data.csrfToken || '';
    AUTH.ready = true;
    passwordInput.value = '';
    showApp();
    await initAppData();
  } catch (error) {
    setAuthMessage(error.message, 'error');
    passwordInput.select();
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = '进入导航';
  }
});

// 从 localStorage 读取（用于快速初始渲染）
function loadLocalData() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return JSON.parse(JSON.stringify(DEFAULT_DATA));
    return JSON.parse(raw);
  } catch { return JSON.parse(JSON.stringify(DEFAULT_DATA)); }
}

// 从服务器读取最新数据
async function loadFromServer() {
  try {
    const resp = await fetch(API, { cache: 'no-store' });
    if (resp.status === 401) {
      AUTH.ready = false;
      showLoginScreen('登录已过期，请重新登录。', 'error');
      return null;
    }
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (data && data.tabs && data.bookmarks) return data;
    return null;
  } catch { return null; }
}

// 仅写本地缓存（立即生效，保证离线可用）
function localSave() {
  localStorage.setItem(LS_KEY, JSON.stringify(appData));
}

// 标记本地数据刚被修改：更新时间戳后再保存
// 防止 init 时用旧服务器数据覆盖本地未同步完的修改
function markDirty() {
  appData.lastModified = Date.now();
  localSave();
}

// ─── 增量 API 层 ─────────────────────────────────────────────
// 每个操作对应服务器上的原子读-改-写，不会覆盖其他用户的并发修改

const api = {
  async _call(url, method, body) {
    setSyncStatus('syncing');
    try {
      const resp = await fetch(url, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(AUTH.csrfToken ? { 'X-CSRF-Token': AUTH.csrfToken } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      if (resp.status === 401) {
        AUTH.ready = false;
        showLoginScreen('登录已过期，请重新登录。', 'error');
      }
      if (!resp.ok) {
        const e = await resp.json().catch(() => ({}));
        throw new Error(e.error || 'HTTP ' + resp.status);
      }
      setSyncStatus('synced');
      return true;
    } catch (e) {
      setSyncStatus('error');
      showToast('⚠️ 服务器同步失败：' + e.message);
      return false;
    }
  },
  addBookmark:       (bm)      => api._call(`/api/bookmarks`,          'POST',   bm),
  updateBookmark:    (id, upd) => api._call(`/api/bookmarks/${id}`,    'PUT',    upd),
  deleteBookmark:    (id)      => api._call(`/api/bookmarks/${id}`,    'DELETE'),
  reorderBookmarks:  (ids)     => api._call(`/api/bookmarks/reorder`,  'PUT',    ids),
  addTab:            (tab)     => api._call(`/api/tabs`,               'POST',   tab),
  updateTab:         (id, upd) => api._call(`/api/tabs/${id}`,         'PUT',    upd),
  deleteTab:         (id)      => api._call(`/api/tabs/${id}`,         'DELETE'),
  reorderTabs:       (ids)     => api._call(`/api/tabs/reorder`,       'PUT',    ids),
  updateSettings:    (upd)     => api._call(`/api/settings`,           'PUT',    upd),
  replaceAll:        (data)    => api._call(`/api/data`,               'POST',   data),
};

// 同步状态指示器
function setSyncStatus(status) {
  const badge = document.getElementById('syncBadge');
  badge.className = 'sync-badge ' + status;
  badge.title = { syncing: '同步中…', synced: '已同步到服务器', error: '同步失败，本地已保存' }[status] || '';
}

// 定期从服务器拉取最新数据（感知其他用户的修改）
function startAutoRefresh() {
  if (autoRefreshStarted) return;
  autoRefreshStarted = true;
  setInterval(async () => {
    if (!AUTH.ready) return;
    // 有 modal 打开时跳过，避免打断用户操作
    if (document.querySelector('.modal-overlay.open')) return;
    const serverData = await loadFromServer();
    if (!serverData) return;
    const serverTs = serverData.lastModified || 0;
    const localTs  = appData.lastModified  || 0;
    if (serverTs > localTs) {
      appData = serverData;
      localStorage.setItem(LS_KEY, JSON.stringify(appData));
      renderAll();
      showToast('📡 数据已由其他用户更新');
    }
  }, 30000); // 每 30 秒检查一次
}
let appData = loadLocalData(); // 先用本地缓存快速渲染，init() 后覆盖为服务器数据
let activeTabId = 'all';
let editingBookmarkId = null;
let editingTabId = null;
let searchQuery = '';
let viewMode = 'grid'; // 'grid' | 'bubble'

// ─── 主题 ────────────────────────────────────────────────────
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  document.getElementById('toggleThemeBtn').textContent = theme === 'dark' ? '☀️' : '🌙';
}

// ─── 缩略图相关工具 ──────────────────────────────────────────

// 12 种确定性渐变，基于域名 hash 选取，同一域名颜色始终一致
const GRADIENTS = [
  'linear-gradient(135deg,#667eea,#764ba2)',
  'linear-gradient(135deg,#f093fb,#f5576c)',
  'linear-gradient(135deg,#4facfe,#00f2fe)',
  'linear-gradient(135deg,#43e97b,#38f9d7)',
  'linear-gradient(135deg,#fa709a,#fee140)',
  'linear-gradient(135deg,#a18cd1,#fbc2eb)',
  'linear-gradient(135deg,#fccb90,#d57eeb)',
  'linear-gradient(135deg,#a1c4fd,#c2e9fb)',
  'linear-gradient(135deg,#fd7043,#ffca28)',
  'linear-gradient(135deg,#26c6da,#00e676)',
  'linear-gradient(135deg,#5c6bc0,#42a5f5)',
  'linear-gradient(135deg,#ef5350,#ff7043)',
];

function getThumbGradient(url) {
  const domain = (() => { try { return new URL(url).hostname; } catch { return url; } })();
  let hash = 0;
  for (let i = 0; i < domain.length; i++) hash = (hash * 31 + domain.charCodeAt(i)) | 0;
  return GRADIENTS[Math.abs(hash) % GRADIENTS.length];
}

function getOrigin(url) {
  try { return new URL(url).origin; } catch { return ''; }
}

function getHostname(url) {
  try { return new URL(url).hostname.replace('www.', ''); } catch { return ''; }
}

// 默认占位图标 SVG（地球图标，完全离线）
const DEFAULT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.85)" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;

// 无 logo 时的默认占位卡片
function generatedThumbHtml(gradient, hostname) {
  return `<div class="card-thumb-favicon" style="background:${gradient}">
    <div class="default-icon">${DEFAULT_ICON_SVG}</div>
    ${hostname ? `<span class="favicon-domain">${escHtml(hostname)}</span>` : ''}
  </div>`;
}


// 自定义图/favicon URL 加载失败时降级为默认占位图标
window.handleFaviconError = window.handleCustomThumbError = function(img) {
  const container = img.closest('.card-thumb');
  if (container) {
    const badge = container.querySelector('.card-group-badge');
    container.innerHTML = generatedThumbHtml(img.dataset.gradient, img.dataset.hostname);
    if (badge) container.appendChild(badge);
  }
};

// 气泡模式 favicon 加载失败，替换为默认地球图标
window.handleBubbleFaviconError = function(img) {
  const size = img.width || 40;
  const placeholder = document.createElement('div');
  placeholder.className = 'bubble-default-icon';
  placeholder.style.cssText = `width:${size}px;height:${size}px`;
  placeholder.innerHTML = DEFAULT_ICON_SVG;
  img.replaceWith(placeholder);
};

// ─── 渲染 ─────────────────────────────────────────────────────
function renderTabs() {
  const tabsEl = document.getElementById('tabs');
  tabsEl.innerHTML = appData.tabs.map(tab => `
    <div class="tab ${tab.id === activeTabId ? 'active' : ''}" data-id="${tab.id}" data-protected="${tab.protected || ''}"
         draggable="${tab.protected ? 'false' : 'true'}"
         title="${tab.protected ? '' : '拖拽排序 · 双击编辑'}">
      <span>${tab.icon || ''} ${tab.name}</span>
    </div>
  `).join('');

  let dragSrcId = null;

  tabsEl.querySelectorAll('.tab').forEach(el => {
    // 单击：切换分类
    el.addEventListener('click', () => {
      activeTabId = el.dataset.id;
      renderTabs();
      renderBookmarks();
    });
    // 双击：编辑（受保护的分类除外）
    if (!el.dataset.protected) {
      el.addEventListener('dblclick', e => {
        e.preventDefault();
        openTabModal(el.dataset.id);
      });
    }

    // 拖拽排序（受保护的分类不可拖）
    if (el.getAttribute('draggable') === 'true') {
      el.addEventListener('dragstart', e => {
        dragSrcId = el.dataset.id;
        el.classList.add('tab-dragging');
        e.dataTransfer.effectAllowed = 'move';
      });
      el.addEventListener('dragend', () => {
        tabsEl.querySelectorAll('.tab-dragging, .tab-drop-before, .tab-drop-after')
          .forEach(t => t.classList.remove('tab-dragging', 'tab-drop-before', 'tab-drop-after'));
      });
    }

    el.addEventListener('dragover', e => {
      if (!dragSrcId || el.dataset.id === dragSrcId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      tabsEl.querySelectorAll('.tab-drop-before, .tab-drop-after')
        .forEach(t => t.classList.remove('tab-drop-before', 'tab-drop-after'));
      const { left, width } = el.getBoundingClientRect();
      el.classList.add(e.clientX < left + width / 2 ? 'tab-drop-before' : 'tab-drop-after');
    });

    el.addEventListener('dragleave', () => {
      el.classList.remove('tab-drop-before', 'tab-drop-after');
    });

    el.addEventListener('drop', e => {
      e.preventDefault();
      if (!dragSrcId || el.dataset.id === dragSrcId) return;
      el.classList.remove('tab-drop-before', 'tab-drop-after');

      const { left, width } = el.getBoundingClientRect();
      const insertBefore = e.clientX < left + width / 2;

      const ids = appData.tabs.map(t => t.id);
      const fromIdx = ids.indexOf(dragSrcId);
      let toIdx = ids.indexOf(el.dataset.id);
      if (fromIdx === -1 || toIdx === -1) return;

      ids.splice(fromIdx, 1);
      toIdx = ids.indexOf(el.dataset.id);
      ids.splice(insertBefore ? toIdx : toIdx + 1, 0, dragSrcId);

      const tabMap = Object.fromEntries(appData.tabs.map(t => [t.id, t]));
      appData.tabs = ids.map(id => tabMap[id]);
      markDirty();
      renderTabs();
      api.reorderTabs(ids);
    });
  });
}

function renderBookmarks() {
  if (viewMode === 'bubble') { renderBubbles(); return; }

  const grid = document.getElementById('bookmarksGrid');
  const empty = document.getElementById('emptyState');

  // 重置 bubble 模式可能残留的 inline style
  grid.style.position = '';
  grid.style.height = '';
  grid.classList.remove('bubble-mode');

  const { columnCount } = appData.settings;

  if (columnCount === 'auto') {
    grid.removeAttribute('data-cols');
    grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(180px, 1fr))';
  } else {
    grid.setAttribute('data-cols', columnCount);
    grid.style.gridTemplateColumns = '';
  }

  let list = appData.bookmarks;
  if (activeTabId !== 'all') list = list.filter(b => b.category === activeTabId);
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    list = list.filter(b =>
      b.title.toLowerCase().includes(q) ||
      b.url.toLowerCase().includes(q) ||
      (b.desc || '').toLowerCase().includes(q)
    );
  }

  if (list.length === 0) {
    grid.innerHTML = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';

  grid.innerHTML = list.map(bm => {
    const { thumbMode } = appData.settings;
    const gradient = getThumbGradient(bm.url);
    const hostname = getHostname(bm.url);

    let thumbHtml = '';
    if (bm.thumb) {
      // 自定义图片/favicon URL：统一用渐变背景容器 + 居中图标，与 favicon 模式视觉一致
      thumbHtml = `
        <div class="card-thumb-favicon" style="background:${gradient}">
          <img
            src="${escHtml(bm.thumb)}"
            alt=""
            class="favicon-img"
            data-gradient="${escHtml(gradient)}"
            data-hostname="${escHtml(hostname)}"
            onerror="handleCustomThumbError(this)"
          />
          <span class="favicon-domain">${escHtml(hostname)}</span>
        </div>`;
    } else {
      thumbHtml = generatedThumbHtml(gradient, hostname);
    }

    // 仅在"全部"分组时显示所属分组角标
    const groupBadge = (() => {
      if (activeTabId !== 'all') return '';
      const tab = appData.tabs.find(t => t.id === bm.category);
      if (!tab) return '';
      return `<div class="card-group-badge" title="分组：${escHtml(tab.name)}">${escHtml(tab.icon || '')} ${escHtml(tab.name)}</div>`;
    })();

    return `
      <div class="bookmark-card" data-id="${bm.id}" draggable="true" title="${bm.url}">
        <div class="drag-handle" title="拖拽排序">⠿</div>
        <div class="card-thumb">${thumbHtml}${groupBadge}</div>
        <div class="card-body">
          <div class="card-title">${escHtml(bm.title)}</div>
          ${bm.desc ? `<div class="card-desc">${escHtml(bm.desc)}</div>` : ''}
          <div class="card-url">${escHtml(bm.url)}</div>
        </div>
        <div class="card-actions">
          <button class="card-action-btn copy-url-btn" data-url="${escHtml(bm.url)}" title="复制网址">🔗</button>
          <button class="card-action-btn edit-btn" data-id="${bm.id}" title="编辑">✏️</button>
          <button class="card-action-btn delete card-del-btn" data-id="${bm.id}" title="删除">🗑️</button>
        </div>
      </div>`;
  }).join('');

  // 绑定卡片事件
  let dragDidMove = false; // 区分拖拽和点击
  grid.querySelectorAll('.bookmark-card').forEach(card => {
    card.addEventListener('click', e => {
      if (dragDidMove) return; // 拖拽结束后跳过点击
      if (e.target.closest('.card-actions')) return;
      const bm = appData.bookmarks.find(b => b.id === card.dataset.id);
      if (bm) {
        bm.clicks = (bm.clicks || 0) + 1;
        localSave();
        api.updateBookmark(bm.id, { clicks: bm.clicks });
        window.open(bm.url, '_blank', 'noopener');
      }
    });
  });
  grid.querySelectorAll('.copy-url-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const url = btn.dataset.url;

      function doCopy() {
        // 用 textarea 兼容性最好，在 body 末尾创建再聚焦选中
        const ta = document.createElement('textarea');
        ta.value = url;
        ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
      }

      function feedback(success) {
        if (success) {
          const orig = btn.textContent;
          btn.textContent = '✅';
          btn.style.opacity = '1';
          showToast('网址已复制');
          setTimeout(() => { btn.textContent = orig; btn.style.opacity = ''; }, 1500);
        } else {
          showToast('复制失败，请手动复制');
        }
      }

      if (navigator.clipboard && location.protocol === 'https:') {
        navigator.clipboard.writeText(url).then(() => feedback(true)).catch(() => feedback(doCopy()));
      } else {
        feedback(doCopy());
      }
    });
  });
  grid.querySelectorAll('.edit-btn').forEach(btn => {
    btn.addEventListener('click', e => { e.stopPropagation(); openBookmarkModal(btn.dataset.id); });
  });
  grid.querySelectorAll('.card-del-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      if (confirm('确认删除这个书签？')) {
        const delId = btn.dataset.id;
        appData.bookmarks = appData.bookmarks.filter(b => b.id !== delId);
        markDirty();
        renderBookmarks();
        showToast('书签已删除');
        api.deleteBookmark(delId);
      }
    });
  });

  // ─── 拖拽排序 ───────────────────────────────────────────────
  let dragSrcId = null;

  grid.addEventListener('dragstart', e => {
    const card = e.target.closest('.bookmark-card');
    if (!card) return;
    dragSrcId = card.dataset.id;
    dragDidMove = false;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragSrcId);
    requestAnimationFrame(() => card.classList.add('dragging'));
  });

  grid.addEventListener('dragover', e => {
    e.preventDefault();
    dragDidMove = true;
    e.dataTransfer.dropEffect = 'move';
    const card = e.target.closest('.bookmark-card');
    if (!card || card.dataset.id === dragSrcId) return;
    // 清除旧指示
    grid.querySelectorAll('.drop-before, .drop-after').forEach(el =>
      el.classList.remove('drop-before', 'drop-after'));
    const { top, height } = card.getBoundingClientRect();
    card.classList.add(e.clientY < top + height / 2 ? 'drop-before' : 'drop-after');
  });

  grid.addEventListener('dragleave', e => {
    const card = e.target.closest('.bookmark-card');
    if (card) card.classList.remove('drop-before', 'drop-after');
  });

  grid.addEventListener('drop', e => {
    e.preventDefault();
    const targetCard = e.target.closest('.bookmark-card');
    if (!targetCard || targetCard.dataset.id === dragSrcId) return;

    const { top, height } = targetCard.getBoundingClientRect();
    const insertBefore = e.clientY < top + height / 2;

    const bms = [...appData.bookmarks];
    const srcIdx = bms.findIndex(b => b.id === dragSrcId);
    const [moved] = bms.splice(srcIdx, 1);
    const tgtIdx = bms.findIndex(b => b.id === targetCard.dataset.id);
    bms.splice(insertBefore ? tgtIdx : tgtIdx + 1, 0, moved);

    appData.bookmarks = bms;
    markDirty();
    renderBookmarks();
    api.reorderBookmarks(appData.bookmarks.map(b => b.id));
  });

  grid.addEventListener('dragend', () => {
    grid.querySelectorAll('.dragging, .drop-before, .drop-after').forEach(el =>
      el.classList.remove('dragging', 'drop-before', 'drop-after'));
    dragSrcId = null;
    // 短暂延迟再允许点击，防止 dragend 后的 click 误触
    setTimeout(() => { dragDidMove = false; }, 100);
  });
}

function renderBubbles() {
  const grid = document.getElementById('bookmarksGrid');
  const empty = document.getElementById('emptyState');

  grid.style.gridTemplateColumns = '';
  grid.removeAttribute('data-cols');
  grid.classList.add('bubble-mode');

  let list = appData.bookmarks;
  if (activeTabId !== 'all') list = list.filter(b => b.category === activeTabId);
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    list = list.filter(b =>
      b.title.toLowerCase().includes(q) ||
      b.url.toLowerCase().includes(q) ||
      (b.desc || '').toLowerCase().includes(q)
    );
  }

  if (list.length === 0) {
    grid.innerHTML = '';
    grid.style.height = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';

  const containerW = grid.offsetWidth || (window.innerWidth - 48);
  const containerH = Math.max(360, Math.round(containerW * 0.56));
  grid.style.height = containerH + 'px';

  const maxClicks = Math.max(1, ...list.map(b => b.clicks || 0));
  // 权重：平方根映射，最小 0.25 保证 0 次点击的格子仍可见
  const items = [...list]
    .sort((a, b) => (b.clicks || 0) - (a.clicks || 0))
    .map(bm => ({
      bm,
      weight: 0.25 + Math.sqrt((bm.clicks || 0) / maxClicks) * 0.75
    }));

  const placed = treemapSquarify(items, containerW, containerH);
  const GAP = 3;

  grid.innerHTML = placed.map(({ bm, x, y, w, h }) => {
    const pw = Math.max(0, w - GAP);
    const ph = Math.max(0, h - GAP);
    const px = x + GAP / 2;
    const py = y + GAP / 2;
    const gradient = getThumbGradient(bm.url);
    const origin = getOrigin(bm.url);
    const clicks = bm.clicks || 0;
    const minSide = Math.min(pw, ph);
    const showIcon = minSide > 44;
    const showTitle = pw > 36 && ph > 22;
    const iconSize = Math.max(16, Math.min(36, Math.round(minSide * 0.28)));
    const fontSize = Math.max(10, Math.min(14, Math.round(minSide * 0.12)));

    let iconHtml = '';
    if (showIcon) {
      if (bm.thumb) {
        iconHtml = `<img class="bubble-favicon" width="${iconSize}" height="${iconSize}"
          src="${escHtml(bm.thumb)}" data-origin="${escHtml(origin)}"
          onerror="handleBubbleFaviconError(this)" alt="" />`;
      } else {
        iconHtml = `<div class="bubble-default-icon" style="width:${iconSize}px;height:${iconSize}px">${DEFAULT_ICON_SVG}</div>`;
      }
    }

    return `<div class="bubble-item" data-id="${escHtml(bm.id)}"
        style="left:${px}px;top:${py}px;width:${pw}px;height:${ph}px;background:${gradient}"
        title="${escHtml(bm.title)}（点击${clicks}次）">
      <div class="bubble-inner">
        ${iconHtml}
        ${showTitle ? `<span class="bubble-title" style="font-size:${fontSize}px">${escHtml(bm.title)}</span>` : ''}
      </div>
    </div>`;
  }).join('');

  grid.querySelectorAll('.bubble-item').forEach(el => {
    const bmId = el.dataset.id;
    const bm = appData.bookmarks.find(b => b.id === bmId);
    if (!bm) return;
    el.addEventListener('click', () => {
      bm.clicks = (bm.clicks || 0) + 1;
      localSave();
      api.updateBookmark(bmId, { clicks: bm.clicks });
      window.open(bm.url, '_blank');
    });
  });
}

// Squarified Treemap 布局算法
function treemapSquarify(items, W, H) {
  const totalWeight = items.reduce((s, i) => s + i.weight, 0);
  const totalArea = W * H;
  const areaItems = items.map(i => ({ ...i, area: totalArea * i.weight / totalWeight }));
  const result = [];

  function worstAspect(row, rowSum, shortSide) {
    const rowLong = rowSum / shortSide;
    let worst = 0;
    for (const item of row) {
      const s = item.area / rowLong;
      worst = Math.max(worst, Math.max(rowLong / s, s / rowLong));
    }
    return worst;
  }

  function squarify(arr, x, y, w, h) {
    if (arr.length === 0) return;
    if (arr.length === 1) { result.push({ ...arr[0], x, y, w, h }); return; }

    const isWide = w >= h;
    const shortSide = isWide ? h : w;

    let row = [arr[0]], rowSum = arr[0].area;
    for (let i = 1; i < arr.length; i++) {
      const newSum = rowSum + arr[i].area;
      if (worstAspect([...row, arr[i]], newSum, shortSide) >= worstAspect(row, rowSum, shortSide)) break;
      row.push(arr[i]);
      rowSum = newSum;
    }

    const rowLong = rowSum / shortSide;
    let offset = 0;
    if (isWide) {
      for (const item of row) {
        const itemH = item.area / rowLong;
        result.push({ ...item, x, y: y + offset, w: rowLong, h: itemH });
        offset += itemH;
      }
      squarify(arr.slice(row.length), x + rowLong, y, w - rowLong, h);
    } else {
      for (const item of row) {
        const itemW = item.area / rowLong;
        result.push({ ...item, x: x + offset, y, w: itemW, h: rowLong });
        offset += itemW;
      }
      squarify(arr.slice(row.length), x, y + rowLong, w, h - rowLong);
    }
  }

  squarify(areaItems, 0, 0, W, H);
  return result;
}

function renderAll() {
  renderTabs();
  renderBookmarks();
}

// ─── 书签 Modal ──────────────────────────────────────────────
function openBookmarkModal(id = null) {
  editingBookmarkId = id;
  const modal = document.getElementById('bookmarkModal');
  const bm = id ? appData.bookmarks.find(b => b.id === id) : null;

  document.getElementById('modalTitle').textContent = id ? '编辑书签' : '添加书签';
  document.getElementById('inputUrl').value = bm ? bm.url : '';
  document.getElementById('inputTitle').value = bm ? bm.title : '';
  document.getElementById('inputDesc').value = bm ? (bm.desc || '') : '';
  document.getElementById('inputThumb').value = bm ? (bm.thumb || '') : '';
  document.getElementById('deleteBookmarkBtn').style.display = id ? '' : 'none';

  // 填充分类下拉，新建时默认选当前分组
  const catSel = document.getElementById('inputCategory');
  const defaultCat = bm ? bm.category : (activeTabId !== 'all' ? activeTabId : null);
  catSel.innerHTML = appData.tabs
    .filter(t => !t.protected)
    .map(t => `<option value="${t.id}" ${t.id === defaultCat ? 'selected' : ''}>${t.icon} ${t.name}</option>`)
    .join('');
  if (!catSel.innerHTML) catSel.innerHTML = '<option value="">（先添加分类）</option>';

  updateThumbPreview();
  modal.classList.add('open');
  setTimeout(() => document.getElementById('inputUrl').focus(), 100);
}

function closeBookmarkModal() {
  document.getElementById('bookmarkModal').classList.remove('open');
  editingBookmarkId = null;
}

function updateThumbPreview() {
  const customThumb = document.getElementById('inputThumb').value.trim();
  const url = document.getElementById('inputUrl').value.trim();
  const preview = document.getElementById('thumbnailPreview');
  const img = document.getElementById('previewImg');

  if (customThumb) {
    img.src = customThumb;
    preview.style.display = '';
  } else if (url && appData.settings.thumbMode === 'favicon') {
    const origin = getOrigin(url);
    if (origin) {
      const thumbInput = document.getElementById('inputThumb');
      img.dataset.step = '1';
      img.dataset.origin = origin;
      img.onload = () => {
        // 成功加载后，将实际 URL 写入 inputThumb，保存时才能真正存起来
        if (!thumbInput.value) thumbInput.value = img.src;
        preview.style.display = '';
      };
      img.onerror = () => {
        preview.style.display = 'none';
      };
      img.src = origin + '/apple-touch-icon.png';
      preview.style.display = '';
    } else {
      preview.style.display = 'none';
    }
  } else {
    preview.style.display = 'none';
  }
}

// 通过服务端抓取网页信息（服务端执行，无跨域限制）
// 若服务端访问不到（内网权限），自动降级到浏览器侧直接探测图标
document.getElementById('fetchInfoBtn').addEventListener('click', async () => {
  const url = document.getElementById('inputUrl').value.trim();
  if (!url) return showToast('请先输入网址');
  const btn = document.getElementById('fetchInfoBtn');
  btn.textContent = '获取中...';
  btn.disabled = true;
  try {
    const resp = await fetch('/api/fetch-info?url=' + encodeURIComponent(url));
    const text = await resp.text();
    let info;
    try { info = JSON.parse(text); }
    catch { throw new Error('服务器返回了非 JSON 响应，请检查后端服务是否正常'); }
    if (!resp.ok) throw new Error(info.error || '服务器错误');

    if (info.title) document.getElementById('inputTitle').value = info.title;
    if (info.desc) document.getElementById('inputDesc').value = info.desc;
    if (info.favicon) document.getElementById('inputThumb').value = info.favicon;

    updateThumbPreview();
    showToast(info.favicon ? '信息获取成功' : '信息获取成功（未找到图标，可手动上传）');
  } catch (e) {
    // 服务端失败（超时/无权限）→ 降级：浏览器直接探测图标
    showToast('服务端访问受限，尝试浏览器直接获取图标…');
    await browserFetchFavicon(url);
  } finally {
    btn.textContent = '获取信息';
    btn.disabled = false;
  }
});

// 浏览器侧直接尝试加载图标（仅 img 请求，无跨域问题）
async function browserFetchFavicon(url) {
  const origin = getOrigin(url);
  if (!origin) { showToast('无法解析网址'); return; }

  const thumbInput = document.getElementById('inputThumb');
  const candidates = [
    origin + '/apple-touch-icon.png',
    origin + '/favicon.png',
    origin + '/favicon.ico',
  ];

  for (const src of candidates) {
    const ok = await new Promise(resolve => {
      const img = new Image();
      const t = setTimeout(() => { img.src = ''; resolve(false); }, 4000);
      img.onload = () => { clearTimeout(t); resolve(img.naturalWidth > 0); };
      img.onerror = () => { clearTimeout(t); resolve(false); };
      img.src = src;
    });
    if (ok) {
      thumbInput.value = src;
      updateThumbPreview();
      showToast('图标获取成功（浏览器直连）');
      return;
    }
  }
  showToast('未找到图标，可手动上传');
}

document.getElementById('inputUrl').addEventListener('blur', () => {
  updateThumbPreview();
});

document.getElementById('inputThumb').addEventListener('input', updateThumbPreview);

// 本地图片上传 → base64 存入 thumb 字段
document.getElementById('thumbUploadBtn').addEventListener('click', () => {
  document.getElementById('thumbUpload').click();
});
document.getElementById('thumbUpload').addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) {
    showToast('图片过大，请选择 2MB 以内的文件');
    e.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = evt => {
    document.getElementById('inputThumb').value = evt.target.result;
    updateThumbPreview();
    showToast('图片已上传');
  };
  reader.readAsDataURL(file);
  e.target.value = ''; // 允许重复选同一文件
});

document.getElementById('saveBookmarkBtn').addEventListener('click', () => {
  const url = document.getElementById('inputUrl').value.trim();
  const title = document.getElementById('inputTitle').value.trim();
  const desc = document.getElementById('inputDesc').value.trim();
  const category = document.getElementById('inputCategory').value;
  let thumb = document.getElementById('inputThumb').value.trim();

  // 兜底：如果 inputThumb 为空但预览图已成功加载，直接用预览图 src
  if (!thumb) {
    const previewImg = document.getElementById('previewImg');
    if (previewImg && previewImg.naturalWidth > 0) thumb = previewImg.src;
  }

  if (!url) return showToast('请输入网址');
  if (!title) return showToast('请输入标题');
  try { new URL(url); } catch { return showToast('网址格式不正确'); }

  if (editingBookmarkId) {
    const bmId = editingBookmarkId;           // 先存下来，close 会把它置 null
    const idx = appData.bookmarks.findIndex(b => b.id === bmId);
    const updates = { url, title, desc, category, thumb };
    if (idx !== -1) Object.assign(appData.bookmarks[idx], updates);
    markDirty();
    closeBookmarkModal();
    renderBookmarks();
    showToast('书签已更新');
    api.updateBookmark(bmId, updates);
  } else {
    const newBm = { id: 'bm_' + Date.now(), url, title, desc, category, thumb };
    appData.bookmarks.push(newBm);
    markDirty();
    closeBookmarkModal();
    renderBookmarks();
    showToast('书签已添加');
    api.addBookmark(newBm);
  }
});

document.getElementById('deleteBookmarkBtn').addEventListener('click', () => {
  if (editingBookmarkId && confirm('确认删除？')) {
    const delId = editingBookmarkId;
    appData.bookmarks = appData.bookmarks.filter(b => b.id !== delId);
    markDirty();
    closeBookmarkModal();
    renderBookmarks();
    showToast('书签已删除');
    api.deleteBookmark(delId);
  }
});

document.getElementById('addBookmarkBtn').addEventListener('click', () => openBookmarkModal());
document.getElementById('addFirstBookmark').addEventListener('click', () => openBookmarkModal());
document.getElementById('closeBookmarkModal').addEventListener('click', closeBookmarkModal);
document.getElementById('cancelBookmarkModal').addEventListener('click', closeBookmarkModal);

// ─── 分类 Modal ──────────────────────────────────────────────
function openTabModal(id = null) {
  editingTabId = id;
  const tab = id ? appData.tabs.find(t => t.id === id) : null;
  document.getElementById('tabModalTitle').textContent = id ? '编辑分类' : '新建分类';
  document.getElementById('inputTabName').value = tab ? tab.name : '';
  document.getElementById('inputTabIcon').value = tab ? (tab.icon || '') : '';
  document.getElementById('deleteTabBtn').style.display = id ? '' : 'none';
  document.getElementById('tabModal').classList.add('open');
  setTimeout(() => document.getElementById('inputTabName').focus(), 100);
}

function closeTabModal() {
  document.getElementById('tabModal').classList.remove('open');
  editingTabId = null;
}

document.getElementById('addTabBtn').addEventListener('click', () => openTabModal());
document.getElementById('viewModeBtn').addEventListener('click', () => {
  viewMode = viewMode === 'grid' ? 'bubble' : 'grid';
  const btn = document.getElementById('viewModeBtn');
  btn.title  = viewMode === 'bubble' ? '切换到卡片模式' : '切换到星云模式';
  btn.classList.toggle('active', viewMode === 'bubble');
  renderBookmarks();
});
document.getElementById('closeTabModal').addEventListener('click', closeTabModal);
document.getElementById('cancelTabModal').addEventListener('click', closeTabModal);

document.getElementById('saveTabBtn').addEventListener('click', () => {
  const name = document.getElementById('inputTabName').value.trim();
  const icon = document.getElementById('inputTabIcon').value.trim() || '📁';
  if (!name) return showToast('请输入分类名称');

  if (editingTabId) {
    const tabId = editingTabId;               // 先存下来，close 会把它置 null
    const idx = appData.tabs.findIndex(t => t.id === tabId);
    const updates = { name, icon };
    if (idx !== -1) Object.assign(appData.tabs[idx], updates);
    markDirty();
    closeTabModal();
    renderTabs();
    showToast('分类已更新');
    api.updateTab(tabId, updates);
  } else {
    const newTab = { id: 'tab_' + Date.now(), name, icon };
    appData.tabs.push(newTab);
    markDirty();
    closeTabModal();
    renderTabs();
    showToast('分类已创建');
    api.addTab(newTab);
  }
});

document.getElementById('deleteTabBtn').addEventListener('click', () => {
  if (!editingTabId) return;
  const count = appData.bookmarks.filter(b => b.category === editingTabId).length;
  const msg = count > 0
    ? `该分类下有 ${count} 个书签，删除分类后它们将失去分类标记，确认删除？`
    : '确认删除该分类？';
  if (confirm(msg)) {
    const delId = editingTabId;
    appData.tabs = appData.tabs.filter(t => t.id !== delId);
    if (activeTabId === delId) activeTabId = 'all';
    markDirty();
    closeTabModal();
    renderAll();
    showToast('分类已删除');
    api.deleteTab(delId);
  }
});

// ─── 设置 Modal ──────────────────────────────────────────────
document.getElementById('settingsBtn').addEventListener('click', () => {
  document.getElementById('thumbMode').value = appData.settings.thumbMode;
  document.getElementById('columnCount').value = appData.settings.columnCount;
  document.getElementById('settingsModal').classList.add('open');
});
document.getElementById('closeSettingsModal').addEventListener('click', () => {
  document.getElementById('settingsModal').classList.remove('open');
});

document.getElementById('thumbMode').addEventListener('change', e => {
  const val = e.target.value;
  appData.settings.thumbMode = val;
  markDirty();
  renderBookmarks();
  api.updateSettings({ thumbMode: val });
});
document.getElementById('columnCount').addEventListener('change', e => {
  const val = e.target.value;
  appData.settings.columnCount = val;
  markDirty();
  renderBookmarks();
  api.updateSettings({ columnCount: val });
});

// 导出
document.getElementById('exportBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(appData, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nav_backup_${new Date().toISOString().slice(0,10)}.json`;
  a.click();
  showToast('数据已导出');
});

// 导入
document.getElementById('importBtn').addEventListener('click', () => {
  document.getElementById('importFile').click();
});
document.getElementById('importFile').addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    try {
      const imported = JSON.parse(ev.target.result);
      if (!imported.tabs || !imported.bookmarks) throw new Error('格式错误');
      if (confirm(`确认导入？将覆盖当前所有数据（共 ${imported.bookmarks.length} 个书签）`)) {
        appData = imported;
        markDirty();
        renderAll();
        document.getElementById('settingsModal').classList.remove('open');
        showToast('数据导入成功');
        api.replaceAll(appData);
      }
    } catch {
      showToast('导入失败：文件格式不正确');
    }
  };
  reader.readAsText(file);
  e.target.value = '';
});

// 清空数据
document.getElementById('clearDataBtn').addEventListener('click', () => {
  if (confirm('确认清空所有书签和分类？此操作不可恢复！')) {
    appData = JSON.parse(JSON.stringify(DEFAULT_DATA));
    markDirty();
    renderAll();
    document.getElementById('settingsModal').classList.remove('open');
    showToast('数据已清空');
    api.replaceAll(appData);
  }
});

document.getElementById('logoutBtn').addEventListener('click', async () => {
  if (!confirm('确认退出登录？')) return;
  await api._call('/api/auth/logout', 'POST');
  AUTH.ready = false;
  AUTH.csrfToken = '';
  appStarted = false;
  // 退出后清除浏览器缓存，避免同一设备上的下一次登录短暂看到上一会话数据。
  localStorage.removeItem(LS_KEY);
  appData = JSON.parse(JSON.stringify(DEFAULT_DATA));
  document.getElementById('settingsModal').classList.remove('open');
  showLoginScreen('已退出登录');
});

// ─── 主题切换 ─────────────────────────────────────────────────
document.getElementById('toggleThemeBtn').addEventListener('click', () => {
  const newTheme = appData.settings.theme === 'dark' ? 'light' : 'dark';
  appData.settings.theme = newTheme;
  markDirty();
  applyTheme(newTheme);
  api.updateSettings({ theme: newTheme });
});

// ─── 搜索 ─────────────────────────────────────────────────────
const searchInput = document.getElementById('searchInput');
const clearSearchBtn = document.getElementById('clearSearch');
searchInput.addEventListener('input', e => {
  searchQuery = e.target.value.trim();
  clearSearchBtn.style.display = searchQuery ? '' : 'none';
  renderBookmarks();
});
clearSearchBtn.addEventListener('click', () => {
  searchInput.value = '';
  searchQuery = '';
  clearSearchBtn.style.display = 'none';
  renderBookmarks();
  searchInput.focus();
});

// ─── 关闭 Modal（点击遮罩层） ──────────────────────────────
document.querySelectorAll('.modal-overlay').forEach(overlay => {
  overlay.addEventListener('click', e => {
    if (e.target === overlay) overlay.classList.remove('open');
  });
});

// ESC 关闭
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal-overlay.open').forEach(m => m.classList.remove('open'));
  }
});

// ─── Toast ───────────────────────────────────────────────────
let toastTimer;
function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2500);
}

// ─── 工具函数 ─────────────────────────────────────────────────
function escHtml(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ─── 初始化 ──────────────────────────────────────────────────
async function initAppData() {
  if (appStarted) return;
  appStarted = true;
  // 1. 立即用本地缓存渲染，保证页面秒开
  applyTheme(appData.settings.theme);
  renderAll();

  // 2. 从服务器加载最新数据（可能有其他用户的修改）
  setSyncStatus('syncing');
  const serverData = await loadFromServer();
  if (serverData) {
    // 以 lastModified 时间戳仲裁：服务器数据更新则采用，否则保留本地（本地有未同步完的修改）
    const serverTs = serverData.lastModified || 0;
    const localTs  = appData.lastModified  || 0;
    if (serverTs >= localTs) {
      appData = serverData;
      localStorage.setItem(LS_KEY, JSON.stringify(appData));
      applyTheme(appData.settings.theme);
      renderAll();
    }
    setSyncStatus('synced');
  } else {
    // 服务器不可达，使用本地缓存（离线可用）
    setSyncStatus('error');
  }

  // 3. 启动后台定期同步
  startAutoRefresh();
}

async function init() {
  if (await checkAuth()) await initAppData();
}

init();


let _resizeTimer;
window.addEventListener('resize', () => {
  if (viewMode !== 'bubble') return;
  clearTimeout(_resizeTimer);
  _resizeTimer = setTimeout(renderBubbles, 150);
});


// ─── 右键菜单 ─────────────────────────────────────────────────
const ctxMenu = document.getElementById('ctxMenu');

function showCtxMenu(x, y, items) {
  ctxMenu.innerHTML = items.map(item => {
    if (item === 'sep') return '<div class="ctx-sep"></div>';
    return `<div class="ctx-item${item.danger ? ' danger' : ''}" data-action="${item.action}">
      <span class="ctx-icon">${item.icon}</span>${item.label}
    </div>`;
  }).join('');

  ctxMenu.classList.add('open');

  // 防止超出屏幕边缘
  const mw = ctxMenu.offsetWidth || 180;
  const mh = ctxMenu.offsetHeight || items.length * 38;
  const ox = x + mw > window.innerWidth  ? x - mw : x;
  const oy = y + mh > window.innerHeight ? y - mh : y;
  ctxMenu.style.left = ox + 'px';
  ctxMenu.style.top  = oy + 'px';
}

function hideCtxMenu() {
  ctxMenu.classList.remove('open');
  ctxMenu.innerHTML = '';
}

// 点击菜单外部 / 滚动 时关闭
document.addEventListener('click', hideCtxMenu);
document.addEventListener('scroll', hideCtxMenu, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideCtxMenu(); });

// 书签卡片右键
document.getElementById('bookmarksGrid').addEventListener('contextmenu', e => {
  const card = e.target.closest('.bookmark-card');
  if (!card) return; // 空白区域不拦截
  e.preventDefault();
  const bm = appData.bookmarks.find(b => b.id === card.dataset.id);
  if (!bm) return;

  showCtxMenu(e.clientX, e.clientY, [
    { action: 'open',   icon: '🔗', label: '新标签打开' },
    { action: 'copy',   icon: '📋', label: '复制网址' },
    'sep',
    { action: 'edit',   icon: '✏️',  label: '编辑' },
    { action: 'delete', icon: '🗑️',  label: '删除', danger: true },
  ]);

  ctxMenu.querySelectorAll('.ctx-item').forEach(item => {
    item.addEventListener('click', () => {
      hideCtxMenu();
      switch (item.dataset.action) {
        case 'open':
          bm.clicks = (bm.clicks || 0) + 1;
          localSave();
          api.updateBookmark(bm.id, { clicks: bm.clicks });
          window.open(bm.url, '_blank', 'noopener');
          break;
        case 'copy': {
          const ta = document.createElement('textarea');
          ta.value = bm.url;
          ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
          document.body.appendChild(ta);
          ta.focus(); ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          showToast('网址已复制');
          break;
        }
        case 'edit':
          openBookmarkModal(bm.id);
          break;
        case 'delete':
          if (confirm('确认删除这个书签？')) {
            appData.bookmarks = appData.bookmarks.filter(b => b.id !== bm.id);
            markDirty();
            renderBookmarks();
            showToast('书签已删除');
            api.deleteBookmark(bm.id);
          }
          break;
      }
    });
  });
});

// 分类标签右键
document.getElementById('tabs').addEventListener('contextmenu', e => {
  const tab = e.target.closest('.tab');
  if (!tab) return;
  e.preventDefault();
  const tabId = tab.dataset.id;
  const tabObj = appData.tabs.find(t => t.id === tabId);
  if (!tabObj) return;

  // 受保护分类只允许"全部"等内置分类，不提供编辑删除
  const isProtected = !!tabObj.protected;
  const items = isProtected
    ? [{ action: 'switch', icon: '👁️', label: '切换到此分类' }]
    : [
        { action: 'switch', icon: '👁️', label: '切换到此分类' },
        { action: 'add',    icon: '➕', label: '在此分类添加书签' },
        'sep',
        { action: 'edit',   icon: '✏️',  label: '编辑分类' },
        { action: 'delete', icon: '🗑️',  label: '删除分类', danger: true },
      ];

  showCtxMenu(e.clientX, e.clientY, items);

  ctxMenu.querySelectorAll('.ctx-item').forEach(item => {
    item.addEventListener('click', () => {
      hideCtxMenu();
      switch (item.dataset.action) {
        case 'switch':
          activeTabId = tabId;
          renderTabs();
          renderBookmarks();
          break;
        case 'add':
          activeTabId = tabId;
          renderTabs();
          renderBookmarks();
          openBookmarkModal(); // openBookmarkModal 会用 activeTabId 作为默认分类
          break;
        case 'edit':
          openTabModal(tabId);
          break;
        case 'delete': {
          const count = appData.bookmarks.filter(b => b.category === tabId).length;
          const msg = count > 0
            ? `分类「${tabObj.name}」下有 ${count} 个书签，删除后这些书签将保留但不归属任何分类。确认删除？`
            : `确认删除分类「${tabObj.name}」？`;
          if (confirm(msg)) {
            appData.tabs = appData.tabs.filter(t => t.id !== tabId);
            if (activeTabId === tabId) activeTabId = 'all';
            markDirty();
            renderTabs();
            renderBookmarks();
            showToast('分类已删除');
            api.deleteTab(tabId);
          }
          break;
        }
      }
    });
  });
});
