import { createAttachmentService, CLEANUP_INTERVAL } from './src/services/attachment-service.js';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';

import { PORT, PUBLIC_DIR, MAX_FILE_SIZE, UPLOAD_URL_EXPIRY } from './src/config/constants.js';
import { getIceServers, hasTurnServers } from './src/config/webrtc-config.js';
import { createUIDService } from './src/services/uid-service.js';
import { createSessionDBService } from './src/services/session-db-service.js';
import { createStorageService } from './src/services/storage-service.js';
import { createAccountService } from './src/services/account-service.js';
import { createAdminService } from './src/services/admin-service.js';
import { createConnectionHandler, type ClientInfo } from './src/ws/connection-handler.js';

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });
app.use(express.json());

// 向前端注入服务端配置
// 注意：必须禁用缓存，否则浏览器可能使用旧的 TURN 配置
// 导致 RTCPeerConnection 仍然携带已删除的 TURN 服务器
app.get('/js/config.js', (_req, res) => {
  const iceServers = getIceServers();
  res.type('application/javascript');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.send(
    `window.__CHAT_CONFIG__ = {` +
    `  maxFileSize: ${MAX_FILE_SIZE},` +
    `  webrtc: { iceServers: ${JSON.stringify(iceServers)}, turnConfigured: ${hasTurnServers()} }` +
    `};`
  );
});

app.get('/', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.get('/admin', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});

app.use(express.static(PUBLIC_DIR));

const clients = new Map<string, ClientInfo>();
const uidService = createUIDService();
const dbService = createSessionDBService();
const storageService = createStorageService();
const accountService = createAccountService();
const attachments = createAttachmentService(storageService);
const adminService = createAdminService({ clients, broadcastOnline, uidService, dbService, storageService, attachments });

dbService.cleanupOrphanedDBFiles();

function getClientIp(req: express.Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  return (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim() || req.socket.remoteAddress || '';
}

app.get('/api/download', async (req, res) => {
  const { key: fileKey, name: fileName } = req.query;

  if (!fileKey || typeof fileKey !== 'string') {
    res.status(400).json({ error: '缺少文件标识' });
    return;
  }

  const attachment = attachments.get(fileKey);
  let ttl = UPLOAD_URL_EXPIRY;
  res.setHeader('Cache-Control', 'private, no-store');
  if (attachment) {
    if (attachment.state === 'pending') { res.sendStatus(404); return; }
    if (attachment.expires_at !== null) ttl = Math.min(ttl, Math.floor((attachment.expires_at - Date.now()) / 1000));
    if (attachment.state !== 'active' || ttl < 1) { res.status(410).json({ error: '附件已失效' }); return; }
  }
  if (!storageService.isConfigured()) {
    res.status(503).json({ error: '对象存储未配置' });
    return;
  }

  try {
    const safeName = typeof fileName === 'string' && fileName
      ? fileName
      : fileKey.split('/').pop() || 'download';
    const presignedUrl = await storageService.generateDownloadUrl(fileKey, attachment?.name || safeName, ttl, !!attachment && req.query.preview === '1');
    const latest = attachments.get(fileKey);
    if (latest && latest.state !== 'active') { res.sendStatus(410); return; }
    res.redirect(307, presignedUrl);
  } catch (err) {
    console.error('[下载签名] 失败:', (err as Error).message);
    res.status(500).json({ error: '生成下载链接失败' });
  }
});

app.post('/api/account/challenge', (req, res) => {
  const publicKey = typeof req.body?.publicKey === 'string' ? req.body.publicKey : '';
  if (!/^[A-Za-z0-9_-]{80,1200}$/.test(publicKey)) {
    res.status(400).json({ error: '公钥格式无效' });
    return;
  }
  const result = accountService.createChallenge(publicKey, getClientIp(req));
  if (!result) {
    res.status(429).json({ error: '请求过于频繁，请稍后再试' });
    return;
  }
  res.json(result);
});

app.post('/api/account/verify', (req, res) => {
  const publicKey = typeof req.body?.publicKey === 'string' ? req.body.publicKey : '';
  const challengeId = typeof req.body?.challengeId === 'string' ? req.body.challengeId : '';
  const signature = typeof req.body?.signature === 'string' ? req.body.signature : '';
  if (!/^[A-Za-z0-9_-]{80,1200}$/.test(publicKey)) {
    res.status(400).json({ error: '公钥格式无效' });
    return;
  }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(challengeId)) {
    res.status(400).json({ error: 'challengeId 格式无效' });
    return;
  }
  if (!/^[A-Za-z0-9_-]{40,200}$/.test(signature)) {
    res.status(400).json({ error: '签名格式无效' });
    return;
  }
  const result = accountService.verifyChallenge(publicKey, challengeId, signature, getClientIp(req));
  if (!result) {
    res.status(401).json({ error: '账号签名验证失败或请求过于频繁' });
    return;
  }
  // 新建或已有账号登录都会更新账号表，通知管理端刷新
  adminService.notifyAdmins('accounts');
  res.json({ success: true, ...result });
});

app.post('/api/account/profile', (req, res) => {
  const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId : '';
  const authToken = typeof req.body?.authToken === 'string' ? req.body.authToken : '';
  if (!/^p_[a-f0-9]{24}$/.test(accountId) || !authToken || accountService.getSessionAccountId(authToken) !== accountId) {
    res.status(401).json({ error: '永久账号认证已失效' });
    return;
  }

  if (req.body?.displayName !== undefined) {
    const displayName = req.body.displayName === null ? null : String(req.body.displayName).trim();
    if (displayName !== null && (displayName.length < 1 || displayName.length > 20)) {
      res.status(400).json({ error: '昵称长度必须为 1-20 个字符' });
      return;
    }
    if (!accountService.updateDisplayName(accountId, displayName)) {
      res.status(404).json({ error: '账号不存在' });
      return;
    }
    const updatedProfile = accountService.getAccount(accountId);
    if (updatedProfile) {
      for (const client of clients.values()) {
        if (client.identityType === 'permanent' && client.ws.readyState === WebSocket.OPEN) {
          client.ws.send(JSON.stringify({ type: 'profile', profile: updatedProfile }));
        }
      }
      adminService.notifyAdmins('accounts');
    }
  }

  const profile = accountService.getAccount(accountId);
  if (!profile) {
    res.status(404).json({ error: '账号不存在' });
    return;
  }
  res.json(profile);
});

app.post('/api/upload/presign', async (req, res) => {
  try {
    if (!storageService.isConfigured()) {
      res.status(503).json({ error: '对象存储未配置，请检查 .env 文件中的 R2 凭据' });
      return;
    }

    const { fileName, contentType, fileSize, uid, authToken, to } = req.body;
    if (typeof uid !== 'string' || !uid) {
      res.status(400).json({ error: '缺少上传者身份，请刷新页面后重试' });
      return;
    }
    const isPermanent = uid.startsWith('p_');
    const authorized = isPermanent
      ? typeof authToken === 'string' && accountService.verifySession(authToken, uid)
      : !uidService.isUIDExpired(uid);
    if (!authorized) {
      res.status(401).json({ error: '上传身份已失效，请重新连接后重试' });
      return;
    }
    if (typeof to !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(to) || to.startsWith('p_') !== isPermanent) {
      res.status(400).json({ error: '缺少有效的目标会话，请刷新后重试' });
      return;
    }
    if (isPermanent && !accountService.areFriends(uid, to)) {
      res.status(403).json({ error: '请先添加对方为好友' });
      return;
    }
    if (typeof fileName !== 'string' || !fileName || typeof contentType !== 'string' || !contentType) {
      res.status(400).json({ error: '缺少 fileName 或 contentType' });
      return;
    }

    if (fileSize && fileSize > MAX_FILE_SIZE) {
      const limitMB = (MAX_FILE_SIZE / 1048576).toFixed(0);
      const fileMB = (fileSize / 1048576).toFixed(2);
      res.status(413).json({ error: `文件大小 ${fileMB}MB 超出限制 ${limitMB}MB` });
      return;
    }

    // 仅拒绝空类型和 HTML 注入风险类型，其余全部放行
    if (!contentType || contentType.includes('text/html')) {
      res.status(400).json({ error: `不支持的文件类型: ${contentType || '未知'}` });
      return;
    }

    console.log(`[上传预签名] 请求: fileName=${fileName} contentType=${contentType}`);
    const result = await storageService.generateUploadUrl(isPermanent ? 'account-chats' : 'guest-chats', fileName, contentType);
    if (isPermanent && !accountService.areFriends(uid, to)) {
      res.status(403).json({ error: '好友关系已解除' });
      return;
    }
    attachments.register(result.fileKey, fileName, uid, to);
    res.json(result);
  } catch (err) {
    const message = (err as Error).message || String(err);
    console.error('[上传预签名] 失败:', message);
    res.status(500).json({ error: `生成上传凭证失败: ${message}` });
  }
});

function adminUnavailable(res: express.Response): boolean {
  if (!adminService.isConfigured()) {
    res.status(503).json({ error: '管理员面板未配置，请设置 ADMIN_SECRET' });
    return true;
  }
  return false;
}

function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction): void {
  if (adminUnavailable(res)) return;
  const auth = typeof req.headers['authorization'] === 'string' ? req.headers['authorization'] : '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!adminService.verifyToken(token)) {
    res.status(401).json({ error: '管理员认证已失效，请重新登录' });
    return;
  }
  next();
}

function parsePaging(req: express.Request): { page: number; size: number } {
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = Math.min(100, Math.max(1, Number(req.query.size) || 20));
  return { page, size };
}

app.post('/api/admin/login', (req, res) => {
  if (adminUnavailable(res)) return;
  const secret = typeof req.body?.secret === 'string' ? req.body.secret : '';
  const ip = getClientIp(req);
  const result = adminService.login(secret, ip);
  if (!result) {
    res.status(401).json({ error: '密钥错误或请求过于频繁' });
    return;
  }
  res.json(result);
});

app.get('/api/admin/accounts', requireAdmin, (req, res) => {
  const { page, size } = parsePaging(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 64) : '';
  const status = typeof req.query.status === 'string' && ['all', 'active', 'disabled'].includes(req.query.status) ? req.query.status : 'all';
  res.json(adminService.listAccounts({ page, size, q, status }));
});

app.get('/api/admin/accounts/:id', requireAdmin, (req, res) => {
  const detail = adminService.getAccountDetail(String(req.params.id));
  if (!detail.account) {
    res.status(404).json({ error: '账号不存在' });
    return;
  }
  res.json(detail);
});

app.post('/api/admin/accounts/:id/display-name', requireAdmin, (req, res) => {
  const accountId = String(req.params.id);
  const displayName = req.body?.displayName === undefined || req.body?.displayName === null ? null : String(req.body.displayName).trim();
  if (displayName !== null && (displayName.length < 1 || displayName.length > 20)) {
    res.status(400).json({ error: '昵称长度必须为 1-20 个字符' });
    return;
  }
  if (!adminService.setDisplayName(accountId, displayName)) {
    res.status(404).json({ error: '账号不存在' });
    return;
  }
  const profile = accountService.getAccount(accountId);
  if (profile) {
    for (const client of clients.values()) {
      if (client.identityType === 'permanent' && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(JSON.stringify({ type: 'profile', profile }));
      }
    }
  }
  adminService.logAction(getClientIp(req), 'account.set_alias', accountId, { displayName });
  res.json({ success: true });
});

app.post('/api/admin/accounts/:id/disable', requireAdmin, (req, res) => {
  const accountId = String(req.params.id);
  if (!adminService.setDisabled(accountId, true)) {
    res.status(404).json({ error: '账号不存在' });
    return;
  }
  adminService.logAction(getClientIp(req), 'account.disable', accountId);
  res.json({ success: true });
});

app.post('/api/admin/accounts/:id/enable', requireAdmin, (req, res) => {
  const accountId = String(req.params.id);
  if (!adminService.setDisabled(accountId, false)) {
    res.status(404).json({ error: '账号不存在' });
    return;
  }
  adminService.logAction(getClientIp(req), 'account.enable', accountId);
  res.json({ success: true });
});

app.post('/api/admin/accounts/:id/revoke-sessions', requireAdmin, (req, res) => {
  const accountId = String(req.params.id);
  const tokenHash = typeof req.body?.tokenHash === 'string' ? req.body.tokenHash : undefined;
  const changes = adminService.revokeSessions(accountId, tokenHash);
  adminService.logAction(getClientIp(req), 'account.revoke_sessions', accountId, { changes });
  res.json({ success: true, changes });
});

app.delete('/api/admin/accounts/:id', requireAdmin, async (req, res) => {
  const accountId = String(req.params.id);
  const result = await adminService.deleteAccount(accountId);
  if (!result) {
    res.status(404).json({ error: '账号不存在' });
    return;
  }
  adminService.logAction(getClientIp(req), 'account.delete', accountId, result);
  res.json({ success: true, ...result });
});

app.get('/api/admin/chats', requireAdmin, (req, res) => {
  const { page, size } = parsePaging(req);
  const type = req.query.type === 'account' ? 'account' : 'guest';
  res.json(adminService.listChatDBs({ type, page, size }));
});

app.get('/api/admin/chats/messages', requireAdmin, (req, res) => {
  const uid1 = typeof req.query.uid1 === 'string' ? req.query.uid1 : '';
  const uid2 = typeof req.query.uid2 === 'string' ? req.query.uid2 : '';
  if (!uid1 || !uid2) {
    res.status(400).json({ error: '缺少 uid1 或 uid2' });
    return;
  }
  const { page, size } = parsePaging(req);
  adminService.logAction(getClientIp(req), 'messages.view', `${uid1},${uid2}`, { page });
  res.json(adminService.getMessages(uid1, uid2, page, size));
});

app.delete('/api/admin/chats/message', requireAdmin, async (req, res) => {
  const uid1 = typeof req.body?.uid1 === 'string' ? req.body.uid1 : '';
  const uid2 = typeof req.body?.uid2 === 'string' ? req.body.uid2 : '';
  const messageId = Number(req.body?.messageId);
  if (!uid1 || !uid2 || !Number.isInteger(messageId) || messageId <= 0) {
    res.status(400).json({ error: '参数无效' });
    return;
  }
  const ok = await adminService.deleteMessage(uid1, uid2, messageId, getClientIp(req));
  if (!ok) {
    res.status(404).json({ error: '消息不存在' });
    return;
  }
  res.json({ success: true });
});

app.delete('/api/admin/chats/:uid1/:uid2', requireAdmin, async (req, res) => {
  const result = await adminService.deleteChatDB(String(req.params.uid1), String(req.params.uid2), getClientIp(req));
  if (!result) {
    res.status(404).json({ error: '会话不存在' });
    return;
  }
  res.json({ success: true, ...result });
});

app.post('/api/admin/cleanup/run', requireAdmin, (req, res) => {
  adminService.runGuestCleanup(getClientIp(req));
  res.json({ success: true });
});

app.get('/api/admin/uids', requireAdmin, (_req, res) => {
  res.json({ list: adminService.listGuestUIDs() });
});

app.post('/api/admin/uids/:uid/expire', requireAdmin, (req, res) => {
  if (!adminService.expireGuestUID(String(req.params.uid), getClientIp(req))) {
    res.status(404).json({ error: 'UID 不存在' });
    return;
  }
  res.json({ success: true });
});

app.get('/api/admin/online', requireAdmin, (_req, res) => {
  res.json({ list: adminService.getOnlineClients() });
});

app.get('/api/admin/stats', requireAdmin, (_req, res) => {
  res.json(adminService.getStats());
});

app.get('/api/admin/logs', requireAdmin, (req, res) => {
  const { page, size } = parsePaging(req);
  res.json(adminService.getLogs(page, size));
});

function broadcastOnline(): void {
  const onlineList = Array.from(clients.keys());

  const data = JSON.stringify({
    type: 'online',
    list: onlineList
  });

  clients.forEach(clientInfo => {
    if (clientInfo.ws.readyState === WebSocket.OPEN) {
      clientInfo.ws.send(data);
    }
  });
}

wss.on('connection', createConnectionHandler({
  clients,
  broadcastOnline,
  uidService,
  dbService,
  storageService,
  attachments,
  accountService,
  sweepAttachments,
  adminRegister: (token, ws) => adminService.registerAdminSocket(token, ws),
  adminNotify: topic => adminService.notifyAdmins(topic)
}));

function sweepAttachments() {
  for (const { first, second } of accountService.pendingChatDeletes()) {
    try {
      // 已登记的附件先失效，不依赖旧聊天库能否读取。
      attachments.enqueueChatDelete(first, second);
      dbService.purgeFriendChat(first, second, attachments.enqueueLegacyDeletes);
      accountService.finishChatDelete(first, second);
    } catch (error) {
      console.error('[好友聊天清理] 稍后重试', error);
    }
  }
  void attachments.sweep().catch(error => console.error('[附件清理]', error));
}
sweepAttachments();
const attachmentTimer = setInterval(sweepAttachments, CLEANUP_INTERVAL);
const cleanupTimer = setInterval(() => {
  uidService.cleanupExpiredUIDs((uid) => {
    dbService.deleteAllSessionDBsForUID(uid);
    adminService.notifyAdmins('uids');
    adminService.notifyAdmins('chats');
  });
}, 1 * 60 * 1000);

server.listen(PORT, () => {
  console.log(`运行在 http://localhost:${PORT}`);
  console.log(`[存储配置] provider=${process.env.STORAGE_PROVIDER || '未设置'}`);
  console.log(`[存储配置] endpoint=${process.env.STORAGE_ENDPOINT || '未设置'}`);
  console.log(`[存储配置] bucket=${process.env.STORAGE_BUCKET || '未设置'}`);
  console.log(`[存储配置] 状态=${storageService.isConfigured() ? '已就绪' : '未配置（文件传输不可用）'}`);

  const iceServers = getIceServers();
  const hasTurn = hasTurnServers();
  console.log(`[WebRTC] STUN 服务器: ${iceServers.filter(s => !('username' in s)).length} 个`);
  console.log(`[WebRTC] TURN 服务器: ${hasTurn ? '已配置' : '未配置（仅 STUN 直连）'}`);
});

let closed = false;
function closeResources(): void {
  if (closed) return;
  closed = true;
  clearInterval(cleanupTimer);
  clearInterval(attachmentTimer);
  dbService.closeAllSessionDBs();
  accountService.close();
  adminService.close();
  attachments.close();
}

process.on('exit', () => {
  closeResources();
});

process.on('SIGINT', () => {
  console.log('\n[关闭] 收到中断信号，正在关闭数据库连接...');
  closeResources();
  process.exit(0);
});
