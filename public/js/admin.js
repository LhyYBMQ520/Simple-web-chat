(function initAdminApp() {
  const PAGE_SIZE = 20;
  const state = {
    token: sessionStorage.getItem('adminToken') || '',
    view: 'accounts',
    accounts: { page: 1, q: '', status: 'all' },
    chats: { type: 'guest', page: 1 },
    msgs: null, // { uid1, uid2, page }
    logs: { page: 1 },
    monitorTimer: null
  };

  const $ = id => document.getElementById(id);

  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtTime(ms) {
    if (!ms) return '-';
    const d = new Date(Number(ms));
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function fmtBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
  }

  function fmtDuration(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return `${h}h${m}m`;
    if (m > 0) return `${m}m${s}s`;
    return `${s}s`;
  }

  function toast(message) {
    alert(message);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      method: options.method || 'GET',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(state.token ? { Authorization: `Bearer ${state.token}` } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (response.status === 401) {
      if (path !== '/api/admin/login') {
        sessionStorage.removeItem('adminToken');
        state.token = '';
        showLogin('登录已失效，请重新输入密钥');
        throw new Error('unauthorized');
      }
    }
    if (!response.ok) {
      throw new Error((data && data.error) || `请求失败 (${response.status})`);
    }
    return data;
  }

  function showLogin(errorText) {
    $('adminAppView').style.display = 'none';
    $('adminLoginView').style.display = 'flex';
    stopMonitorRefresh();
    stopUptimeTick();
    disconnectAdminWS();
    const err = $('adminLoginError');
    if (errorText) {
      err.textContent = errorText;
      err.style.display = 'block';
    } else {
      err.style.display = 'none';
    }
  }

  function showApp() {
    $('adminLoginView').style.display = 'none';
    $('adminAppView').style.display = 'flex';
    switchView(state.view);
    connectAdminWS();
  }

  // ===== 管理端 WS：接收服务端 adminRefresh 推送，实现实时刷新 =====

  let adminWS = null;
  let adminWSRetry = null;

  function connectAdminWS() {
    if (!state.token) return;
    if (adminWS && (adminWS.readyState === WebSocket.OPEN || adminWS.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}`);
    adminWS = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'adminBind', token: state.token }));
    };
    ws.onmessage = event => {
      let d;
      try { d = JSON.parse(event.data); } catch { return; }
      if (d.type === 'adminBindResult') {
        if (!d.success) {
          ws.close();
          showLogin('管理员会话已失效，请重新登录');
        }
        return;
      }
      if (d.type !== 'adminRefresh') return;
      if (state.view === 'monitor' || topicTargetsView(d.topic, state.view)) {
        refreshCurrentView(true);
      }
    };
    ws.onclose = () => {
      if (adminWS === ws) adminWS = null;
      if (state.token) {
        clearTimeout(adminWSRetry);
        adminWSRetry = setTimeout(connectAdminWS, 3000);
      }
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  function disconnectAdminWS() {
    clearTimeout(adminWSRetry);
    if (adminWS) {
      try { adminWS.close(); } catch { /* ignore */ }
      adminWS = null;
    }
  }

  function topicTargetsView(topic, view) {
    // topic 与页签同名（accounts/chats/uids/logs）；monitor 单独判断
    return topic === view;
  }

  function refreshCurrentView(silent) {
    if (state.view === 'accounts') loadAccounts(null, silent);
    else if (state.view === 'chats') {
      if (state.msgs) openMessages(state.msgs.uid1, state.msgs.uid2, state.msgs.page, silent);
      else loadChats(null, silent);
    }
    else if (state.view === 'uids') loadUIDs(silent);
    else if (state.view === 'monitor') loadMonitor();
    else if (state.view === 'logs') loadLogs(null, silent);
  }

  function stopMonitorRefresh() {
    if (state.monitorTimer) {
      clearInterval(state.monitorTimer);
      state.monitorTimer = null;
    }
  }

  // WS 推送为主，30 秒定时轮询仅作为断线期间的兜底
  function startViewRefresh() {
    stopMonitorRefresh();
    state.monitorTimer = setInterval(() => refreshCurrentView(true), 30 * 1000);
  }

  function switchView(view) {
    state.view = view;
    stopMonitorRefresh();
    document.querySelectorAll('.admin-nav-item').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === view);
    });
    document.querySelectorAll('.admin-view').forEach(section => {
      section.style.display = section.id === `adminView-${view}` ? 'block' : 'none';
    });
    if (view === 'monitor') startUptimeTick(); else stopUptimeTick();
    refreshCurrentView(false);
    startViewRefresh();
  }

  // ===== 表格与分页辅助 =====

  function renderTable(el, columns, rows, emptyText) {
    if (!rows.length) {
      el.innerHTML = `<thead><tr>${columns.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody></tbody>`;
      const wrap = el.closest('.admin-table-wrap');
      if (wrap) {
        let empty = wrap.querySelector('.admin-empty');
        if (!empty) {
          empty = document.createElement('div');
          empty.className = 'admin-empty';
          wrap.appendChild(empty);
        }
        empty.textContent = emptyText || '暂无数据';
        empty.style.display = 'block';
      }
      return;
    }
    const wrap = el.closest('.admin-table-wrap');
    if (wrap) {
      const empty = wrap.querySelector('.admin-empty');
      if (empty) empty.style.display = 'none';
    }
    el.innerHTML = `<thead><tr>${columns.map(c => `<th>${c}</th>`).join('')}</tr></thead>`
      + `<tbody>${rows.map(row => `<tr>${row}</tr>`).join('')}</tbody>`;
  }

  function renderPager(el, total, page, onPage) {
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    el.innerHTML =
      `<span>共 ${total} 条 · 第 ${page}/${pages} 页</span>`
      + `<button ${page <= 1 ? 'disabled' : ''} data-dir="-1"><i class="fa-solid fa-chevron-left"></i> 上一页</button>`
      + `<button ${page >= pages ? 'disabled' : ''} data-dir="1">下一页 <i class="fa-solid fa-chevron-right"></i></button>`;
    el.querySelectorAll('button[data-dir]').forEach(btn => {
      btn.onclick = () => onPage(page + Number(btn.dataset.dir));
    });
  }

  function tag(text, cls) {
    return `<span class="admin-tag ${cls}">${escapeHtml(text)}</span>`;
  }

  function closeDrawer() {
    const mask = document.querySelector('.admin-drawer-mask');
    const drawer = document.querySelector('.admin-drawer');
    if (mask) mask.remove();
    if (drawer) drawer.remove();
  }

  // ===== 账号管理 =====

  async function loadAccounts(page, silent) {
    if (page) state.accounts.page = page;
    state.accounts.q = $('accountSearchInput').value.trim();
    state.accounts.status = $('accountStatusFilter').value;
    try {
      const data = await api(`/api/admin/accounts?page=${state.accounts.page}&size=${PAGE_SIZE}&q=${encodeURIComponent(state.accounts.q)}&status=${state.accounts.status}`);
      const rows = data.accounts.map(a => {
        const statusTag = a.disabled ? tag('已禁用', 'admin-tag-bad') : tag('正常', 'admin-tag-ok');
        return `<td class="mono">${escapeHtml(a.id)}</td>`
          + `<td>${escapeHtml(a.displayName || '-')}</td>`
          + `<td>${statusTag}</td>`
          + `<td>${a.sessionCount}</td>`
          + `<td>${fmtTime(a.createdAt)}</td>`
          + `<td>${fmtTime(a.lastLoginAt)}</td>`
          + `<td><div class="admin-actions">`
          + `<button data-act="detail" data-id="${a.id}">详情</button>`
          + `<button data-act="alias" data-id="${a.id}">改昵称</button>`
          + (a.disabled
            ? `<button data-act="enable" data-id="${a.id}">启用</button>`
            : `<button data-act="disable" data-id="${a.id}" class="admin-action-danger">禁用</button>`)
          + `<button data-act="delete" data-id="${a.id}" class="admin-action-danger">删除</button>`
          + `</div></td>`;
      });
      renderTable($('accountTable'), ['ID', '昵称', '状态', '在线凭证数', '创建时间', '最后登录', '操作'], rows, '暂无账号');
      renderPager($('accountPager'), data.total, state.accounts.page, p => loadAccounts(p));
      $('accountTable').querySelectorAll('button[data-act]').forEach(btn => {
        btn.onclick = () => onAccountAction(btn.dataset.act, btn.dataset.id);
      });
    } catch (err) {
      if (err.message !== 'unauthorized' && !silent) toast(err.message);
    }
  }

  async function onAccountAction(act, id) {
    try {
      if (act === 'detail') return openAccountDetail(id);
      if (act === 'alias') {
        const detail = await api(`/api/admin/accounts/${encodeURIComponent(id)}`);
        const current = detail.account && detail.account.displayName ? detail.account.displayName : '';
        const value = prompt('设置昵称（留空清除）', current);
        if (value === null) return;
        if (confirm(`确定将账号 ${id} 的昵称设置为「${value || '（清除）'}」吗？`)) {
          await api(`/api/admin/accounts/${encodeURIComponent(id)}/display-name`, { method: 'POST', body: { displayName: value || null } });
          toast('昵称已更新');
          loadAccounts();
        }
        return;
      }
      if (act === 'disable') {
        if (confirm(`确定禁用账号 ${id} 吗？该账号将被立即踢下线且无法登录。`)) {
          await api(`/api/admin/accounts/${encodeURIComponent(id)}/disable`, { method: 'POST' });
          toast('已禁用');
          loadAccounts();
        }
        return;
      }
      if (act === 'enable') {
        if (confirm(`确定启用账号 ${id} 吗？`)) {
          await api(`/api/admin/accounts/${encodeURIComponent(id)}/enable`, { method: 'POST' });
          toast('已启用');
          loadAccounts();
        }
        return;
      }
      if (act === 'delete') {
        if (prompt(`该操作会永久删除账号 ${id} 及其全部聊天记录与关联文件，输入 DELETE 确认：` ) === 'DELETE') {
          const result = await api(`/api/admin/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
          toast(`已删除账号，清理会话库 ${result.deletedChats} 个、文件 ${result.deletedFiles} 个`);
          closeDrawer();
          loadAccounts();
        }
      }
    } catch (err) {
      if (err.message !== 'unauthorized') toast(err.message);
    }
  }

  async function openAccountDetail(id) {
    try {
      const detail = await api(`/api/admin/accounts/${encodeURIComponent(id)}`);
      if (!detail.account) return toast('账号不存在');
      closeDrawer();
      const a = detail.account;
      const mask = document.createElement('div');
      mask.className = 'admin-drawer-mask';
      mask.onclick = closeDrawer;
      const drawer = document.createElement('div');
      drawer.className = 'admin-drawer';
      drawer.innerHTML =
        `<div class="admin-drawer-header">`
        + `<h3 class="mono">${escapeHtml(a.id)}</h3>`
        + `<button id="drawerCloseBtn"><i class="fa-solid fa-xmark"></i> 关闭</button>`
        + `</div>`
        + `<div class="admin-drawer-body">`
        + `<h4>基本信息</h4>`
        + `<div class="admin-kv">`
        + `<span class="k">昵称</span><span class="v">${escapeHtml(a.displayName || '-')}</span>`
        + `<span class="k">状态</span><span class="v">${a.disabled ? tag('已禁用', 'admin-tag-bad') : tag('正常', 'admin-tag-ok')}</span>`
        + `<span class="k">创建时间</span><span class="v">${fmtTime(a.createdAt)}</span>`
        + `<span class="k">最后登录</span><span class="v">${fmtTime(a.lastLoginAt)}</span>`
        + `<span class="k">公钥</span><span class="v mono">${escapeHtml(a.publicKey.slice(0, 40))}…（${a.publicKey.length} 字符）</span>`
        + `</div>`
        + `<h4>登录凭证 (${detail.sessions.length})</h4>`
        + `<ul class="admin-sublist" id="drawerSessions"></ul>`
        + `<h4>会话列表 (${detail.conversations.length})</h4>`
        + `<ul class="admin-sublist" id="drawerConvs"></ul>`
        + `<h4>聊天数据库 (${detail.chatFiles.length})</h4>`
        + `<ul class="admin-sublist" id="drawerChatFiles"></ul>`
        + `<div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap;">`
        + `<button id="drawerRevokeAllBtn" class="admin-action-danger">踢下线全部凭证</button>`
        + `</div>`
        + `</div>`;
      document.body.appendChild(mask);
      document.body.appendChild(drawer);
      $('drawerCloseBtn').onclick = closeDrawer;

      const sessionList = $('drawerSessions');
      if (!detail.sessions.length) {
        sessionList.innerHTML = '<li><span class="admin-muted">无登录凭证</span></li>';
      } else {
        sessionList.innerHTML = detail.sessions.map(s =>
          `<li>`
          + `<span class="mono">${escapeHtml(s.tokenHash)}</span>`
          + `<span class="admin-muted">${fmtTime(s.createdAt)} → ${fmtTime(s.expiresAt)}${s.expiresAt <= Date.now() ? '（已过期）' : ''}</span>`
          + `<button class="admin-action-danger" data-hash="${escapeHtml(s.tokenHash)}">撤销</button>`
          + `</li>`
        ).join('');
        sessionList.querySelectorAll('button[data-hash]').forEach(btn => {
          btn.onclick = async () => {
            if (!confirm('撤销该凭证吗？')) return;
            try {
              await api(`/api/admin/accounts/${encodeURIComponent(id)}/revoke-sessions`, { method: 'POST', body: { tokenHash: btn.dataset.hash } });
              toast('已撤销');
              openAccountDetail(id);
            } catch (err) {
              if (err.message !== 'unauthorized') toast(err.message);
            }
          };
        });
      }

      $('drawerConvs').innerHTML = detail.conversations.length
        ? detail.conversations.map(c =>
          `<li><span class="mono">${escapeHtml(c.peerId)}</span><span class="admin-muted">${escapeHtml(c.remark || '')} ${c.lastMessageTime ? '· ' + fmtTime(c.lastMessageTime) : ''}</span></li>`
        ).join('')
        : '<li><span class="admin-muted">无会话</span></li>';

      $('drawerChatFiles').innerHTML = detail.chatFiles.length
        ? detail.chatFiles.map(f =>
          `<li><span class="mono">${escapeHtml(f.uid1)} ↔ ${escapeHtml(f.uid2)}</span><span class="admin-muted">${f.count === null ? '?' : f.count} 条 · ${fmtBytes(f.size)}</span></li>`
        ).join('')
        : '<li><span class="admin-muted">无聊天数据库</span></li>';

      $('drawerRevokeAllBtn').onclick = async () => {
        if (!confirm('撤销该账号全部登录凭证并踢下线吗？')) return;
        try {
          const result = await api(`/api/admin/accounts/${encodeURIComponent(id)}/revoke-sessions`, { method: 'POST', body: {} });
          toast(`已撤销 ${result.changes} 个凭证`);
          openAccountDetail(id);
        } catch (err) {
          if (err.message !== 'unauthorized') toast(err.message);
        }
      };
    } catch (err) {
      if (err.message !== 'unauthorized') toast(err.message);
    }
  }

  // ===== 聊天数据 =====

  async function loadChats(page, silent) {
    if (page) state.chats.page = page;
    try {
      const data = await api(`/api/admin/chats?type=${state.chats.type}&page=${state.chats.page}&size=${PAGE_SIZE}`);
      const rows = data.list.map(c =>
        `<td class="mono">${escapeHtml(c.uid1)}</td>`
        + `<td class="mono">${escapeHtml(c.uid2)}</td>`
        + `<td>${c.count === null ? '-' : c.count}</td>`
        + `<td>${fmtBytes(c.size)}</td>`
        + `<td>${fmtTime(c.mtime)}</td>`
        + `<td><div class="admin-actions">`
        + `<button data-act="view" data-u1="${escapeHtml(c.uid1)}" data-u2="${escapeHtml(c.uid2)}">查看消息</button>`
        + `<button data-act="del" data-u1="${escapeHtml(c.uid1)}" data-u2="${escapeHtml(c.uid2)}" class="admin-action-danger">删除整库</button>`
        + `</div></td>`
      );
      renderTable($('chatTable'), ['用户 1', '用户 2', '消息数', '大小', '最后修改', '操作'], rows, '暂无会话数据库');
      renderPager($('chatPager'), data.total, state.chats.page, p => loadChats(p));
      $('chatTable').querySelectorAll('button[data-act]').forEach(btn => {
        btn.onclick = () => {
          if (btn.dataset.act === 'view') openMessages(btn.dataset.u1, btn.dataset.u2, 1);
          else deleteChatDB(btn.dataset.u1, btn.dataset.u2);
        };
      });
    } catch (err) {
      if (err.message !== 'unauthorized' && !silent) toast(err.message);
    }
  }

  async function deleteChatDB(uid1, uid2) {
    if (!confirm(`确定删除 ${uid1} 与 ${uid2} 的整份聊天记录吗？关联文件会被一并删除，且不可恢复。`)) return;
    try {
      const result = await api(`/api/admin/chats/${encodeURIComponent(uid1)}/${encodeURIComponent(uid2)}`, { method: 'DELETE' });
      toast(`已删除会话库，清理关联文件 ${result.deletedFiles} 个`);
      state.msgs = null;
      $('chatMessagesWrap').style.display = 'none';
      $('chatListWrap').style.display = 'block';
      loadChats();
    } catch (err) {
      if (err.message !== 'unauthorized') toast(err.message);
    }
  }

  function messagePreview(m) {
    if (m.status === 'recalled') return '<span class="admin-muted">[已撤回]</span>';
    if (m.msgType === 'image' || m.msgType === 'file') {
      try {
        const obj = JSON.parse(m.content || '{}');
        const name = obj.name || obj.fileName || '';
        const label = m.msgType === 'image' ? '[图片]' : '[文件]';
        return `${label}${escapeHtml(name)}${obj.url ? ` <a href="${escapeHtml(obj.url)}" target="_blank" rel="noopener">链接</a>` : ''}`;
      } catch {
        return m.msgType === 'image' ? '[图片]' : '[文件]';
      }
    }
    const text = String(m.content || '').replace(/\s+/g, ' ').trim();
    return escapeHtml(text.length > 80 ? `${text.slice(0, 80)}…` : text);
  }

  async function openMessages(uid1, uid2, page, silent) {
    state.msgs = { uid1, uid2, page };
    try {
      const data = await api(`/api/admin/chats/messages?uid1=${encodeURIComponent(uid1)}&uid2=${encodeURIComponent(uid2)}&page=${page}&size=${PAGE_SIZE}`);
      $('chatListWrap').style.display = 'none';
      $('chatMessagesWrap').style.display = 'block';
      $('chatMessagesTitle').textContent = `${uid1} ↔ ${uid2}`;
      const rows = data.messages.map(m =>
        `<td>${m.id}</td>`
        + `<td>${fmtTime(m.time)}</td>`
        + `<td class="mono">${escapeHtml(m.sender)}</td>`
        + `<td class="mono">${escapeHtml(m.receiver)}</td>`
        + `<td>${m.msgType === 'text' ? tag('文本', 'admin-tag-info') : m.msgType === 'image' ? tag('图片', 'admin-tag-warn') : tag('文件', 'admin-tag-warn')}${m.editedAt ? ' ' + tag('已编辑', 'admin-tag-info') : ''}</td>`
        + `<td>${messagePreview(m)}</td>`
        + `<td><button data-id="${m.id}" class="admin-action-danger">删除</button></td>`
      );
      renderTable($('chatMessageTable'), ['ID', '时间', '发送者', '接收者', '类型', '内容', '操作'], rows, '暂无消息');
      renderPager($('chatMessagePager'), data.total, page, p => openMessages(uid1, uid2, p));
      $('chatMessageTable').querySelectorAll('button[data-id]').forEach(btn => {
        btn.onclick = async () => {
          if (!confirm(`删除消息 #${btn.dataset.id} 吗？关联文件（如有）会被一并删除。`)) return;
          try {
            await api('/api/admin/chats/message', { method: 'DELETE', body: { uid1, uid2, messageId: Number(btn.dataset.id) } });
            toast('已删除');
            openMessages(uid1, uid2, state.msgs ? state.msgs.page : 1);
          } catch (err) {
            if (err.message !== 'unauthorized') toast(err.message);
          }
        };
      });
    } catch (err) {
      if (err.message !== 'unauthorized' && !silent) toast(err.message);
    }
  }

  // ===== 游客 UID =====

  async function loadUIDs(silent) {
    try {
      const data = await api('/api/admin/uids');
      const now = Date.now();
      const rows = data.list.map(u => {
        const ttl = u.expiresAt - now;
        const statusText = u.status === 'valid' ? tag('正常', 'admin-tag-ok') : u.status === 'about_to_expire' ? tag('即将过期', 'admin-tag-warn') : tag('已过期', 'admin-tag-bad');
        return `<td class="mono">${escapeHtml(u.uid)}</td>`
          + `<td>${statusText}</td>`
          + `<td>${ttl > 0 ? fmtDuration(ttl) : '-'}</td>`
          + `<td>${u.online ? tag('在线', 'admin-tag-info') : '<span class="admin-muted">离线</span>'}</td>`
          + `<td>${fmtTime(u.createdAt)}</td>`
          + `<td>${fmtTime(u.expiresAt)}</td>`
          + `<td><button data-uid="${escapeHtml(u.uid)}" class="admin-action-danger">强制过期</button></td>`;
      });
      renderTable($('uidTable'), ['UID', '状态', '剩余', '在线', '创建时间', '过期时间', '操作'], rows, '暂无可显示的游客 UID（服务重启后未再注册）');
      $('uidTable').querySelectorAll('button[data-uid]').forEach(btn => {
        btn.onclick = async () => {
          if (!confirm(`强制过期 UID ${btn.dataset.uid} 吗？其聊天数据库将被删除，在线连接会被断开。`)) return;
          try {
            await api(`/api/admin/uids/${encodeURIComponent(btn.dataset.uid)}/expire`, { method: 'POST' });
            toast('已强制过期');
            loadUIDs();
          } catch (err) {
            if (err.message !== 'unauthorized') toast(err.message);
          }
        };
      });
    } catch (err) {
      if (err.message !== 'unauthorized' && !silent) toast(err.message);
    }
  }

  // ===== 在线与统计 =====

  // 运行时长本地秒针：以最近一次拉取的 uptime 为基准在终端递增，
  // 不需要向服务端发请求就能实时显示
  let uptimeBase = 0;
  let uptimeFetchedAt = 0;
  let uptimeTimer = null;

  function tickUptime() {
    const el = $('statsCards') && $('statsCards').querySelector('[data-key="uptime"] .value');
    if (!el) return;
    const elapsedSec = Math.floor((Date.now() - uptimeFetchedAt) / 1000);
    el.textContent = fmtDuration((uptimeBase + elapsedSec) * 1000);
  }

  function startUptimeTick() {
    stopUptimeTick();
    uptimeTimer = setInterval(tickUptime, 500);
  }

  function stopUptimeTick() {
    if (uptimeTimer) {
      clearInterval(uptimeTimer);
      uptimeTimer = null;
    }
  }

  async function loadMonitor() {
    try {
      const [stats, online] = await Promise.all([
        api('/api/admin/stats'),
        api('/api/admin/online')
      ]);
      uptimeBase = Number(stats.uptime) || 0;
      uptimeFetchedAt = Date.now();
      $('statsCards').innerHTML = [
        ['账号总数', stats.accountTotal],
        ['禁用账号', stats.accountDisabled],
        ['登录凭证', stats.sessionTotal],
        ['在线连接', stats.onlineCount],
        ['游客会话库', `${stats.guestChatDBCount} 个 / ${fmtBytes(stats.guestChatDBBytes)}`],
        ['账号会话库', `${stats.accountChatDBCount} 个 / ${fmtBytes(stats.accountChatDBBytes)}`],
        ['对象存储', stats.storageConfigured ? '已配置' : '未配置'],
        ['运行时长', fmtDuration(uptimeBase * 1000), 'uptime']
      ].map(([label, value, key]) =>
        `<div class="admin-stat-card"${key ? ` data-key="${key}"` : ''}><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(value)}</div></div>`
      ).join('');

      const rows = online.list.map(o =>
        `<td class="mono">${escapeHtml(o.uid)}</td>`
        + `<td>${o.identityType === 'permanent' ? tag('永久', 'admin-tag-ok') : tag('游客', 'admin-tag-info')}</td>`
        + `<td class="mono">${escapeHtml(o.activeChat || '-')}</td>`
        + `<td>${o.ip || '-'}</td>`
        + `<td>${fmtDuration(Date.now() - o.connectedAt)}</td>`
      );
      renderTable($('onlineTable'), ['UID', '类型', '当前会话', 'IP', '连接时长'], rows, '暂无在线连接');
    } catch (err) {
      if (err.message !== 'unauthorized') {
        stopMonitorRefresh();
        toast(err.message);
      }
    }
  }

  // ===== 操作日志 =====

  async function loadLogs(page, silent) {
    if (page) state.logs.page = page;
    try {
      const data = await api(`/api/admin/logs?page=${state.logs.page}&size=${PAGE_SIZE}`);
      const rows = data.logs.map(l =>
        `<td>${fmtTime(l.time)}</td>`
        + `<td>${escapeHtml(l.ip)}</td>`
        + `<td class="mono">${escapeHtml(l.action)}</td>`
        + `<td class="mono">${escapeHtml(l.target || '-')}</td>`
        + `<td class="mono">${escapeHtml(l.detail || '-')}</td>`
      );
      renderTable($('logTable'), ['时间', 'IP', '操作', '对象', '详情'], rows, '暂无日志');
      renderPager($('logPager'), data.total, state.logs.page, p => loadLogs(p));
    } catch (err) {
      if (err.message !== 'unauthorized' && !silent) toast(err.message);
    }
  }

  // ===== 初始化 =====

  $('adminLoginForm').onsubmit = async event => {
    event.preventDefault();
    const secret = $('adminSecretInput').value.trim();
    try {
      const data = await api('/api/admin/login', { method: 'POST', body: { secret } });
      state.token = data.token;
      sessionStorage.setItem('adminToken', data.token);
      $('adminSecretInput').value = '';
      showApp();
    } catch (err) {
      showLogin(err.message);
    }
  };

  $('adminLogoutBtn').onclick = () => {
    sessionStorage.removeItem('adminToken');
    state.token = '';
    showLogin('已退出登录');
  };

  document.querySelectorAll('.admin-nav-item').forEach(btn => {
    btn.onclick = () => switchView(btn.dataset.view);
  });

  $('accountSearchBtn').onclick = () => loadAccounts(1);
  $('accountSearchInput').onkeydown = event => {
    if (event.key === 'Enter') loadAccounts(1);
  };
  $('accountStatusFilter').onchange = () => loadAccounts(1);

  document.querySelectorAll('.admin-tab').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.admin-tab').forEach(b => b.classList.toggle('active', b === btn));
      state.chats.type = btn.dataset.type;
      state.chats.page = 1;
      state.msgs = null;
      $('chatMessagesWrap').style.display = 'none';
      $('chatListWrap').style.display = 'block';
      loadChats(1);
    };
  });

  $('guestCleanupBtn').onclick = async () => {
    if (!confirm('手动触发游客过期清理吗？将清除过期的游客会话数据库。')) return;
    try {
      await api('/api/admin/cleanup/run', { method: 'POST' });
      toast('已触发清理');
      loadChats();
    } catch (err) {
      if (err.message !== 'unauthorized') toast(err.message);
    }
  };

  $('chatMessagesBackBtn').onclick = () => {
    state.msgs = null;
    $('chatMessagesWrap').style.display = 'none';
    $('chatListWrap').style.display = 'block';
    loadChats();
  };

  (async function bootstrap() {
    if (!state.token) {
      showLogin();
      return;
    }
    try {
      await api('/api/admin/stats');
      showApp();
    } catch (err) {
      if (err.message !== 'unauthorized') showLogin(err.message);
    }
  })();
})();
