import type { AttachmentService } from './attachment-service.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { WebSocket } from 'ws';
import {
  ADMIN_DB_DIR,
  ADMIN_SECRET,
  ADMIN_TOKEN_TTL,
  GUEST_CHAT_DB_DIR,
  ACCOUNT_CHAT_DB_DIR,
  ACCOUNT_DB_DIR,
  SESSION_DB_DIR
} from '../config/constants.js';
import type { SessionDBService, MessagePayload } from './session-db-service.js';
import type { StorageService } from './storage-service.js';
import type { UIDService } from './uid-service.js';
import type { ClientInfo } from '../ws/connection-handler.js';

const LOGIN_RATE_LIMIT_WINDOW = 60 * 1000;
const LOGIN_RATE_LIMIT_MAX = 10;
const LOGIN_FAILURE_WINDOW = 15 * 60 * 1000;
const LOGIN_FAILURE_MAX = 5;

interface TokenRecord {
  expiresAt: number;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

interface FailureEntry {
  count: number;
  resetAt: number;
}

export interface AdminLogEntry {
  id: number;
  time: number;
  ip: string;
  action: string;
  target: string | null;
  detail: string | null;
}

export interface AdminAccountRow {
  id: string;
  displayName: string | null;
  disabled: boolean;
  createdAt: number;
  lastLoginAt: number;
  sessionCount: number;
}

export interface AdminSessionRow {
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
}

export interface ChatFileRow {
  file: string;
  uid1: string;
  uid2: string;
  size: number;
  mtime: number;
  count: number | null;
}

export interface AdminServiceDeps {
  clients: Map<string, ClientInfo>;
  broadcastOnline: () => void;
  uidService: UIDService;
  dbService: SessionDBService;
  storageService: StorageService;
  attachments: AttachmentService;
}

export type AdminRefreshTopic = 'accounts' | 'chats' | 'uids' | 'monitor' | 'logs';

export interface AdminService {
  isConfigured(): boolean;
  login(secret: string, ip: string): { token: string; expiresAt: number } | null;
  verifyToken(token: string): boolean;
  logAction(ip: string, action: string, target: string | null, detail?: unknown): void;
  getLogs(page: number, size: number): { logs: AdminLogEntry[]; total: number };
  listAccounts(options: { page: number; size: number; q: string; status: string }): { accounts: AdminAccountRow[]; total: number };
  getAccountDetail(accountId: string): {
    account: { id: string; displayName: string | null; disabled: boolean; createdAt: number; lastLoginAt: number; publicKey: string } | null;
    sessions: AdminSessionRow[];
    conversations: { peerId: string; remark: string | null; lastMessageTime: number | null; createdAt: number }[];
    chatFiles: ChatFileRow[];
  };
  setDisplayName(accountId: string, displayName: string | null): boolean;
  setDisabled(accountId: string, disabled: boolean): boolean;
  revokeSessions(accountId: string, tokenHash?: string): number;
  deleteAccount(accountId: string): Promise<{ deletedChats: number; deletedFiles: number } | null>;
  listChatDBs(options: { type: 'guest' | 'account'; page: number; size: number }): { list: ChatFileRow[]; total: number };
  getMessages(uid1: string, uid2: string, page: number, size: number): { messages: MessagePayload[]; total: number };
  deleteMessage(uid1: string, uid2: string, messageId: number, ip: string): Promise<boolean>;
  deleteChatDB(uid1: string, uid2: string, ip: string): Promise<{ deletedFiles: number } | null>;
  runGuestCleanup(ip: string): void;
  listGuestUIDs(): { uid: string; createdAt: number; expiresAt: number; status: string; online: boolean }[];
  expireGuestUID(uid: string, ip: string): boolean;
  getOnlineClients(): { uid: string; identityType: string; activeChat: string | null; connectedAt: number; ip: string }[];
  getStats(): Record<string, unknown>;
  registerAdminSocket(token: string, ws: WebSocket): boolean;
  notifyAdmins(topic: AdminRefreshTopic): void;
  close(): void;
}

function base64Url(data: Buffer): string {
  return data.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function safeSecretEqual(input: string, expected: string): boolean {
  const hashInput = crypto.createHash('sha256').update(input).digest();
  const hashExpected = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(hashInput, hashExpected);
}

function checkRateLimit(map: Map<string, RateLimitEntry>, key: string, max: number, window: number): boolean {
  const now = Date.now();
  const entry = map.get(key);
  if (!entry || entry.resetAt <= now) {
    map.set(key, { count: 1, resetAt: now + window });
    return true;
  }
  if (entry.count >= max) return false;
  entry.count++;
  return true;
}

function recordFailure(map: Map<string, FailureEntry>, key: string, max: number, window: number): boolean {
  const now = Date.now();
  const entry = map.get(key);
  if (!entry || entry.resetAt <= now) {
    map.set(key, { count: 1, resetAt: now + window });
    return true;
  }
  entry.count++;
  return entry.count <= max;
}

function isLockedOut(map: Map<string, FailureEntry>, key: string, max: number): boolean {
  const entry = map.get(key);
  if (!entry) return false;
  if (entry.resetAt <= Date.now()) {
    map.delete(key);
    return false;
  }
  return entry.count >= max;
}

export function createAdminService({ clients, broadcastOnline, uidService, dbService, storageService, attachments }: AdminServiceDeps): AdminService {
  fs.mkdirSync(ADMIN_DB_DIR, { recursive: true });

  const logDB = new Database(path.join(ADMIN_DB_DIR, 'admin-logs.db'));
  logDB.pragma('journal_mode = WAL');
  logDB.exec(`CREATE TABLE IF NOT EXISTS admin_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time INTEGER NOT NULL,
    ip TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    detail TEXT
  );`);

  // 独立连接 accounts.db / account-sessions.db，供管理员查询与写操作；
  // 与 account-service 的连接并存于 WAL 模式，互不干扰。
  const accountsDB = new Database(path.join(ACCOUNT_DB_DIR, 'accounts.db'));
  accountsDB.pragma('journal_mode = WAL');
  accountsDB.pragma('foreign_keys = ON');
  accountsDB.exec(`CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    public_key TEXT UNIQUE NOT NULL,
    display_name TEXT,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER NOT NULL,
    disabled INTEGER NOT NULL DEFAULT 0
  );`);
  accountsDB.exec(`CREATE TABLE IF NOT EXISTS account_conversations (
    account_id TEXT NOT NULL,
    peer_id TEXT NOT NULL,
    remark TEXT,
    last_message_time INTEGER,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000),
    PRIMARY KEY (account_id, peer_id)
  );`);

  const sessionsDB = new Database(path.join(SESSION_DB_DIR, 'account-sessions.db'));
  sessionsDB.pragma('journal_mode = WAL');
  sessionsDB.exec(`CREATE TABLE IF NOT EXISTS account_sessions (
    token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );`);

  const tokens = new Map<string, TokenRecord>();
  const loginRateLimits = new Map<string, RateLimitEntry>();
  const loginFailures = new Map<string, FailureEntry>();
  const adminSockets = new Set<WebSocket>();

  function notifyAdmins(topic: AdminRefreshTopic): void {
    const data = JSON.stringify({ type: 'adminRefresh', topic });
    for (const ws of adminSockets) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    }
  }

  function registerAdminSocket(token: string, ws: WebSocket): boolean {
    if (!verifyToken(token)) return false;
    adminSockets.add(ws);
    ws.on('close', () => adminSockets.delete(ws));
    return true;
  }

  function logAction(ip: string, action: string, target: string | null, detail?: unknown): void {
    const detailText = detail === undefined || detail === null
      ? null
      : typeof detail === 'string'
        ? detail
        : JSON.stringify(detail);
    logDB.prepare('INSERT INTO admin_logs (time, ip, action, target, detail) VALUES (?, ?, ?, ?, ?)')
      .run(Date.now(), ip, action, target, detailText);
    notifyAdmins('logs');
  }

  function isConfigured(): boolean {
    return !!ADMIN_SECRET;
  }

  function login(secret: string, ip: string): { token: string; expiresAt: number } | null {
    if (!isConfigured()) return null;

    const ipHash = crypto.createHash('sha256').update(ip).digest('hex').slice(0, 32);
    if (isLockedOut(loginFailures, ipHash, LOGIN_FAILURE_MAX)) {
      console.log('[admin 登录锁定] 失败次数过多');
      return null;
    }
    if (!checkRateLimit(loginRateLimits, ipHash, LOGIN_RATE_LIMIT_MAX, LOGIN_RATE_LIMIT_WINDOW)) {
      console.log('[admin 登录限流] IP hash:', ipHash);
      return null;
    }

    if (!secret || !safeSecretEqual(secret, ADMIN_SECRET)) {
      recordFailure(loginFailures, ipHash, LOGIN_FAILURE_MAX, LOGIN_FAILURE_WINDOW);
      logAction(ip, 'login_fail', null);
      return null;
    }

    loginFailures.delete(ipHash);
    const token = base64Url(crypto.randomBytes(32));
    const expiresAt = Date.now() + ADMIN_TOKEN_TTL;
    tokens.set(token, { expiresAt });
    logAction(ip, 'login', null);
    return { token, expiresAt };
  }

  function verifyToken(token: string): boolean {
    if (!token) return false;
    const record = tokens.get(token);
    if (!record) return false;
    if (record.expiresAt <= Date.now()) {
      tokens.delete(token);
      return false;
    }
    return true;
  }

  function getLogs(page: number, size: number): { logs: AdminLogEntry[]; total: number } {
    const total = (logDB.prepare('SELECT COUNT(*) AS count FROM admin_logs').get() as { count: number }).count;
    const logs = logDB.prepare('SELECT id, time, ip, action, target, detail FROM admin_logs ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(size, (page - 1) * size) as AdminLogEntry[];
    return { logs, total };
  }

  function listAccounts(options: { page: number; size: number; q: string; status: string }): { accounts: AdminAccountRow[]; total: number } {
    const { page, size, q, status } = options;
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (q) {
      conditions.push('(id LIKE ? OR IFNULL(display_name, \'\') LIKE ?)');
      params.push(`%${q}%`, `%${q}%`);
    }
    if (status === 'active') {
      conditions.push('disabled = 0');
    } else if (status === 'disabled') {
      conditions.push('disabled = 1');
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const total = (accountsDB.prepare(`SELECT COUNT(*) AS count FROM accounts ${where}`).get(...params) as { count: number }).count;
    const rows = accountsDB.prepare(`
      SELECT id, display_name AS displayName, disabled, created_at AS createdAt, last_login_at AS lastLoginAt
      FROM accounts ${where}
      ORDER BY last_login_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, size, (page - 1) * size) as Omit<AdminAccountRow, 'sessionCount'>[];

    // accounts.db 与 account-sessions.db 是独立文件，better-sqlite3 不支持跨库 join，
    // 这里一次读出活跃 session 后在 JS 层合成。
    const sessionCounts = new Map<string, number>();
    const countRows = sessionsDB.prepare('SELECT account_id AS accountId, COUNT(*) AS count FROM account_sessions WHERE expires_at > ? GROUP BY account_id')
      .all(Date.now()) as { accountId: string; count: number }[];
    for (const row of countRows) sessionCounts.set(row.accountId, row.count);

    return {
      accounts: rows.map(row => ({ ...row, disabled: !!row.disabled, sessionCount: sessionCounts.get(row.id) || 0 })),
      total
    };
  }

  function getAccountDetail(accountId: string) {
    const account = accountsDB.prepare('SELECT id, display_name AS displayName, disabled, created_at AS createdAt, last_login_at AS lastLoginAt, public_key AS publicKey FROM accounts WHERE id=?')
      .get(accountId) as { id: string; displayName: string | null; disabled: number; createdAt: number; lastLoginAt: number; publicKey: string } | undefined;
    if (!account) {
      return { account: null, sessions: [], conversations: [], chatFiles: [] };
    }

    const sessions = (sessionsDB.prepare('SELECT token_hash AS tokenHash, created_at AS createdAt, expires_at AS expiresAt FROM account_sessions WHERE account_id=? ORDER BY created_at DESC')
      .all(accountId) as { tokenHash: string; createdAt: number; expiresAt: number }[])
      .map(row => ({ tokenHash: `${row.tokenHash.slice(0, 8)}…`, createdAt: row.createdAt, expiresAt: row.expiresAt }));

    const conversations = accountsDB.prepare(`
      SELECT peer_id AS peerId, remark, last_message_time AS lastMessageTime, created_at AS createdAt
      FROM account_conversations WHERE account_id=? AND hidden=0
      ORDER BY last_message_time DESC, created_at DESC
    `).all(accountId) as { peerId: string; remark: string | null; lastMessageTime: number | null; createdAt: number }[];

    const chatFiles = dbService.listMessageFilesWithCount(ACCOUNT_CHAT_DB_DIR)
      .filter(row => row.uid1 === accountId || row.uid2 === accountId);

    return {
      account: {
        id: account.id,
        displayName: account.displayName,
        disabled: !!account.disabled,
        createdAt: account.createdAt,
        lastLoginAt: account.lastLoginAt,
        publicKey: account.publicKey
      },
      sessions,
      conversations,
      chatFiles
    };
  }

  function setDisplayName(accountId: string, displayName: string | null): boolean {
    const result = accountsDB.prepare('UPDATE accounts SET display_name=? WHERE id=?').run(displayName, accountId);
    if (result.changes > 0) notifyAdmins('accounts');
    return result.changes > 0;
  }

  function setDisabled(accountId: string, disabled: boolean): boolean {
    const result = accountsDB.prepare('UPDATE accounts SET disabled=? WHERE id=?').run(disabled ? 1 : 0, accountId);
    if (result.changes === 0) return false;
    if (disabled) {
      sessionsDB.prepare('DELETE FROM account_sessions WHERE account_id=?').run(accountId);
      kickOnlineClient(accountId);
      broadcastOnline();
    }
    notifyAdmins('accounts');
    return true;
  }

  function kickOnlineClient(uid: string): void {
    const client = clients.get(uid);
    if (client && client.ws.readyState === WebSocket.OPEN) {
      client.ws.close();
      notifyAdmins('monitor');
    }
  }

  function revokeSessions(accountId: string, tokenHash?: string): number {
    let changes = 0;
    if (tokenHash) {
      const result = sessionsDB.prepare('DELETE FROM account_sessions WHERE account_id=? AND token_hash LIKE ?').run(accountId, `${tokenHash.replace(/…/g, '')}%`);
      changes = result.changes;
    } else {
      const result = sessionsDB.prepare('DELETE FROM account_sessions WHERE account_id=?').run(accountId);
      changes = result.changes;
    }
    if (changes > 0) {
      kickOnlineClient(accountId);
      broadcastOnline();
      notifyAdmins('accounts');
    }
    return changes;
  }

  async function deleteAccount(accountId: string): Promise<{ deletedChats: number; deletedFiles: number } | null> {
    const exists = accountsDB.prepare('SELECT 1 FROM accounts WHERE id=?').get(accountId);
    if (!exists) return null;

    const chatFiles = dbService.listMessageFilesWithCount(ACCOUNT_CHAT_DB_DIR)
      .filter(row => row.uid1 === accountId || row.uid2 === accountId);

    let deletedFiles = 0;
    const fileKeys = new Set<string>();
    for (const chatFile of chatFiles) {
      for (const key of dbService.collectFileKeys(chatFile.uid1, chatFile.uid2)) {
        attachments.enqueueDelete(key);
        fileKeys.add(key);
      }
      dbService.deleteSessionDBFile(chatFile.uid1, chatFile.uid2);
    }
    for (const key of fileKeys) {
      try {
        if (await attachments.deleteQueued(key)) deletedFiles++;
      } catch (err) {
        console.error('[admin] 删除 R2 文件失败:', key, (err as Error).message);
      }
    }

    const peers = accountsDB.prepare(`SELECT CASE WHEN sender=? THEN recipient ELSE sender END AS id
      FROM account_friendships WHERE sender=? OR recipient=?`).all(accountId, accountId, accountId) as { id: string }[];
    accountsDB.prepare('DELETE FROM account_conversations WHERE account_id=? OR peer_id=?').run(accountId, accountId);
    sessionsDB.prepare('DELETE FROM account_sessions WHERE account_id=?').run(accountId);
    accountsDB.prepare('DELETE FROM accounts WHERE id=?').run(accountId);

    for (const { id } of peers) {
      const socket = clients.get(id)?.ws;
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'contactDeleted', peer: accountId }));
    }
    kickOnlineClient(accountId);
    broadcastOnline();
    notifyAdmins('accounts');
    return { deletedChats: chatFiles.length, deletedFiles };
  }

  function listChatDBs(options: { type: 'guest' | 'account'; page: number; size: number }): { list: ChatFileRow[]; total: number } {
    const dir = options.type === 'account' ? ACCOUNT_CHAT_DB_DIR : GUEST_CHAT_DB_DIR;
    const all = dbService.listMessageFilesWithCount(dir).sort((a, b) => b.mtime - a.mtime);
    const total = all.length;
    const list = all.slice((options.page - 1) * options.size, options.page * options.size);
    return { list, total };
  }

  function getMessages(uid1: string, uid2: string, page: number, size: number): { messages: MessagePayload[]; total: number } {
    const db = dbService.openReadonlySessionDB(uid1, uid2);
    if (!db) return { messages: [], total: 0 };
    try {
      const total = (db.prepare('SELECT COUNT(*) AS count FROM messages').get() as { count: number }).count;
      const rows = db.prepare('SELECT * FROM messages ORDER BY time DESC, id DESC LIMIT ? OFFSET ?')
        .all(size, (page - 1) * size) as Parameters<typeof dbService.toMessagePayload>[0][];
      const messages = rows.map(row => {
        const payload = dbService.toMessagePayload(row);
        if (payload.quoteId !== null) {
          payload.quoteMessage = dbService.getQuotedMessage(db, payload.quoteId);
        }
        return payload;
      });
      return { messages, total };
    } finally {
      db.close();
    }
  }

  async function deleteMessage(uid1: string, uid2: string, messageId: number, ip: string): Promise<boolean> {
    // 先用只读连接确认消息存在，避免 getSessionDB 在库不存在时创建空库文件
    const probe = dbService.openReadonlySessionDB(uid1, uid2);
    if (!probe) return false;
    let row: ReturnType<SessionDBService['getConversationMessage']>;
    try {
      row = dbService.getConversationMessage(probe, messageId, uid1, uid2);
    } finally {
      probe.close();
    }
    if (!row) return false;

    const sessionDB = dbService.getSessionDB(uid1, uid2);
    if (row.file_key) attachments.enqueueDelete(row.file_key);
    sessionDB.prepare('DELETE FROM messages WHERE id=?').run(messageId);

    if (row.file_key && (row.msg_type === 'image' || row.msg_type === 'file')) {
      try {
        await attachments.deleteQueued(row.file_key);
      } catch (err) {
        console.error('[admin] 删除消息关联 R2 文件失败:', row.file_key, (err as Error).message);
      }
    }

    pushToPair(uid1, uid2, { type: 'messageDeleted', uid1, uid2, messageId });
    notifyAdmins('chats');
    logAction(ip, 'message.delete', `${uid1},${uid2}#${messageId}`, { fileKey: row.file_key });
    return true;
  }

  async function deleteChatDB(uid1: string, uid2: string, ip: string): Promise<{ deletedFiles: number } | null> {
    const dbPath = path.join(
      uid1.startsWith('p_') && uid2.startsWith('p_') ? ACCOUNT_CHAT_DB_DIR : GUEST_CHAT_DB_DIR,
      `${[uid1, uid2].sort().join(',')}.db`
    );
    if (!fs.existsSync(dbPath)) return null;

    const fileKeys = dbService.collectFileKeys(uid1, uid2);
    for (const key of fileKeys) attachments.enqueueDelete(key);
    const deleted = dbService.deleteSessionDBFile(uid1, uid2);
    if (!deleted) return null;

    let deletedFiles = 0;
    for (const key of fileKeys) {
      try {
        if (await attachments.deleteQueued(key)) deletedFiles++;
      } catch (err) {
        console.error('[admin] 删除会话关联 R2 文件失败:', key, (err as Error).message);
      }
    }

    accountsDB.prepare('DELETE FROM account_conversations WHERE (account_id=? AND peer_id=?) OR (account_id=? AND peer_id=?)')
      .run(uid1, uid2, uid2, uid1);

    pushToPair(uid1, uid2, { type: 'chatDeleted', uid1, uid2 });
    notifyAdmins('chats');
    logAction(ip, 'chat.delete', `${uid1},${uid2}`, { fileCount: fileKeys.length, deletedFiles });
    return { deletedFiles };
  }

  function pushToPair(uid1: string, uid2: string, payload: object): void {
    const data = JSON.stringify(payload);
    for (const uid of [uid1, uid2]) {
      const client = clients.get(uid);
      if (client && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(data);
      }
    }
  }

  function runGuestCleanup(ip: string): void {
    dbService.cleanupOrphanedDBFiles();
    uidService.cleanupExpiredUIDs(uid => {
      dbService.deleteAllSessionDBsForUID(uid);
    });
    logAction(ip, 'cleanup.run', null);
  }

  function listGuestUIDs() {
    const now = Date.now();
    return uidService.listUIDs().map(row => {
      const ttl = row.expiresAt - now;
      const status = ttl <= 0 ? 'expired' : ttl < 5 * 60 * 1000 ? 'about_to_expire' : 'valid';
      return { uid: row.uid, createdAt: row.createdAt, expiresAt: row.expiresAt, status, online: clients.has(row.uid) };
    });
  }

  function expireGuestUID(uid: string, ip: string): boolean {
    const removed = uidService.forceExpireUID(uid);
    if (!removed) return false;
    dbService.deleteAllSessionDBsForUID(uid);
    kickOnlineClient(uid);
    broadcastOnline();
    notifyAdmins('uids');
    logAction(ip, 'uid.expire', uid);
    return true;
  }

  function getOnlineClients() {
    const list: { uid: string; identityType: string; activeChat: string | null; connectedAt: number; ip: string }[] = [];
    for (const [uid, client] of clients) {
      list.push({
        uid,
        identityType: client.identityType,
        activeChat: client.activeChat,
        connectedAt: client.connectedAt,
        ip: client.ip || ''
      });
    }
    return list;
  }

  function readDirStats(dir: string): { count: number; totalBytes: number } {
    if (!fs.existsSync(dir)) return { count: 0, totalBytes: 0 };
    let count = 0;
    let totalBytes = 0;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.db')) continue;
      count++;
      try {
        totalBytes += fs.statSync(path.join(dir, file)).size;
      } catch { /* ignore */ }
    }
    return { count, totalBytes };
  }

  function getStats(): Record<string, unknown> {
    const accountTotal = (accountsDB.prepare('SELECT COUNT(*) AS count FROM accounts').get() as { count: number }).count;
    const accountDisabled = (accountsDB.prepare('SELECT COUNT(*) AS count FROM accounts WHERE disabled=1').get() as { count: number }).count;
    const sessionTotal = (sessionsDB.prepare('SELECT COUNT(*) AS count FROM account_sessions').get() as { count: number }).count;
    const guest = readDirStats(GUEST_CHAT_DB_DIR);
    const account = readDirStats(ACCOUNT_CHAT_DB_DIR);
    return {
      accountTotal,
      accountDisabled,
      sessionTotal,
      guestChatDBCount: guest.count,
      guestChatDBBytes: guest.totalBytes,
      accountChatDBCount: account.count,
      accountChatDBBytes: account.totalBytes,
      onlineCount: clients.size,
      storageConfigured: storageService.isConfigured(),
      uptime: process.uptime()
    };
  }

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [token, record] of tokens) {
      if (record.expiresAt <= now) tokens.delete(token);
    }
  }, 60 * 1000);

  return {
    isConfigured,
    login,
    verifyToken,
    logAction,
    getLogs,
    listAccounts,
    getAccountDetail,
    setDisplayName,
    setDisabled,
    revokeSessions,
    deleteAccount,
    listChatDBs,
    getMessages,
    deleteMessage,
    deleteChatDB,
    runGuestCleanup,
    listGuestUIDs,
    expireGuestUID,
    getOnlineClients,
    getStats,
    registerAdminSocket,
    notifyAdmins,
    close: () => { clearInterval(cleanupTimer); logDB.close(); accountsDB.close(); sessionsDB.close(); }
  };
}
