(function bootstrapChatApp(global) {
  const appStateModule = global.ChatAppState;
  const uidModule = global.ChatUIDModule;
  const accountModule = global.ChatAccountModule;
  const messageModuleFactory = global.ChatMessageModule;
  const sessionModuleFactory = global.ChatSessionModule;
  const workspaceModuleFactory = global.ChatWorkspaceModule;
  const wsModuleFactory = global.ChatWsModule;
  const fileUploadModuleFactory = global.ChatFileUploadModule;
  const emojiDataModule = global.ChatEmojiData;
  const emojiModuleFactory = global.ChatEmojiModule;
  const webrtcModuleFactory = global.ChatWebRTCModule;
  const webrtcUIModuleFactory = global.ChatWebRTCUIModule;

  if (!appStateModule || !uidModule || !accountModule || !messageModuleFactory || !sessionModuleFactory || !workspaceModuleFactory || !wsModuleFactory || !fileUploadModuleFactory || !emojiDataModule || !emojiModuleFactory) {
    throw new Error('聊天模块加载失败，请检查 js 文件加载顺序');
  }

  const state = appStateModule.createInitialState();
  const MESSAGE_STATUS = appStateModule.MESSAGE_STATUS;

  let sessionModule;
  let messageModule;
  let wsModule;
  let fileUploadModule;
  let emojiModule;
  let webrtcModule;
  let webrtcUIModule;
  let permanentSessionBound = false;

  function canManageSession() {
    return state.identityType !== 'permanent' || (permanentSessionBound && wsModule.isOpen());
  }

  function getConnectionUIModel() {
    if (state.connectionState === 'replaced') {
      return {
        className: 'disconnected',
        icon: 'fa-solid fa-circle-xmark',
        text: '已下线',
        title: '此账号已在其他页面或设备连接'
      };
    }

    if (state.connectionState === 'connected') {
      const latencyText = Number.isFinite(state.connectionLatency) ? `${state.connectionLatency}ms` : '--ms';
      return {
        className: 'connected',
        icon: 'fa-solid fa-signal',
        text: latencyText,
        title: `已连接，延迟 ${latencyText}`
      };
    }

    if (state.connectionState === 'reconnecting') {
      return {
        className: 'reconnecting',
        icon: 'fa-solid fa-rotate fa-spin',
        text: '重连中',
        title: '与服务器断开，正在重连'
      };
    }

    if (state.connectionState === 'connecting') {
      return {
        className: 'connecting',
        icon: 'fa-solid fa-circle-notch fa-spin',
        text: '连接中',
        title: '正在连接服务器'
      };
    }

    return {
      className: 'disconnected',
      icon: 'fa-solid fa-circle-xmark',
      text: '已断开',
      title: '未连接到服务器'
    };
  }

  function updateConnectionStatusUI() {
    const el = document.getElementById('connectionStatus');
    if (!el) return;

    const model = getConnectionUIModel();
    el.className = `connection-status ${model.className}`;
    el.title = model.title;
    el.innerHTML = `
      <i class="${model.icon}"></i>
      <span>${model.text}</span>
    `;
  }

  function canWriteChat(peer) {
    return !!peer && (state.identityType === 'guest' || workspace.isFriend(peer));
  }

  function render() {
    workspace.render();
    sessionModule.updateChatHeader();
    const legacy = state.current && !canWriteChat(state.current);
    document.querySelector('.chat-workspace').classList.toggle('needs-friend', Boolean(legacy));
  }

  function addSession(id, sync = true) {
    if (!state.sessions.includes(id)) {
      state.sessions.push(id);
      appStateModule.persistSessions(state);
      const createdAt = Date.now();
      workspace.recordActivity(id, createdAt);
      if (sync && state.identityType === 'permanent' && id.startsWith('p_')) {
        wsModule.updateConversation(id, state.remarks[id] || null, createdAt);
      }
      render();
    }
  }

  function acceptRequest(from) {
    if (wsModule.sendAccept(from)) return true;
    alert('连接未就绪，请稍候重试');
    return false;
  }

  const pendingByPeer = new Map();
  const textByPeer = new Map();
  let sendingAttachments = false;

  function switchComposer(peer) {
    const input = document.getElementById('msgInput');
    if (state.current === peer) return;
    if (state.current && input.value && editingMessageId === null) textByPeer.set(state.current, input.value);
    state.current = peer;
    workspace.setChatOpen(Boolean(peer));
    input.value = textByPeer.get(peer) || '';
    textByPeer.delete(peer);
    editingMessageId = null;
    clearQuoteState();
    autoResizeTextarea?.();
    renderPending();
  }

  function removePending(peer, item) {
    const list = pendingByPeer.get(peer);
    if (!list || !list.includes(item)) return;
    list.splice(list.indexOf(item), 1);
    if (item.preview) URL.revokeObjectURL(item.preview);
    if (!list.length) pendingByPeer.delete(peer);
  }

  function discardDraft(peer) {
    for (const item of [...(pendingByPeer.get(peer) || [])]) removePending(peer, item);
    textByPeer.delete(peer);
  }

  function renderPending() {
    const peer = state.current;
    const list = pendingByPeer.get(peer) || [];
    const tray = document.getElementById('attachmentDrafts');
    tray.hidden = !list.length;
    tray.replaceChildren();
    for (const item of list) {
      const card = document.createElement('div');
      card.className = 'attachment-draft';
      const icon = document.createElement(item.preview ? 'img' : 'i');
      if (item.preview) { icon.src = item.preview; icon.alt = ''; }
      else icon.className = 'fa-solid fa-file';
      const details = document.createElement('div');
      details.className = 'attachment-draft-details';
      const name = document.createElement('span');
      name.textContent = name.title = item.file.name;
      const size = document.createElement('small');
      size.textContent = messageModule.formatFileSize(item.file.size);
      details.append(name, size);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.title = '移除 ' + item.file.name;
      remove.setAttribute('aria-label', remove.title);
      remove.textContent = '×';
      remove.disabled = item.sending;
      remove.onclick = () => { removePending(peer, item); renderPending(); };
      card.append(icon, details, remove);
      tray.appendChild(card);
    }
    updateSendButtonState?.();
  }

  function stageFiles(files) {
    const peer = state.current;
    if (!canWriteChat(peer)) return [];
    const items = [];
    for (const file of files) {
      if (!fileUploadModule.validateSize(file)) continue;
      const preview = fileUploadModule.isImageType(file.type) ? URL.createObjectURL(file) : null;
      items.push({ file, preview, sending: false });
    }
    if (items.length) {
      const list = pendingByPeer.get(peer) || [];
      list.push(...items);
      pendingByPeer.set(peer, list);
      renderPending();
    }
    return items;
  }

  async function sendAttachments(peer, items, quoteId) {
    if (!items.length || sendingAttachments) return;
    sendingAttachments = true;
    items.forEach(item => { item.sending = true; });
    renderPending();
    try {
      for (const item of items) {
        if (!pendingByPeer.get(peer)?.includes(item)) break;
        if (!await fileUploadModule.sendFile(item, peer, quoteId)) break;
        removePending(peer, item);
        renderPending();
      }
    } finally {
      sendingAttachments = false;
      items.forEach(item => { item.sending = false; });
      renderPending();
    }
  }

  function send() {
    const el = document.getElementById('msgInput');
    const text = el.value.trim();
    const peer = state.current;
    const items = [...(pendingByPeer.get(peer) || [])];
    const editing = editingMessageId !== null;
    if (!peer || (!text && (editing || !items.length)) || (!editing && items.length && sendingAttachments)) return;

    if (!canWriteChat(peer)) {
      workspace.openRequest(peer);
      return;
    }
    if (!wsModule.isOpen()) {
      alert('连接未就绪，请稍后重试');
      return;
    }

    const quoteId = quotedMessage?.id;
    if (editing) {
      wsModule.sendEditMessage(state.current, editingMessageId, text);
      editingMessageId = null;
    } else if (text) {
      if (!wsModule.sendChatMessage(peer, text, quoteId)) return;
    }

    el.value = '';
    el.style.height = '';
    el.focus();
    clearQuoteState();
    updateSendButtonState();
    if (!editing) void sendAttachments(peer, items, text ? undefined : quoteId);
  }

  function editOwnMessage(messageId) {
    if (!canWriteChat(state.current) || !Number.isInteger(messageId)) return;

    const target = document.querySelector(`.msg[data-message-id="${messageId}"]`);
    const textEl = target ? target.querySelector('.msg-text') : null;
    if (!textEl) return;

    const msgInput = document.getElementById('msgInput');
    msgInput.value = textEl.innerText;
    editingMessageId = messageId;

    autoResizeTextarea();
    updateSendButtonState();

    msgInput.focus();
    msgInput.selectionStart = msgInput.selectionEnd = msgInput.value.length;
  }

  function recallOwnMessage(messageId) {
    if (!canWriteChat(state.current) || !Number.isInteger(messageId)) return;

    if (!confirm('确定要撤回这条消息吗？')) return;

    if (!wsModule.isOpen()) {
      alert('连接未就绪，请稍后重试');
      return;
    }

    wsModule.sendRecallMessage(state.current, messageId);
  }

  function select(id) {
    if (window.innerWidth > 768 && state.current === id) {
      backToSessions();
      return;
    }

    if (!state.sessions.includes(id)) {
      if (!canManageSession() || !workspace.isFriend(id)) return;
      addSession(id);
    }
    switchComposer(id);
    messageModule.clearMessages();
    clearQuoteState();
    editingMessageId = null;
    sessionModule.updateChatHeader();
    wsModule.syncActiveChatState();

    if (wsModule.isOpen()) {
      wsModule.sendGetHistory(id);
    }

    state.unreadCount[id] = 0;
    render();
  }

  function backToSessions() {
    switchComposer(null);
    wsModule.syncActiveChatState();

    document.getElementById('title').innerText = '请选择会话';
    messageModule.clearMessages();
    render();
  }

  function deleteSession(id) {
    state.sessions = state.sessions.filter(item => item !== id);
    appStateModule.persistSessions(state);
    workspace.removeActivity(id);
    if (state.identityType === 'permanent' && id.startsWith('p_')) {
      wsModule.deleteConversation(id);
    }

    delete state.unreadCount[id];

    if (state.current === id) backToSessions();
    else render();
    discardDraft(id);
  }

  function confirmDelete(id) {
    const prompt = workspace.isFriend(id) ? '从列表移除此会话？好友、备注和聊天记录会保留。' : '确定要删除此会话吗？';
    if (canManageSession() && confirm(prompt) && canManageSession()) {
      deleteSession(id);
    }
  }

  function handleBindResult(d) {
    if (!d.success) {
      workspace.clearGuestActivity();
      state.uidStatus = 'expired';
      uidModule.updateUIDDisplay(state);
      alert('❌ 您的 UID 已过期！\n\n' + d.message);
      localStorage.removeItem('uid');
      localStorage.removeItem('exp');
      setTimeout(() => location.reload(), 1500);
      return;
    }

    state.uidTTL = d.ttl;
    state.uidStatus = d.status;
    if (d.profile && state.identityType === 'permanent') {
      state.accountDisplayName = d.profile.displayName || '';
      localStorage.setItem('chatAccountDisplayName', state.accountDisplayName);
      updatePermanentProfileUI();
    }

    // 永久账号：服务端是真相源，用 bindResult 返回的会话列表覆盖本地缓存
    if (state.identityType === 'permanent' && Array.isArray(d.conversations)) {
      const previous = state.sessions;
      state.sessions = [];
      state.remarks = {};
      workspace.syncContacts(d.friends || [], d.requests || []);
      for (const { id, displayName, remark } of [...(d.friends || []), ...(d.requests || [])]) {
        state.accountProfiles[id] = { id, displayName };
        if (remark) state.remarks[id] = remark;
      }
      localStorage.setItem('chatAccountProfiles', JSON.stringify(state.accountProfiles));
      workspace.syncActivity(d.conversations);
      d.conversations.forEach(function (conv) {
        if (!conv || typeof conv.peerId !== 'string' || !conv.peerId.startsWith('p_')) return;
        state.sessions.push(conv.peerId);
        if (conv.remark) {
          state.remarks[conv.peerId] = conv.remark;
        }
      });
      appStateModule.persistSessions(state);
      appStateModule.persistRemarks(state);
      permanentSessionBound = true;
      if (state.current && !state.sessions.includes(state.current)) backToSessions();
      const callPeer = webrtcModule?.getCallState().callPeerId;
      if (callPeer && !workspace.isFriend(callPeer)) webrtcModule.endCall(false);
      for (const peer of previous) {
        if (!workspace.isFriend(peer) && !state.sessions.includes(peer)) {
          delete state.unreadCount[peer];
          discardDraft(peer);
        }
      }
      render();
    }

    uidModule.updateUIDDisplay(state);
    console.log(`[UID 绑定成功] 状态: ${d.status} | 剩余: ${Math.floor(d.ttl / 1000)}秒`);
    wsModule.syncActiveChatState();
    // 手机锁屏/切后台期间可能错过实时消息，连接恢复后从服务端补齐当前会话。
    if (state.current) {
      wsModule.sendGetHistory(state.current);
    }
    if (webrtcModule && webrtcModule.isCallActive()) {
      webrtcModule.handleSignalingReconnected();
    }
  }

  function handleProfile(profile) {
    if (!profile || !profile.id) return;
    state.accountProfiles[profile.id] = profile;
    localStorage.setItem('chatAccountProfiles', JSON.stringify(state.accountProfiles));
    if (profile.id === state.myId) {
      state.accountDisplayName = profile.displayName || '';
      localStorage.setItem('chatAccountDisplayName', state.accountDisplayName);
      updatePermanentProfileUI();
    } else {
      refreshQuoteSenderLabels();
    }
    refreshCallPeerLabel(profile.id);
    render();
  }

  function updatePermanentProfileUI() {
    const edit = document.getElementById('editAccountDisplayNameBtn');
    const toggle = document.getElementById('toggleAccountDisplayModeBtn');
    const credentialActions = document.querySelector('.identity-label-row');
    const permanent = state.identityType === 'permanent';
    edit.hidden = !permanent;
    toggle.hidden = !permanent;
    if (credentialActions) credentialActions.classList.toggle('permanent', permanent);
    workspace.updateOwnProfile();
    refreshQuoteSenderLabels();
    toggle.innerHTML = state.accountDisplayMode === 'nickname'
      ? '<i class="fa-solid fa-id-card"></i> 显示 ID'
      : '<i class="fa-solid fa-address-card"></i> 显示昵称';
  }

  // 刚创建永久账号时，高亮导出凭据按钮并用小浮窗提醒尽快导出
  function hideCredentialExportHint() {
    const hint = document.getElementById('credentialExportHint');
    if (hint) hint.remove();
    const exportBtn = document.getElementById('exportAccountBtn');
    if (exportBtn) exportBtn.classList.remove('credential-export-highlight');
  }

  function showCredentialExportHint() {
    const exportBtn = document.getElementById('exportAccountBtn');
    if (!exportBtn) return;
    if (!document.getElementById('credentialExportHint')) {
      const row = exportBtn.closest('.identity-label-row') || document.querySelector('.identity-label-row');
      if (!row) return;
      const hint = document.createElement('div');
      hint.id = 'credentialExportHint';
      hint.className = 'credential-export-hint';
      hint.setAttribute('role', 'note');
      hint.innerHTML =
        '<span class="credential-export-hint-text">' +
          '请点击上方 <i class="fa-solid fa-download"></i> 立即导出凭据并妥善保存：' +
          '永久账号的私钥只保存在本浏览器中，一旦切换账号模式或清除浏览器网站数据，就无法再找回该账号及其会话。' +
        '</span>' +
        '<button type="button" class="credential-export-hint-close" title="知道了" aria-label="关闭提醒">' +
          '<i class="fa-solid fa-xmark"></i>' +
        '</button>';
      hint.querySelector('.credential-export-hint-close').onclick = hideCredentialExportHint;
      row.appendChild(hint);
    }
    exportBtn.classList.remove('credential-export-highlight');
    void exportBtn.offsetWidth;
    exportBtn.classList.add('credential-export-highlight');
  }
  function handleError(d) {
    console.error('[后端错误]', d.message);
    if (workspace.showRequestError(d.message)) return;
    if (d.message.startsWith('您的 UID 已过期')) {
      workspace.clearGuestActivity();
      state.uidStatus = 'expired';
      uidModule.updateUIDDisplay(state);
    }
    alert(d.message);
  }

  function handleRequest(d) {
    if (state.identityType === 'permanent') {
      if (d.profile) handleProfile(d.profile);
      workspace.addRequest(d.from);
      return;
    }
    if (confirm(`${d.from.slice(0, 8)} 请求连接，是否同意？`)) {
      acceptRequest(d.from);
    }
  }

  function handleAccepted(d) {
    if (d.profile) handleProfile(d.profile);
    const acceptedHere = workspace.finishRequest(d.from);
    addSession(d.from, false);
    render();
    if ((state.identityType === 'guest' || acceptedHere) && state.current !== d.from) select(d.from);
  }

  function handleHistory(d) {
    messageModule.renderHistoryMessages(d.list || []);
  }

  function handleMsg(d) {
    // A delayed confirmation may arrive after the timeout has returned the draft to the tray.
    const message = d.message;
    const peer = message ? (message.sender === state.myId ? message.receiver : message.sender) : d.from;
    if (peer) workspace.recordActivity(peer, message?.time ?? Date.now());
    if (message?.sender === state.myId && message.fileKey) {
      const draft = pendingByPeer.get(message.receiver)?.find(item => item.uploaded?.fileKey === message.fileKey);
      if (draft && !draft.sending) {
        removePending(message.receiver, draft);
        renderPending();
      }
    }
    messageModule.handleIncomingRealtimeMessage(d);
    if (peer && (peer === state.current || message?.sender === state.myId)) {
      workspace.render();
    }
  }

  function handleMessagePatched(d) {
    messageModule.handleMessagePatch(d.message);
  }

  function handleMessageDeleted(d) {
    const peer = d.uid1 === state.myId ? d.uid2 : d.uid1;
    if (peer === state.current) {
      messageModule.handleMessageDeleted(d.messageId);
    }
  }

  function handleChatDeleted(d) {
    const peer = d.uid1 === state.myId ? d.uid2 : d.uid1;
    if (!peer) return;
    if (state.sessions.includes(peer)) {
      state.sessions = state.sessions.filter(item => item !== peer);
      appStateModule.persistSessions(state);
    }
    workspace.removeActivity(peer);
    delete state.unreadCount[peer];
    if (state.current === peer) backToSessions();
    else render();
    discardDraft(peer);
  }

  function handleMessagesRead(d) {
    messageModule.handleMessagesRead(d.messages || []);
  }

  function handleOnline(d) {
    state.onlineUsers = d.list || [];
    render();
  }

  function handleConnectionStateChange(nextState) {
    state.connectionState = nextState;
    updateConnectionStatusUI();
    if (nextState !== 'connected') {
      const wasBound = permanentSessionBound;
      permanentSessionBound = false;
      workspace.resetAcceptingRequests();
      if (wasBound) {
        sessionModule.closeContextMenu();
        workspace.render();
      }
    }

    if (nextState === 'replaced') {
      webrtcModule?.endCall(false);
      fileUploadModule.cancelUpload();
      document.getElementById('uploadProgress').style.display = 'none';
      document.getElementById('sessionReplacedDialog').showModal();
    }
  }

  function handleLatencyUpdate(latency) {
    state.connectionLatency = Number.isFinite(latency) ? latency : null;
    updateConnectionStatusUI();
  }

  // === WebRTC signaling handlers ===

  function handleCallRequest(d) {
    if (!webrtcModule || !webrtcUIModule) return;
    if (d.from && d.callType) {
      webrtcModule.handleIncomingCall(d.from, d.callType);
      webrtcUIModule.showIncomingCallPrompt(sessionModule.getDisplayName(d.from), d.callType);
    }
  }

  function handleCallAccept(d) {
    if (!webrtcModule) return;
    webrtcModule.handleCallAccepted(d.from);
  }

  function handleCallReject(d) {
    if (!webrtcModule) return;
    webrtcModule.handleCallRejected(d.from, d.reason);
  }

  function handleCallOffer(d) {
    if (!webrtcModule) return;
    webrtcModule.handleRemoteOffer(d.from, d.sdp);
  }

  function handleCallAnswer(d) {
    if (!webrtcModule) return;
    webrtcModule.handleRemoteAnswer(d.from, d.sdp);
  }

  function handleIceCandidateMsg(d) {
    if (!webrtcModule) return;
    webrtcModule.handleRemoteCandidate(d.from, d.candidate);
  }

  function handleRemoteCallEnd(d) {
    if (!webrtcModule) return;
    webrtcModule.handleRemoteEndCall();
  }

  function handleCallMediaState(d) {
    if (!webrtcModule) return;
    webrtcModule.handleRemoteMediaState(d.from, d.mediaType, d.reason);
  }

  function handleCallRestart(d) {
    if (!webrtcModule) return;
    webrtcModule.handleRestartRequest(d.from);
  }

  // === WebRTC UI callbacks ===

  function getCurrentCallPeerLabel() {
    const peerId = webrtcModule.getCallState().callPeerId;
    return peerId ? sessionModule.getDisplayName(peerId) : '--';
  }

  function refreshCallPeerLabel(changedPeerId) {
    const peerId = webrtcModule?.getCallState().callPeerId;
    if (peerId && (!changedPeerId || changedPeerId === peerId)) {
      webrtcUIModule?.updatePeerLabel(sessionModule.getDisplayName(peerId));
    }
  }

  function onCallStateChange(callState, callType) {
    if (callState === 'idle') {
      if (webrtcUIModule) webrtcUIModule.hideOverlay();
      if (webrtcUIModule) webrtcUIModule.hideIncomingCallPrompt();
    } else if (callState === 'calling') {
      if (webrtcUIModule) webrtcUIModule.showCallingStatus(callType, getCurrentCallPeerLabel());
    } else if (callState === 'connected') {
      if (webrtcUIModule) webrtcUIModule.showOverlay(callType, getCurrentCallPeerLabel());
    } else if (callState === 'ringing') {
      if (webrtcUIModule) webrtcUIModule.showRingingStatus(callType, getCurrentCallPeerLabel());
    }
    // Refresh chat header to update call button states
    if (sessionModule) sessionModule.updateChatHeader();
  }

  function onRemoteStream(stream) {
    if (webrtcUIModule) webrtcUIModule.setRemoteVideo(stream);
  }

  function onLocalStream(stream) {
    if (webrtcUIModule) webrtcUIModule.setLocalVideo(stream);
  }

  function onCallError(message) {
    if (webrtcUIModule) webrtcUIModule.showError(message);
    if (webrtcUIModule) webrtcUIModule.hideOverlay();
    if (webrtcUIModule) webrtcUIModule.hideIncomingCallPrompt();
    if (sessionModule) sessionModule.updateChatHeader();
  }

  function onCallNotice(message) {
    if (webrtcUIModule) webrtcUIModule.showError(message);
  }

  function onScreenShareEnded() {
    if (webrtcUIModule) {
      if (webrtcUIModule.showScreenShareEnded) webrtcUIModule.showScreenShareEnded();
      webrtcUIModule.showError('屏幕共享已停止，已切换为纯语音通话');
    }
    if (sessionModule) sessionModule.updateChatHeader();
  }

  function onRemoteScreenShareEnded() {
    if (webrtcUIModule) {
      if (webrtcUIModule.showScreenShareEnded) webrtcUIModule.showScreenShareEnded();
      webrtcUIModule.showError('对方已停止屏幕共享，语音通话仍在继续');
    }
  }

  function onMuteChange(isMuted) {
    if (webrtcUIModule) webrtcUIModule.updateMuteButton(isMuted);
  }

  function onVideoToggle(isVideoOff) {
    if (webrtcUIModule) webrtcUIModule.updateVideoButton(isVideoOff);
  }

  function onCameraSwitchAvailability(available) {
    if (webrtcUIModule) webrtcUIModule.updateCameraSwitchAvailability(available);
  }

  function onCameraSwitching(isSwitching) {
    if (webrtcUIModule) webrtcUIModule.setCameraSwitching(isSwitching);
  }

  function onCameraFacingModeChange(facingMode) {
    if (webrtcUIModule) webrtcUIModule.updateCameraFacingMode(facingMode);
  }

  function onCallStatusChange(text) {
    if (webrtcUIModule) webrtcUIModule.updateStatusText(text);
  }

  function onConnectionInfo(modeLabel, modeClass, rtt, qualityStats) {
    if (!webrtcUIModule) return;
    if (!modeLabel) {
      webrtcUIModule.hideConnectionInfo();
      return;
    }
    webrtcUIModule.updateConnectionInfo(modeLabel, modeClass, rtt, qualityStats);
  }

  sessionModule = sessionModuleFactory.createSessionModule({
    state,
    canManageSession,
    onConfirmDelete: confirmDelete,
    onRenderSessions: render,
    onPersistRemarks: function (peerId, remark) {
      appStateModule.persistRemarks(state);
      refreshCallPeerLabel(peerId);
      refreshQuoteSenderLabels();
      if (state.identityType === 'permanent' && peerId && peerId.startsWith('p_')) {
        wsModule.updateRemark(peerId, remark || null);
      }
    },
    isTurnConfigured: () => !!(webrtcModule && webrtcModule.isTurnConfigured())
  });

  const workspace = workspaceModuleFactory.createChatWorkspace({
    state,
    getDisplayName: sessionModule.getDisplayName,
    getOwnIdentity: () => uidModule.getOwnIdentity(state),
    onSelect: select,
    canManageSession,
    onOptions: sessionModule.showContextMenu,
    onCloseOptions: sessionModule.closeContextMenu,
    onSendRequest: id => wsModule.sendRequest(id),
    onAcceptRequest: acceptRequest,
    onIgnoreRequest: id => wsModule.sendIgnore(id),
    onDeleteFriend: id => wsModule.deleteFriend(id)
  });

  messageModule = messageModuleFactory.createMessageModule({
    state,
    messageStatus: MESSAGE_STATUS,
    getQuoteSenderLabel,
    onEditMessage: editOwnMessage,
    onRecallMessage: recallOwnMessage,
    onQuoteMessage: quoteMessage,
    onAddSession: addSession,
    onRenderSessions: render
  });

  wsModule = wsModuleFactory.createWsModule({
    state,
    handlers: {
      onBindResult: handleBindResult,
      onProfile: handleProfile,
      onError: handleError,
      onRequest: handleRequest,
      onFriendResult: workspace.handleFriendResult,
      onContactDeleted: peer => {
        if (webrtcModule?.getCallState().callPeerId === peer) webrtcModule.endCall(false);
        if (pendingByPeer.get(peer)?.some(item => item.sending)) fileUploadModule.cancelUpload();
        if (state.contextMenuTargetId === peer) {
          sessionModule.closeContextMenu();
          sessionModule.closeRemarkModal();
        }
        workspace.removeContact(peer);
        delete state.remarks[peer];
        appStateModule.persistRemarks(state);
        handleChatDeleted({ uid1: state.myId, uid2: peer });
      },
      onAccepted: handleAccepted,
      onHistory: handleHistory,
      onMsg: handleMsg,
      onMessagePatched: handleMessagePatched,
      onMessageDeleted: handleMessageDeleted,
      onChatDeleted: handleChatDeleted,
      onMessagesRead: handleMessagesRead,
      onOnline: handleOnline,
      onConnectionStateChange: handleConnectionStateChange,
      onLatencyUpdate: handleLatencyUpdate,
      onConversations: function (conversations) {
        // 服务端已确认会话列表同步；bindResult 中已完成恢复，此处仅作确认
        console.log('[会话列表] 服务端同步确认:', conversations && conversations.length);
      },
      onCallRequest: handleCallRequest,
      onCallAccept: handleCallAccept,
      onCallReject: handleCallReject,
      onCallEnd: handleRemoteCallEnd,
      onCallMediaState: handleCallMediaState,
      onCallRestart: handleCallRestart,
      onCallOffer: handleCallOffer,
      onCallAnswer: handleCallAnswer,
      onIceCandidate: handleIceCandidateMsg
    }
  });

  fileUploadModule = fileUploadModuleFactory.createFileUploadModule({
    state,
    wsModule,
    onUploadStart: function () {
      document.getElementById('uploadCancelBtn').disabled = false;
      const bar = document.getElementById('uploadProgress');
      const barInner = document.getElementById('uploadProgressBar');
      const barText = document.getElementById('uploadProgressText');
      if (bar) bar.style.display = 'block';
      if (barInner) barInner.style.width = '0%';
      if (barText) barText.innerText = '上传中...';
    },
    onUploadProgress: function (pct) {
      const barInner = document.getElementById('uploadProgressBar');
      const barText = document.getElementById('uploadProgressText');
      if (barInner) barInner.style.width = pct + '%';
      if (barText) barText.innerText = '上传中 ' + pct + '%';
    },
    onConfirming: function () {
      document.getElementById('uploadProgressText').innerText = '等待服务器确认…';
      document.getElementById('uploadCancelBtn').disabled = true;
    },
    onUploadComplete: function () {
      const bar = document.getElementById('uploadProgress');
      if (bar) bar.style.display = 'none';
    },
    onUploadError: function (msg) {
      const bar = document.getElementById('uploadProgress');
      if (bar) bar.style.display = 'none';
      alert('文件发送失败: ' + msg);
    }
  });

  document.getElementById('uploadCancelBtn').onclick = function () {
    fileUploadModule.cancelUpload();
    var bar = document.getElementById('uploadProgress');
    if (bar) bar.style.display = 'none';
  };

  // Initialize emoji module
  emojiModule = emojiModuleFactory.createEmojiModule({
    emojiData: emojiDataModule,
    onInsertEmoji: function (emojiChar) {
      var msgInput = document.getElementById('msgInput');
      if (!msgInput) return;
      var start = msgInput.selectionStart;
      var end = msgInput.selectionEnd;
      var val = msgInput.value;
      msgInput.value = val.substring(0, start) + emojiChar + val.substring(end);
      // Place cursor after inserted emoji
      var newPos = start + emojiChar.length;
      msgInput.selectionStart = msgInput.selectionEnd = newPos;
      msgInput.focus();
      autoResizeTextarea();
      updateSendButtonState();
    }
  });

  // Initialize WebRTC UI module
  webrtcUIModule = webrtcUIModuleFactory.createWebRTCUIModule({
    callbacks: {
      onAccept: function () {
        if (webrtcModule) webrtcModule.acceptCall();
      },
      onReject: function () {
        if (webrtcModule) webrtcModule.rejectCall('declined');
      }
    }
  });

  // Initialize WebRTC module
  webrtcModule = webrtcModuleFactory.createWebRTCModule({
    state: state,
    wsModule: wsModule,
    handlers: {
      onCallStateChange: onCallStateChange,
      onRemoteStream: onRemoteStream,
      onLocalStream: onLocalStream,
      onCallError: onCallError,
      onCallNotice: onCallNotice,
      onScreenShareEnded: onScreenShareEnded,
      onRemoteScreenShareEnded: onRemoteScreenShareEnded,
      onMuteChange: onMuteChange,
      onVideoToggle: onVideoToggle,
      onCameraSwitchAvailability: onCameraSwitchAvailability,
      onCameraSwitching: onCameraSwitching,
      onCameraFacingModeChange: onCameraFacingModeChange,
      onCallStatusChange: onCallStatusChange,
      onConnectionInfo: onConnectionInfo,
      onIncomingCall: function () {}
    }
  });

  global.copyMyId = function copyMyId() {
    uidModule.copyMyId(state);
  };
  global.closeRemarkModal = function closeRemarkModal() {
    sessionModule.closeRemarkModal();
  };
  global.confirmRemark = function confirmRemark() {
    sessionModule.confirmRemark();
  };
  global.backToSessions = backToSessions;

  global.toggleForceRelay = function (enabled) {
    if (!webrtcModule) return;
    if (!webrtcModule.setForceRelay(Boolean(enabled))) {
      if (webrtcModule.isCallActive()) {
        alert('通话中无法更改强制中继设置');
      } else {
        alert('服务端未配置可用的 TURN 服务器');
      }
    }
    if (sessionModule) sessionModule.updateChatHeader();
  };

  global.setCallQuality = function (profile) {
    if (!webrtcModule) return;
    if (!webrtcModule.setQualityProfile(profile)) {
      alert('通话中无法更改质量设置');
    }
    if (sessionModule) sessionModule.updateChatHeader();
  };

  global.setAudioProcessing = function (setting, enabled) {
    if (!webrtcModule) return;
    if (!webrtcModule.setAudioProcessing(setting, Boolean(enabled))) {
      alert('通话中无法更改麦克风处理设置');
    }
  };

  global.startAudioCall = function () {
    if (!webrtcModule || !canWriteChat(state.current)) return;
    if (webrtcModule.isCallActive()) {
      alert('当前正在通话中，请先挂断');
      return;
    }
    webrtcModule.startCall('audio');
  };

  global.startVideoCall = function () {
    if (!webrtcModule || !canWriteChat(state.current)) return;
    if (webrtcModule.isCallActive()) {
      alert('当前正在通话中，请先挂断');
      return;
    }
    webrtcModule.startCall('video');
  };

  global.startScreenShare = function () {
    if (!webrtcModule || !canWriteChat(state.current)) return;
    if (webrtcModule.isCallActive()) {
      alert('当前正在通话中，请先挂断');
      return;
    }
    webrtcModule.startCall('screen');
  };

  let updateSendButtonState;
  let autoResizeTextarea;
  let editingMessageId = null;
  let quotedMessage = null;

  function getQuoteSenderLabel(sender) {
    if (!sender) return '';
    if (state.identityType === 'permanent') {
      return sender === state.myId ? uidModule.getOwnIdentity(state).label : sessionModule.getDisplayName(sender);
    }
    return sender === state.myId ? '你' : sender.slice(0, 8);
  }

  function refreshQuoteSenderLabels() {
    if (state.identityType !== 'permanent') return;
    messageModule.refreshQuoteSenderLabels();
    updateQuotePreviewSender(document.getElementById('quotePreviewBar'));
  }

  function updateQuotePreviewSender(bar) {
    if (!bar || !quotedMessage) return;
    const sender = bar.querySelector('.quote-preview-sender');
    sender.textContent = sender.title = getQuoteSenderLabel(quotedMessage.sender);
  }

  function clearQuoteState() {
    quotedMessage = null;
    var bar = document.getElementById('quotePreviewBar');
    if (bar) bar.style.display = 'none';
  }

  function quoteMessage(message) {
    if (!canWriteChat(state.current) || !message || message.status !== MESSAGE_STATUS.NORMAL) return;
    quotedMessage = {
      id: message.id,
      sender: message.sender,
      content: message.content,
      msgType: message.msgType
    };
    renderQuotePreview();
    document.getElementById('msgInput').focus();
  }

  function renderQuotePreview() {
    if (!quotedMessage) return;
    var bar = document.getElementById('quotePreviewBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'quotePreviewBar';
      bar.className = 'quote-preview-bar';
      bar.style.display = 'none';
      var inputBar = document.querySelector('.input-bar');
      inputBar.parentNode.insertBefore(bar, inputBar);
    }
    var contentText = quotedMessage.msgType === 'image' ? '[图片]' : quotedMessage.msgType === 'file' ? '[文件]' : quotedMessage.content;
    if (contentText && contentText.length > 50) contentText = contentText.slice(0, 50) + '...';
    bar.innerHTML =
      '<div class="quote-preview-left">' +
        '<i class="fa-solid fa-quote-left"></i>' +
        '<span class="quote-preview-sender"></span>' +
        '<span class="quote-preview-content"></span>' +
      '</div>' +
      '<button class="quote-preview-close" title="取消引用"><i class="fa-solid fa-xmark"></i></button>';
    updateQuotePreviewSender(bar);
    bar.querySelector('.quote-preview-content').textContent = contentText || '';
    bar.style.display = 'flex';
    bar.querySelector('.quote-preview-close').onclick = clearQuoteState;
  }

  window.onload = async () => {
    updateConnectionStatusUI();
    try {
      await accountModule.initialize(state);
    } catch (err) {
      alert('永久账号初始化失败，将切换为游客模式。');
      localStorage.setItem('chatIdentityMode', 'guest');
      state.identityType = 'guest';
    }
    uidModule.initID(state, () => uidModule.updateUIDDisplay(state));
    workspace.restoreGuestActivity();
    uidModule.startUIDStatusUpdater(state, () => {
      if (state.uidStatus === 'expired') workspace.clearGuestActivity();
      uidModule.updateUIDDisplay(state);
    });
    workspace.enable();
    const identityLabel = document.getElementById('identityLabel');
    if (identityLabel) identityLabel.textContent = state.identityType === 'permanent' ? '我的永久账号 ID' : '我的游客 ID（24H 有效期）';
    updatePermanentProfileUI();
    const switchIdentityModeBtn = document.getElementById('switchIdentityModeBtn');
    if (switchIdentityModeBtn) {
      switchIdentityModeBtn.innerHTML = state.identityType === 'permanent'
        ? '<i class="fa-solid fa-user-clock"></i> 切换到游客模式'
        : '<i class="fa-solid fa-key"></i> 切换到永久账号';
      switchIdentityModeBtn.onclick = () => {
        hideCredentialExportHint();
        accountModule.switchMode(state);
      };
    }
    // 刚点击“创建新账号”时提醒导出凭据
    if (state.identityType === 'permanent' && typeof accountModule.consumeCredentialExportPending === 'function' && accountModule.consumeCredentialExportPending()) {
      workspace.showView('profile');
      showCredentialExportHint();
    }
    const replacedDialog = document.getElementById('sessionReplacedDialog');
    replacedDialog.addEventListener('cancel', event => event.preventDefault());
    document.getElementById('resumeSessionBtn').onclick = () => {
      replacedDialog.close();
      wsModule.connect();
    };
    wsModule.connect();
    render();

    document.getElementById('sendRequestBtn').onclick = workspace.submitRequest;
    document.getElementById('addChatFriend').onclick = () => workspace.openRequest(state.current);
    document.getElementById('exportAccountBtn').onclick = async () => {
      if (state.identityType !== 'permanent') return alert('游客模式没有永久账号凭据');
      try {
        await accountModule.exportCredential();
        hideCredentialExportHint();
      } catch (err) { alert('导出凭据失败'); }
    };
    document.getElementById('importAccountBtn').onclick = () => document.getElementById('accountCredentialInput').click();
    document.getElementById('accountCredentialInput').onchange = async event => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      try { await accountModule.importCredential(file); } catch (err) { alert('导入凭据失败，请选择有效的账号文件'); }
      event.target.value = '';
    };
    const nicknameDialog = document.getElementById('accountDisplayNameDialog');
    const nicknameInput = document.getElementById('accountDisplayNameInput');
    const nicknameError = document.getElementById('accountDisplayNameError');
    const saveNickname = document.getElementById('saveAccountDisplayNameBtn');
    const cancelNickname = document.getElementById('cancelAccountDisplayNameBtn');
    document.getElementById('editAccountDisplayNameBtn').onclick = () => {
      nicknameInput.value = state.accountDisplayName || '';
      nicknameError.hidden = true;
      nicknameError.textContent = '';
      nicknameDialog.showModal();
    };
    cancelNickname.onclick = () => nicknameDialog.close();
    nicknameDialog.addEventListener('cancel', event => {
      if (saveNickname.disabled) event.preventDefault();
    });
    document.getElementById('accountDisplayNameForm').onsubmit = async event => {
      event.preventDefault();
      if (saveNickname.disabled) return;
      saveNickname.disabled = cancelNickname.disabled = nicknameInput.readOnly = true;
      nicknameError.hidden = true;
      try {
        await accountModule.saveProfile(state, nicknameInput.value);
        updatePermanentProfileUI();
        render();
        nicknameDialog.close();
      } catch (err) {
        nicknameError.hidden = false;
        nicknameError.textContent = err.message || '昵称保存失败';
      } finally {
        saveNickname.disabled = cancelNickname.disabled = nicknameInput.readOnly = false;
        if (nicknameDialog.open) nicknameInput.focus();
      }
    };
    document.getElementById('toggleAccountDisplayModeBtn').onclick = () => {
      state.accountDisplayMode = state.accountDisplayMode === 'nickname' ? 'id' : 'nickname';
      localStorage.setItem('chatAccountDisplayMode', state.accountDisplayMode);
      updatePermanentProfileUI();
      refreshCallPeerLabel();
      render();
    };

    // Wire call overlay control buttons
    var callMuteBtn = document.getElementById('callMuteBtn');
    var callVideoBtn = document.getElementById('callVideoBtn');
    var callCameraSwitchBtn = document.getElementById('callCameraSwitchBtn');
    var callAudioOutputBtn = document.getElementById('callAudioOutputBtn');
    var callMinimizeBtn = document.getElementById('callMinimizeBtn');
    var callRestoreBtn = document.getElementById('callRestoreBtn');
    var callFocusBtn = document.getElementById('callFocusBtn');
    var callPictureInPictureBtn = document.getElementById('callPictureInPictureBtn');
    var callFocusExitBtn = document.getElementById('callFocusExitBtn');
    var callEndBtn = document.getElementById('callEndBtn');

    if (callMuteBtn) callMuteBtn.onclick = function () { if (webrtcModule) webrtcModule.toggleMute(); };
    if (callVideoBtn) callVideoBtn.onclick = function () { if (webrtcModule) webrtcModule.toggleVideo(); };
    if (callCameraSwitchBtn) callCameraSwitchBtn.onclick = function () {
      if (!webrtcModule) return;
      webrtcModule.switchCamera().catch(function (err) {
        alert(err && err.message ? err.message : '摄像头切换失败');
      });
    };
    if (callAudioOutputBtn) callAudioOutputBtn.onclick = function (event) {
      if (!webrtcUIModule) return;
      event.stopPropagation();
      webrtcUIModule.toggleAudioOutputMenu();
    };
    document.addEventListener('click', function (event) {
      var control = document.getElementById('callAudioOutputControl');
      if (webrtcUIModule && control && !control.contains(event.target)) {
        webrtcUIModule.hideAudioOutputMenu();
      }
    });
    if (callMinimizeBtn) callMinimizeBtn.onclick = function () { if (webrtcUIModule) webrtcUIModule.minimizeCallWindow(); };
    if (callRestoreBtn) callRestoreBtn.onclick = function () { if (webrtcUIModule) webrtcUIModule.restoreCallWindow(); };
    if (callFocusBtn) callFocusBtn.onclick = function () { if (webrtcUIModule) webrtcUIModule.focusCallVideo(); };
    if (callPictureInPictureBtn) callPictureInPictureBtn.onclick = function () {
      if (webrtcUIModule) webrtcUIModule.togglePictureInPicture();
    };
    if (callFocusExitBtn) callFocusExitBtn.onclick = function () { if (webrtcUIModule) webrtcUIModule.restoreCallWindow(); };
    if (callEndBtn) callEndBtn.onclick = function () { if (webrtcModule) webrtcModule.endCall(true); };

    const msgInput = document.getElementById('msgInput');
    const sendBtn = document.querySelector('.send');
    sendBtn.onclick = send;

    let isComposing = false;
    msgInput.addEventListener('compositionstart', () => { isComposing = true; });
    msgInput.addEventListener('compositionend', () => { isComposing = false; });

    autoResizeTextarea = () => {
      const style = getComputedStyle(msgInput);
      const lineHeight = parseFloat(style.lineHeight);
      const paddingTop = parseFloat(style.paddingTop);
      const paddingBottom = parseFloat(style.paddingBottom);
      const borderTop = parseFloat(style.borderTopWidth);
      const borderBottom = parseFloat(style.borderBottomWidth);
      const maxH = lineHeight * 3 + paddingTop + paddingBottom + borderTop + borderBottom;

      msgInput.style.height = 'auto';
      msgInput.style.height = Math.min(msgInput.scrollHeight, maxH) + 'px';
      msgInput.style.overflowY = msgInput.scrollHeight > maxH ? 'auto' : 'hidden';
    };

    updateSendButtonState = () => {
      const hasContent = msgInput.value.trim().length > 0;
      const hasFiles = editingMessageId === null && pendingByPeer.has(state.current);
      sendBtn.disabled = (!hasContent && !hasFiles) || (hasFiles && sendingAttachments);
      sendBtn.title = hasFiles && sendingAttachments ? '正在上传附件' : (sendBtn.disabled ? '不能发送空消息' : '发送');
    };

    const insertNewline = () => {
      const start = msgInput.selectionStart;
      const end = msgInput.selectionEnd;
      const val = msgInput.value;
      msgInput.value = val.substring(0, start) + '\n' + val.substring(end);
      msgInput.selectionStart = msgInput.selectionEnd = start + 1;
      autoResizeTextarea();
      updateSendButtonState();
    };

    // 触摸为主要输入方式的设备（手机/平板）返回 true。
    // 优先用 pointer: coarse；旧浏览器回退到 touch 事件检测。
    // 桌面浏览器无论怎么缩放窗口，pointer 都是 fine，Enter 始终直接发送。
    const isTouchPrimaryInput = () => {
      if (typeof window.matchMedia === 'function') {
        return window.matchMedia('(pointer: coarse)').matches;
      }
      return 'ontouchstart' in window || (navigator.maxTouchPoints || 0) > 0;
    };

    msgInput.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (quotedMessage !== null) {
          e.preventDefault();
          clearQuoteState();
          return;
        }
        if (editingMessageId !== null) {
          e.preventDefault();
          editingMessageId = null;
          msgInput.value = '';
          msgInput.style.height = '';
          autoResizeTextarea();
          updateSendButtonState();
          return;
        }
      }

      if (e.key !== 'Enter') return;
      if (isComposing) return;

      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        insertNewline();
        return;
      }

      // 触摸输入设备（手机/平板）：Enter 仅换行，不发送。
      // 用输入方式而非窗口宽度判断，桌面浏览器缩放窗口不会改变 Enter 行为。
      if (isTouchPrimaryInput()) {
        e.preventDefault();
        insertNewline();
        return;
      }

      // 桌面端：Enter 发送
      e.preventDefault();
      if (!sendBtn.disabled) send();
    });

    msgInput.addEventListener('paste', () => {
      setTimeout(() => {
        msgInput.selectionStart = msgInput.selectionEnd = msgInput.value.length;
        autoResizeTextarea();
        updateSendButtonState();
      }, 0);
    });

    msgInput.addEventListener('input', () => {
      autoResizeTextarea();
      updateSendButtonState();
    });

    updateSendButtonState();

    document.getElementById('emojiBtn').onclick = function (e) {
      e.stopPropagation();
      emojiModule.show(document.getElementById('emojiBtn'));
    };

    document.getElementById('imageBtn').onclick = function () {
      document.getElementById('fileInput').click();
    };

    document.getElementById('fileBtn').onclick = function () {
      document.getElementById('docInput').click();
    };

    function sendSelectedFiles(files) {
      const items = stageFiles(files);
      void sendAttachments(state.current, items);
    }

    for (const id of ['fileInput', 'docInput']) {
      document.getElementById(id).onchange = function () {
        sendSelectedFiles(this.files);
        this.value = '';
      };
    }

    msgInput.addEventListener('paste', e => {
      const clipboard = e.clipboardData;
      if (!clipboard) return;
      const files = Array.from(clipboard.files);
      if (!files.length) {
        for (const item of clipboard.items) {
          const file = item.kind === 'file' && item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (!files.length) return;
      e.preventDefault();
      stageFiles(files);
    });

    const msgBox = document.getElementById('msgBox');
    msgBox.addEventListener('dragover', e => e.preventDefault());
    msgBox.addEventListener('drop', e => {
      e.preventDefault();
      sendSelectedFiles(e.dataTransfer.files);
    });

    var lightbox = document.getElementById('lightbox');
    if (lightbox) {
      lightbox.onclick = function (e) {
        if (e.target === lightbox || e.target.className === 'lightbox-close') {
          lightbox.style.display = 'none';
          document.getElementById('lightboxImg').src = '';
        }
      };
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var lb = document.getElementById('lightbox');
        if (lb && lb.style.display !== 'none') {
          lb.style.display = 'none';
          document.getElementById('lightboxImg').src = '';
        }
      }
    });
  };
})(window);
