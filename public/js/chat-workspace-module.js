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

  function bindSidebarResize(app, nav, sidebar, handle) {
    const step = 16;
    let drag = null;

    function getLimits() {
      const style = getComputedStyle(app);
      const min = parseInt(style.getPropertyValue('--workspace-sidebar-min'), 10);
      const max = parseInt(style.getPropertyValue('--workspace-sidebar-max'), 10);
      const chatMin = parseInt(style.getPropertyValue('--workspace-chat-min'), 10);
      return {
        min,
        max: Math.max(min, Math.min(max, app.clientWidth - nav.offsetWidth - chatMin))
      };
    }

    function updateHandle() {
      if (!handle.offsetWidth) return;
      const { min, max } = getLimits();
      handle.setAttribute('aria-valuemin', min);
      handle.setAttribute('aria-valuemax', max);
      handle.setAttribute('aria-valuenow', Math.round(sidebar.getBoundingClientRect().width));
    }

    function setWidth(width, { min, max } = getLimits()) {
      const next = Math.round(Math.min(max, Math.max(min, width)));
      app.style.setProperty('--workspace-sidebar-width', next + 'px');
      handle.setAttribute('aria-valuenow', next);
    }

    function endDrag() {
      if (!drag) return;
      const { pointerId } = drag;
      drag = null;
      app.classList.remove('is-resizing-sidebar');
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    }

    handle.addEventListener('pointerdown', event => {
      if (drag || event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      drag = { pointerId: event.pointerId, x: event.clientX, width: sidebar.getBoundingClientRect().width };
      app.classList.add('is-resizing-sidebar');
    });
    global.addEventListener('pointermove', event => {
      if (drag?.pointerId !== event.pointerId) return;
      if (!(event.buttons & 1)) {
        endDrag();
        return;
      }
      setWidth(drag.width + event.clientX - drag.x);
    });
    function finishPointer(event) {
      if (drag?.pointerId === event.pointerId) endDrag();
    }
    global.addEventListener('pointerup', finishPointer);
    global.addEventListener('pointercancel', finishPointer);
    global.addEventListener('blur', endDrag);
    handle.addEventListener('lostpointercapture', finishPointer);
    handle.addEventListener('keydown', event => {
      const limits = getLimits();
      let width = sidebar.getBoundingClientRect().width;
      switch (event.key) {
        case 'ArrowLeft': width -= step; break;
        case 'ArrowRight': width += step; break;
        case 'Home': width = limits.min; break;
        case 'End': width = limits.max; break;
        default: return;
      }
      event.preventDefault();
      setWidth(width, limits);
    });
    global.addEventListener('resize', () => {
      endDrag();
      updateHandle();
    });
    updateHandle();
  }

  function createChatWorkspace({ state, getDisplayName, getOwnIdentity, onSelect, canManageSession, onOptions, onCloseOptions, onSendRequest, onAcceptRequest, onIgnoreRequest, onDeleteFriend }) {
    const byId = id => document.getElementById(id);
    const app = document.querySelector('.app');
    const nav = byId('workspaceNav');
    bindSidebarResize(app, nav, byId('workspaceSidebar'), byId('workspaceSidebarResize'));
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
    const friends = new Set();
    const accepting = new Set();
    const activity = new Map();
    let view = 'sessions';
    let enabled = false;
    const isPermanent = () => state.identityType === 'permanent';

    function avatarLabel(name) {
      return Array.from(name.trim())[0]?.toLocaleUpperCase() || '';
    }

    function setAvatar(avatar, nickname) {
      avatar.textContent = avatarLabel(nickname);
      if (!nickname) avatar.append(createIcon('fa-user'));
    }

    function createAvatar(id, online, preferNickname) {
      const nickname = preferNickname ? state.accountProfiles[id]?.displayName || '' : '';
      const avatar = createElement('span', 'workspace-avatar');
      setAvatar(avatar, nickname);
      const tones = ['blue', 'violet', 'teal', 'amber'];
      avatar.dataset.tone = tones[id.charCodeAt(id.length - 1) % tones.length];
      avatar.classList.toggle('is-online', online);
      avatar.setAttribute('aria-hidden', 'true');
      return avatar;
    }

    function updateOwnProfile() {
      if (!enabled) return;
      const { label, nickname } = getOwnIdentity();
      const profileNickname = isPermanent() ? state.accountDisplayName : '';
      const profileLabel = profileNickname || state.myId;
      const navAvatar = byId('workspaceNavAvatar');
      setAvatar(navAvatar, nickname);
      setAvatar(byId('workspaceProfileAvatar'), profileNickname);
      const title = byId('workspaceProfileName');
      title.textContent = profileLabel || '我的账号';
      title.title = profileLabel || '';
      navAvatar.closest('button').title = label ? `我 · ${label}` : '我';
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

    function createIdentity(name, detail) {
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
      const preferNickname = !isSession || state.accountDisplayMode === 'nickname';
      main.append(
        createAvatar(id, online, preferNickname),
        createIdentity(getDisplayName(id, preferNickname), !isSession ? id :
          isPermanent() && canManageSession() && !friends.has(id) ? '未添加好友' : online ? '在线' : '离线')
      );
      main.addEventListener('click', () => onSelect(id));
      row.append(main);
      if (!isSession) {
        const remove = createButton('workspace-delete-friend', '删除好友 ' + getDisplayName(id, true), 'fa-user-minus');
        remove.disabled = !canManageSession();
        remove.addEventListener('click', () => {
          if (!friends.has(id) || !canManageSession()) return;
          const name = getDisplayName(id, true);
          const label = name === id ? id : name + '（' + id + '）';
          if (!confirm('确定删除好友 ' + label + ' 吗？\n\n双方的好友关系、会话、备注、聊天记录和附件都会被删除，无法恢复。')) return;
          if (!canManageSession() || !onDeleteFriend(id)) alert('连接已断开，请重新连接后重试。');
        });
        row.append(remove);
        return row;
      }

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
      const name = getDisplayName(id);
      identity.append(
        createAvatar(id, state.onlineUsers.includes(id), state.accountDisplayMode === 'nickname'),
        createIdentity(name, name === id ? '好友申请' : id)
      );
      const accept = createButton('workspace-request-accept', accepting.has(id) ? '处理中' : '同意');
      identity.title = id;
      accept.disabled = accepting.has(id) || !canManageSession();
      accept.addEventListener('click', () => {
        if (onAcceptRequest(id)) {
          accepting.add(id);
          render();
        }
      });
      const dismiss = createButton('workspace-request-dismiss', '忽略来自 ' + name + ' 的请求', 'fa-xmark');
      dismiss.disabled = accept.disabled;
      dismiss.addEventListener('click', () => {
        if (onIgnoreRequest(id)) {
          accepting.add(id);
          render();
        }
      });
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
      const matching = (view === 'contacts' ? Array.from(friends) : ids).filter(id => id.includes(query) || getDisplayName(id, true).toLocaleLowerCase().includes(query));
      updateBadges(ids);
      if (view === 'sessions') {
        matching.sort((a, b) => (activity.get(b) || 0) - (activity.get(a) || 0));
        const empty = isPermanent() ? '暂无会话。点击右上角 + 添加联系人。' : '暂无会话。点击右上角 + 通过游客 ID 发起聊天。';
        renderList(sessions, matching, id => createPeerRow(id, true), query ? '没有匹配的会话' : empty);
      } else if (view === 'contacts') {
        matching.sort((a, b) => getDisplayName(a, true).localeCompare(getDisplayName(b, true), 'zh'));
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
      const action = permanent ? '添加好友' : '发起聊天';
      addContact.title = action;
      addContact.setAttribute('aria-label', action);
      byId('workspaceContactDialogTitle').textContent = action;
      byId('workspaceContactDialogHelp').textContent = permanent ? '输入对方的永久账号 ID，发送好友申请。' : '输入对方的游客 ID，发送聊天请求。';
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
      } else if (permanent ? friends.has(id) : state.sessions.includes(id)) {
        showRequestStatus(permanent ? '对方已是你的好友。' : '已有与对方的会话。');
      } else if (permanent && requestIds.has(id)) {
        showRequestStatus('对方已申请添加你，请在“联系人”中处理。');
      } else if (canManageSession() && onSendRequest(id)) {
        showRequestStatus(permanent ? '正在发送申请…' : '请求已发送，等待对方同意。');
      } else {
        showRequestStatus('未连接，稍后再试。', true);
      }
    }

    function syncContacts(contacts, requests) {
      friends.clear();
      requestIds.clear();
      accepting.clear();
      for (const contact of contacts) friends.add(contact.id);
      for (const request of requests) requestIds.add(request.id);
    }

    function handleFriendResult({ action, peer, result }) {
      if (action === 'request') {
        const messages = {
          sent: '好友申请已发送，等待对方同意。',
          pending: '已发送过申请，等待对方同意。',
          incoming: '对方已申请添加你，请在“联系人”中处理。',
          friends: '对方已是你的好友。',
          cleaning: '旧聊天记录正在清理，请稍后重新申请。',
          invalid: '账号不存在或不可用。'
        };
        const message = messages[result] || '发送失败，请重试。';
        if (contactDialog.open && targetInput.value.trim() === peer) {
          showRequestStatus(message, result === 'invalid' || result === 'failed');
        } else if (result === 'invalid' || result === 'failed') alert(message);
        return;
      }
      accepting.delete(peer);
      if (result === 'ignored' || result === 'missing' || result === 'friends') {
        removeRequest(peer);
      } else {
        render();
        alert(result === 'invalid' ? '该账号不可用。' : '处理失败，请重试。');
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
      if (isPermanent()) friends.add(id);
      const acceptedHere = accepting.has(id);
      removeRequest(id);
      if (contactDialog.open && targetInput.value.trim() === id) {
        if (isPermanent()) showRequestStatus('对方已同意，可以在会话列表打开聊天。');
        else contactDialog.close();
      }
      return acceptedHere;
    }

    function removeContact(id) {
      friends.delete(id);
      removeRequest(id);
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
    function openRequest(id = '') {
      targetInput.value = id;
      showRequestStatus('');
      contactDialog.showModal();
      targetInput.focus();
    }
    addContact.addEventListener('click', () => openRequest());
    targetInput.addEventListener('input', () => showRequestStatus(''));
    targetInput.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        submitRequest();
      }
    });

    return {
      enable, showView, setChatOpen, render, updateOwnProfile, submitRequest, showRequestError,
      syncContacts, handleFriendResult, removeContact, openRequest, isFriend: id => friends.has(id),
      addRequest, finishRequest, resetAcceptingRequests, syncActivity, recordActivity, removeActivity,
      restoreGuestActivity, clearGuestActivity
    };
  }

  global.ChatWorkspaceModule = { createChatWorkspace };
})(window);
