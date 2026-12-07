(function initChatWorkspaceModule(global) {
  const views = {
    sessions: { title: '会话列表', icon: 'fa-comments', search: '搜索会话' },
    contacts: { title: '联系人', icon: 'fa-address-book', search: '搜索联系人' },
    profile: { title: '我', icon: 'fa-user' }
  };
  const guestActivityKey = 'chatGuestActivity';
  const accountIdPattern = /^p_[a-f0-9]{24}$/;
  const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric' });

  function createElement(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function createIcon(name) {
    const icon = createElement('i', 'fa-solid ' + name);
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function createButton(className, label, icon) {
    const button = createElement('button', className, icon ? undefined : label);
    button.type = 'button';
    if (icon) {
      button.setAttribute('aria-label', label);
      button.title = label;
      button.append(createIcon(icon));
    }
    return button;
  }

  function badgeText(count) {
    return count > 99 ? '99+' : String(count);
  }

  function createChatWorkspace({ state, getDisplayName, getOwnIdentity, onSelect, canManageSession, onOptions, onCloseOptions, onSendRequest, onAcceptRequest }) {
    const byId = id => document.getElementById(id);
    const app = document.querySelector('.app');
    const nav = byId('workspaceNav');
    const tabs = Array.from(nav.querySelectorAll('[data-workspace-view]'));
    const contactsTab = nav.querySelector('[data-workspace-view="contacts"]');
    const title = byId('workspaceTitle');
    const toolbar = byId('workspaceToolbar');
    const search = byId('workspaceSearch');
    const sessions = byId('sessions');
    const contacts = byId('workspaceContacts');
    const contactList = byId('workspaceContactList');
    const requests = byId('workspaceRequests');
    const profile = byId('workspaceProfile');
    const addContact = byId('workspaceAddContact');
    const contactDialog = byId('workspaceContactDialog');
    const targetInput = byId('targetId');
    const requestStatus = byId('workspaceRequestStatus');
    const unreadBadge = byId('workspaceUnread');
    const requestBadge = byId('workspaceRequestBadge');
    const requestIds = new Set();
    const accepting = new Set();
    const activity = new Map();
    let view = 'sessions';
    let enabled = false;
    const isPermanent = () => state.identityType === 'permanent';

    function avatarLabel(name) {
      return Array.from(name.trim())[0]?.toLocaleUpperCase() || '';
    }

    function createAvatar(id, online) {
      const name = state.accountProfiles[id]?.displayName || '';
      const avatar = createElement('span', 'workspace-avatar', avatarLabel(name));
      const tones = ['blue', 'violet', 'teal', 'amber'];
      avatar.dataset.tone = tones[id.charCodeAt(id.length - 1) % tones.length];
      if (!name) avatar.append(createIcon('fa-user'));
      avatar.classList.toggle('is-online', online);
      avatar.setAttribute('aria-hidden', 'true');
      return avatar;
    }

    function updateOwnProfile() {
      if (!enabled) return;
      const { label, nickname } = getOwnIdentity();
      for (const id of ['workspaceNavAvatar', 'workspaceProfileAvatar']) {
        const avatar = byId(id);
        avatar.textContent = avatarLabel(nickname);
        if (!nickname) avatar.append(createIcon('fa-user'));
      }
      const title = byId('workspaceProfileName');
      title.textContent = label || '我的账号';
      title.title = label || '';
      byId('workspaceNavAvatar').closest('button').title = label ? `我 · ${label}` : '我';
    }

    function updateBadges(ids) {
      const unread = ids.reduce((total, id) => total + (state.unreadCount[id] || 0), 0);
      unreadBadge.hidden = !unread;
      unreadBadge.textContent = badgeText(unread);
      unreadBadge.setAttribute('aria-hidden', 'true');
      tabs[0].setAttribute('aria-label', unread ? '会话，' + unread + ' 条未读消息' : '会话');
      requestBadge.hidden = !requestIds.size;
      requestBadge.setAttribute('aria-hidden', 'true');
      contactsTab.setAttribute('aria-label', requestIds.size ? '联系人，' + requestIds.size + ' 个待处理请求' : '联系人');
    }

    function createIdentity(id, detail) {
      const name = getDisplayName(id);
      const text = createElement('span', 'workspace-row-text');
      const heading = createElement('span', 'workspace-row-name', name);
      heading.title = name;
      text.append(heading, createElement('span', 'workspace-row-detail', detail));
      return text;
    }

    function createPeerRow(id, isSession) {
      const online = state.onlineUsers.includes(id);
      const current = state.current === id;
      const row = createElement('div', 'workspace-row');
      row.classList.toggle('is-current', current);
      const main = createButton('workspace-row-main');
      main.dataset.peerId = id;
      if (current) main.setAttribute('aria-current', 'true');
      main.append(createAvatar(id, online), createIdentity(id, isSession ? (online ? '在线' : '离线') : id));
      main.addEventListener('click', () => onSelect(id));
      row.append(main);
      if (!isSession) return row;

      const meta = createElement('span', 'workspace-row-meta');
      const lastActivity = activity.get(id);
      if (lastActivity) {
        const date = new Date(lastActivity);
        const format = date.toDateString() === new Date().toDateString() ? timeFormat : dateFormat;
        const timestamp = createElement('time', '', format.format(date));
        timestamp.dateTime = date.toISOString();
        meta.append(timestamp);
      }
      const unread = state.unreadCount[id] || 0;
      if (unread) {
        const badge = createElement('span', 'workspace-row-unread', badgeText(unread));
        badge.setAttribute('aria-label', unread + ' 条未读消息');
        meta.append(badge);
      }
      if (meta.childElementCount) main.append(meta);

      const more = createButton('workspace-row-more', '会话操作', 'fa-ellipsis');
      more.disabled = !canManageSession();
      if (more.disabled) more.title = '账号连接后可管理会话';
      more.addEventListener('click', event => onOptions(event, id));
      row.addEventListener('contextmenu', event => onOptions(event, id));
      row.append(more);
      return row;
    }

    function createRequestRow(id) {
      const row = createElement('div', 'workspace-row');
      const identity = createElement('div', 'workspace-request-identity');
      identity.append(createAvatar(id, state.onlineUsers.includes(id)), createIdentity(id, '聊天请求'));
      const accept = createButton('workspace-request-accept', accepting.has(id) ? '处理中' : '同意');
      accept.disabled = accepting.has(id);
      accept.addEventListener('click', () => {
        if (onAcceptRequest(id)) {
          accepting.add(id);
          render();
        }
      });
      const dismiss = createButton('workspace-request-dismiss', '忽略来自 ' + getDisplayName(id) + ' 的请求', 'fa-xmark');
      dismiss.addEventListener('click', () => removeRequest(id));
      row.append(identity, accept, dismiss);
      return row;
    }

    function renderList(container, ids, buildRow, emptyText) {
      const focusedPeer = container.contains(document.activeElement) ? document.activeElement.dataset.peerId : null;
      const rows = ids.map(buildRow);
      container.replaceChildren(...(rows.length ? rows : [createElement('p', 'workspace-empty-list', emptyText)]));
      if (focusedPeer) {
        container.querySelector('[data-peer-id="' + CSS.escape(focusedPeer) + '"]')?.focus({ preventScroll: true });
      }
    }

    function render() {
      if (!enabled) return;
      const ids = state.sessions.filter(id => typeof id === 'string' && id && (isPermanent() ? accountIdPattern.test(id) : !id.startsWith('p_')));
      const query = search.value.trim().toLocaleLowerCase();
      const matching = ids.filter(id => id.includes(query) || getDisplayName(id).toLocaleLowerCase().includes(query));
      updateBadges(ids);
      if (view === 'sessions') {
        matching.sort((a, b) => (activity.get(b) || 0) - (activity.get(a) || 0));
        const empty = isPermanent() ? '暂无会话。点击右上角 + 添加联系人。' : '暂无会话。点击右上角 + 通过游客 ID 发起聊天。';
        renderList(sessions, matching, id => createPeerRow(id, true), query ? '没有匹配的会话' : empty);
      } else if (view === 'contacts') {
        matching.sort((a, b) => getDisplayName(a).localeCompare(getDisplayName(b), 'zh'));
        renderList(contactList, matching, id => createPeerRow(id, false), query ? '没有匹配的联系人' : '还没有联系人');
        renderList(requests, Array.from(requestIds), createRequestRow, '暂无待处理请求');
      }
    }

    function showView(nextView) {
      if (nextView === 'contacts' && !isPermanent()) return;
      if (nextView !== view) {
        search.value = '';
        onCloseOptions();
      }
      view = nextView;
      const config = views[view];
      tabs.forEach(tab => {
        if (tab.dataset.workspaceView === view) tab.setAttribute('aria-current', 'page');
        else tab.removeAttribute('aria-current');
      });
      title.replaceChildren(createIcon(config.icon), document.createTextNode(config.title));
      toolbar.hidden = view === 'profile';
      sessions.hidden = view !== 'sessions';
      contacts.hidden = view !== 'contacts';
      profile.hidden = view !== 'profile';
      if (config.search) {
        search.placeholder = config.search;
        search.setAttribute('aria-label', config.search);
      }
      render();
    }

    function setChatOpen(open) {
      app.classList.toggle('is-chat-open', open);
    }

    function enable() {
      enabled = true;
      const permanent = isPermanent();
      contactsTab.hidden = !permanent;
      byId('workspaceProfileType').textContent = permanent ? '永久账号' : '游客模式';
      const action = permanent ? '添加联系人' : '发起聊天';
      addContact.title = action;
      addContact.setAttribute('aria-label', action);
      byId('workspaceContactDialogTitle').textContent = action;
      byId('workspaceContactDialogHelp').textContent = permanent ? '输入对方的永久账号 ID，发送聊天请求。' : '输入对方的游客 ID，发送聊天请求。';
      byId('workspaceEmptyChatHelp').textContent = permanent ? '从左侧打开聊天，或添加联系人开始对话。' : '从左侧打开聊天，或通过游客 ID 开始对话。';
      byId('workspaceProfileHero').hidden = false;
      updateOwnProfile();
      showView('sessions');
      app.inert = false;
    }

    function showRequestStatus(message, error = false) {
      requestStatus.hidden = !message;
      requestStatus.textContent = message;
      requestStatus.dataset.error = String(error);
    }

    function showRequestError(message) {
      if (!enabled || !contactDialog.open) return false;
      if (message !== '对方 UID 已过期或离线' && !message.includes('只能连接')) return false;
      showRequestStatus(message, true);
      return true;
    }

    function submitRequest() {
      const id = targetInput.value.trim();
      const permanent = isPermanent();
      if (!id || id === state.myId || (permanent ? !accountIdPattern.test(id) : id.startsWith('p_'))) {
        showRequestStatus(permanent ? '请输入有效的对方永久账号 ID。' : '请输入有效的对方游客 ID。', true);
      } else if (state.sessions.includes(id)) {
        showRequestStatus('已有与对方的会话。');
      } else if (onSendRequest(id)) {
        showRequestStatus('请求已发送，等待对方同意。');
      } else {
        showRequestStatus('未连接，稍后再试。', true);
      }
    }

    function addRequest(id) {
      if (!accountIdPattern.test(id) || id === state.myId) return;
      requestIds.add(id);
      render();
    }

    function removeRequest(id) {
      accepting.delete(id);
      if (requestIds.delete(id)) render();
    }

    function finishRequest(id) {
      const acceptedHere = accepting.has(id);
      removeRequest(id);
      if (contactDialog.open && targetInput.value.trim() === id) {
        if (isPermanent()) showRequestStatus('对方已同意，可以在会话列表打开聊天。');
        else contactDialog.close();
      }
      return acceptedHere;
    }

    function resetAcceptingRequests() {
      if (!accepting.size) return;
      accepting.clear();
      render();
    }

    function syncActivity(conversations) {
      activity.clear();
      for (const item of conversations) {
        if (!item) continue;
        setActivity(item.peerId, item.lastMessageTime ?? item.createdAt);
      }
    }

    function setActivity(peer, time) {
      if (!Number.isFinite(time) || time <= (activity.get(peer) || 0) || time > 8.64e15) return false;
      activity.set(peer, time);
      return true;
    }

    function saveGuestActivity() {
      if (!isPermanent() && state.myId && state.uidStatus !== 'expired') {
        localStorage.setItem(guestActivityKey, JSON.stringify({ uid: state.myId, entries: Array.from(activity) }));
      }
    }

    function clearGuestActivity() {
      if (isPermanent()) return;
      activity.clear();
      localStorage.removeItem(guestActivityKey);
    }

    function restoreGuestActivity() {
      if (isPermanent()) return;
      let saved;
      try {
        saved = JSON.parse(localStorage.getItem(guestActivityKey));
      } catch {
        clearGuestActivity();
        return;
      }
      if (saved?.uid !== state.myId || !Array.isArray(saved.entries)) {
        clearGuestActivity();
        return;
      }
      const sessionsById = new Set(state.sessions);
      for (const entry of saved.entries) {
        if (Array.isArray(entry) && sessionsById.has(entry[0])) setActivity(entry[0], entry[1]);
      }
      if (activity.size !== saved.entries.length) saveGuestActivity();
    }

    function recordActivity(peer, time) {
      if (setActivity(peer, time)) saveGuestActivity();
    }

    function removeActivity(peer) {
      if (activity.delete(peer)) saveGuestActivity();
    }

    tabs.forEach(tab => tab.addEventListener('click', () => showView(tab.dataset.workspaceView)));
    search.addEventListener('input', render);
    addContact.addEventListener('click', () => {
      targetInput.value = '';
      showRequestStatus('');
      contactDialog.showModal();
      targetInput.focus();
    });
    targetInput.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        submitRequest();
      }
    });

    return {
      enable, showView, setChatOpen, render, updateOwnProfile, submitRequest, showRequestError,
      addRequest, finishRequest, resetAcceptingRequests, syncActivity, recordActivity, removeActivity,
      restoreGuestActivity, clearGuestActivity
    };
  }

  global.ChatWorkspaceModule = { createChatWorkspace };
})(window);
