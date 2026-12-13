import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { ACCOUNT_DB_DIR, SESSION_DB_DIR } from '../config/constants.js';

const CHALLENGE_TTL = 2 * 60 * 1000;
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;

// 安全限制常量
const CHALLENGE_RATE_LIMIT_WINDOW = 60 * 1000;
const CHALLENGE_RATE_LIMIT_MAX = 10;
const VERIFY_RATE_LIMIT_WINDOW = 60 * 1000;
const VERIFY_RATE_LIMIT_MAX = 10;
const VERIFY_FAILURE_WINDOW = 10 * 60 * 1000;
const VERIFY_FAILURE_MAX = 10;

interface ChallengeRecord {
  publicKey: string;
  challenge: string;
  expiresAt: number;
  ipHash: string;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

interface FailureEntry {
  count: number;
  resetAt: number;
}

export interface ConversationRecord {
  peerId: string;
  remark: string | null;
  lastMessageTime: number | null;
  createdAt: number;
}

interface Contact {
  id: string;
  displayName: string | null;
  remark: string | null;
}

type FriendResult = 'sent' | 'pending' | 'incoming' | 'friends' | 'accepted' | 'ignored' | 'missing' | 'invalid' | 'cleaning';

export interface AccountService {
  createChallenge(publicKey: string, ip: string): { challengeId: string; challenge: string; accountId: string; created: boolean } | null;
  verifyChallenge(publicKey: string, challengeId: string, signature: string, ip: string): { accountId: string; sessionToken: string; expiresAt: number } | null;
  verifySession(token: string, accountId: string): boolean;
  getSessionAccountId(token: string): string | null;
  getAccount(accountId: string): { id: string; displayName: string | null } | null;
  updateDisplayName(accountId: string, displayName: string | null): boolean;
  getConversations(accountId: string): ConversationRecord[];
  upsertConversation(accountId: string, peerId: string, remark?: string | null, lastMessageTime?: number | null): boolean;
  deleteConversation(accountId: string, peerId: string): boolean;
  updateRemark(accountId: string, peerId: string, remark: string | null): boolean;
  getContacts(id: string): { friends: Contact[]; requests: Contact[] };
  areFriends(id: string, peer: string): boolean;
  hasConversation(id: string, peer: string): boolean;
  deleteFriend(id: string, peer: string): boolean;
  pendingChatDeletes(): { first: string; second: string }[];
  finishChatDelete(first: string, second: string): void;
  handleFriend(id: string, peer: string, action: 'request' | 'accept' | 'ignore'): FriendResult;
  close(): void;
}

function ensureDirectory(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function base64Url(data: Buffer): string {
  return data.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function accountIdFor(publicKey: string): string {
  return `p_${crypto.createHash('sha256').update(publicKey).digest('hex').slice(0, 24)}`;
}

function hashClientFingerprint(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);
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

function isLockedOut(map: Map<string, FailureEntry>, key: string): boolean {
  const entry = map.get(key);
  if (!entry) return false;
  if (entry.resetAt <= Date.now()) {
    map.delete(key);
    return false;
  }
  return entry.count >= VERIFY_FAILURE_MAX;
}

export function createAccountService(): AccountService {
  ensureDirectory(ACCOUNT_DB_DIR);
  ensureDirectory(SESSION_DB_DIR);
  const db = new Database(path.join(ACCOUNT_DB_DIR, 'accounts.db'));
  const sessionDB = new Database(path.join(SESSION_DB_DIR, 'account-sessions.db'));
  db.pragma('journal_mode = WAL');
  sessionDB.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      public_key TEXT UNIQUE NOT NULL,
      display_name TEXT,
      created_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL,
      disabled INTEGER NOT NULL DEFAULT 0
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_conversations (
      account_id TEXT NOT NULL,
      peer_id TEXT NOT NULL,
      remark TEXT,
      last_message_time INTEGER,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000),
      PRIMARY KEY (account_id, peer_id)
    );
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_account_conversations_account ON account_conversations(account_id, last_message_time DESC);`);
  // 仅首次升级时将双方均保存的会话转为好友。聊天文件和单边缓存不代表双方同意。
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_friendships'").get()) return;
    db.exec(`
      ALTER TABLE account_conversations ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE account_friendships (
        sender TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        recipient TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        requested_at INTEGER NOT NULL,
        accepted_at INTEGER,
        CHECK (sender <> recipient),
        PRIMARY KEY (sender, recipient)
      );
      CREATE INDEX idx_friend_recipient ON account_friendships(recipient, sender);
      CREATE UNIQUE INDEX idx_friend_pair ON account_friendships(min(sender, recipient), max(sender, recipient));
      INSERT INTO account_friendships
      SELECT a.account_id, a.peer_id, min(a.created_at, b.created_at), max(a.created_at, b.created_at)
      FROM account_conversations a
      JOIN account_conversations b ON b.account_id=a.peer_id AND b.peer_id=a.account_id
      JOIN accounts x ON x.id=a.account_id JOIN accounts y ON y.id=a.peer_id
      WHERE a.account_id < a.peer_id;
    `);
  }).immediate();

  sessionDB.exec(`CREATE TABLE IF NOT EXISTS account_sessions (
    token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );`);

  const challenges = new Map<string, ChallengeRecord>();
  const challengeRateLimits = new Map<string, RateLimitEntry>();
  const verifyRateLimits = new Map<string, RateLimitEntry>();
  const verifyFailuresByIP = new Map<string, FailureEntry>();
  const verifyFailuresByPublicKey = new Map<string, FailureEntry>();

  function createChallenge(publicKey: string, ip: string) {
    const ipHash = hashClientFingerprint(ip);
    if (!checkRateLimit(challengeRateLimits, ipHash, CHALLENGE_RATE_LIMIT_MAX, CHALLENGE_RATE_LIMIT_WINDOW)) {
      console.log(`[challenge 限流] IP hash: ${ipHash}`);
      return null;
    }
    const existing = db.prepare('SELECT id FROM accounts WHERE public_key=? AND disabled=0').get(publicKey) as { id: string } | undefined;
    const accountId = existing?.id || accountIdFor(publicKey);
    const challengeId = base64Url(crypto.randomBytes(18));
    const challenge = base64Url(crypto.randomBytes(32));
    challenges.set(challengeId, { publicKey, challenge, expiresAt: Date.now() + CHALLENGE_TTL, ipHash });
    return { challengeId, challenge, accountId, created: !existing };
  }

  function verifyChallenge(publicKey: string, challengeId: string, signature: string, ip: string) {
    const ipHash = hashClientFingerprint(ip);

    if (isLockedOut(verifyFailuresByIP, ipHash) || isLockedOut(verifyFailuresByPublicKey, publicKey)) {
      console.log(`[verify 锁定] 失败次数过多`);
      return null;
    }
    if (!checkRateLimit(verifyRateLimits, ipHash, VERIFY_RATE_LIMIT_MAX, VERIFY_RATE_LIMIT_WINDOW)) {
      console.log(`[verify 限流] IP hash: ${ipHash}`);
      return null;
    }

    const record = challenges.get(challengeId);
    challenges.delete(challengeId);
    if (!record || record.publicKey !== publicKey || record.expiresAt < Date.now()) {
      recordFailure(verifyFailuresByIP, ipHash, VERIFY_FAILURE_MAX, VERIFY_FAILURE_WINDOW);
      recordFailure(verifyFailuresByPublicKey, publicKey, VERIFY_FAILURE_MAX, VERIFY_FAILURE_WINDOW);
      return null;
    }

    if (record.ipHash !== ipHash) {
      console.log(`[verify 失败] IP 绑定不匹配`);
      recordFailure(verifyFailuresByIP, ipHash, VERIFY_FAILURE_MAX, VERIFY_FAILURE_WINDOW);
      recordFailure(verifyFailuresByPublicKey, publicKey, VERIFY_FAILURE_MAX, VERIFY_FAILURE_WINDOW);
      return null;
    }

    let verified = false;
    try {
      const keyObject = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' });
      const verifier = crypto.createVerify('SHA256');
      verifier.update(Buffer.from(record.challenge, 'utf8'));
      verifier.end();
      verified = verifier.verify({ key: keyObject, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
    } catch {
      verified = false;
    }

    if (!verified) {
      recordFailure(verifyFailuresByIP, ipHash, VERIFY_FAILURE_MAX, VERIFY_FAILURE_WINDOW);
      recordFailure(verifyFailuresByPublicKey, publicKey, VERIFY_FAILURE_MAX, VERIFY_FAILURE_WINDOW);
      return null;
    }

    // 失败计数清零
    verifyFailuresByIP.delete(ipHash);
    verifyFailuresByPublicKey.delete(publicKey);

    const now = Date.now();
    const accountId = accountIdFor(publicKey);
    const account = db.prepare('SELECT id FROM accounts WHERE public_key=?').get(publicKey) as { id: string } | undefined;
    if (account) {
      // 账号已存在：检查是否被禁用
      const disabled = db.prepare('SELECT disabled FROM accounts WHERE id=?').get(account.id) as { disabled: number } | undefined;
      if (disabled && disabled.disabled) {
        console.log(`[verify 失败] 账号已禁用: ${account.id}`);
        return null;
      }
    }
    db.prepare(`INSERT INTO accounts (id, public_key, created_at, last_login_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(public_key) DO UPDATE SET last_login_at=excluded.last_login_at`).run(accountId, publicKey, now, now);
    const token = base64Url(crypto.randomBytes(32));
    const expiresAt = now + SESSION_TTL;
    sessionDB.prepare('INSERT INTO account_sessions (token_hash, account_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(crypto.createHash('sha256').update(token).digest('hex'), accountId, expiresAt, now);
    return { accountId, sessionToken: token, expiresAt };
  }

  function verifySession(token: string, accountId: string): boolean {
    if (!token || !accountId) return false;
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const row = sessionDB.prepare('SELECT expires_at FROM account_sessions WHERE token_hash=? AND account_id=?').get(hash, accountId) as { expires_at: number } | undefined;
    if (!row) return false;
    if (row.expires_at <= Date.now()) {
      sessionDB.prepare('DELETE FROM account_sessions WHERE token_hash=?').run(hash);
      return false;
    }
    // 检查账号是否被禁用
    const account = db.prepare('SELECT disabled FROM accounts WHERE id=?').get(accountId) as { disabled: number } | undefined;
    if (!account || account.disabled) {
      sessionDB.prepare('DELETE FROM account_sessions WHERE account_id=?').run(accountId);
      return false;
    }
    return true;
  }

  function getAccount(accountId: string) {
    const row = db.prepare('SELECT id, display_name AS displayName FROM accounts WHERE id=? AND disabled=0').get(accountId) as { id: string; displayName: string | null } | undefined;
    return row || null;
  }

  function getSessionAccountId(token: string): string | null {
    if (!token) return null;
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const row = sessionDB.prepare('SELECT account_id, expires_at FROM account_sessions WHERE token_hash=?').get(hash) as { account_id: string; expires_at: number } | undefined;
    if (!row || row.expires_at <= Date.now()) return null;
    // 检查账号是否被禁用
    const account = db.prepare('SELECT disabled FROM accounts WHERE id=?').get(row.account_id) as { disabled: number } | undefined;
    if (!account || account.disabled) {
      sessionDB.prepare('DELETE FROM account_sessions WHERE account_id=?').run(row.account_id);
      return null;
    }
    return row.account_id;
  }

  function updateDisplayName(accountId: string, displayName: string | null): boolean {
    const value = displayName === null ? null : displayName.trim();
    if (value !== null && (value.length < 1 || value.length > 20)) return false;
    const result = db.prepare('UPDATE accounts SET display_name=? WHERE id=? AND disabled=0').run(value, accountId);
    return result.changes > 0;
  }

  function getConversations(accountId: string): ConversationRecord[] {
    const rows = db.prepare('SELECT peer_id AS peerId, remark, last_message_time AS lastMessageTime, created_at AS createdAt FROM account_conversations WHERE account_id=? AND hidden=0 ORDER BY last_message_time DESC, created_at DESC')
      .all(accountId) as ConversationRecord[];
    return rows;
  }

  function upsertConversation(accountId: string, peerId: string, remark?: string | null, lastMessageTime?: number | null): boolean {
    const existing = db.prepare('SELECT 1 FROM account_conversations WHERE account_id=? AND peer_id=?').get(accountId, peerId);
    const now = Date.now();
    if (existing) {
      const updates: string[] = ['hidden=0'];
      const params: (string | number | null)[] = [];
      if (remark !== undefined) {
        updates.push('remark=?');
        params.push(remark === null ? null : remark.trim());
      }
      if (lastMessageTime !== undefined && Number.isFinite(lastMessageTime)) {
        updates.push('last_message_time=?');
        params.push(lastMessageTime);
      }
      params.push(accountId, peerId);
      db.prepare(`UPDATE account_conversations SET ${updates.join(', ')} WHERE account_id=? AND peer_id=?`).run(...params);
    } else {
      db.prepare('INSERT INTO account_conversations (account_id, peer_id, remark, last_message_time, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(accountId, peerId, remark === null || remark === undefined ? null : remark.trim(), lastMessageTime ?? null, now);
    }
    return true;
  }

  function deleteConversation(accountId: string, peerId: string): boolean {
    const result = db.prepare('UPDATE account_conversations SET hidden=1 WHERE account_id=? AND peer_id=?').run(accountId, peerId);
    return result.changes > 0;
  }

  function updateRemark(accountId: string, peerId: string, remark: string | null): boolean {
    const value = remark === null ? null : remark.trim();
    if (value !== null && value.length > 20) return false;
    const existing = db.prepare('SELECT 1 FROM account_conversations WHERE account_id=? AND peer_id=?').get(accountId, peerId);
    if (existing) {
      db.prepare('UPDATE account_conversations SET remark=? WHERE account_id=? AND peer_id=?').run(value, accountId, peerId);
    } else {
      db.prepare('INSERT INTO account_conversations (account_id, peer_id, remark, last_message_time, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(accountId, peerId, value, null, Date.now());
    }
    return true;
  }

  function getContacts(id: string) {
    const rows = db.prepare(`
      SELECT a.id, a.display_name AS displayName, c.remark, f.accepted_at AS accepted
      FROM account_friendships f
      JOIN accounts a ON a.id = CASE WHEN f.sender=@id THEN f.recipient ELSE f.sender END
      LEFT JOIN account_conversations c ON c.account_id=@id AND c.peer_id=a.id
      WHERE f.recipient=@id OR (f.sender=@id AND f.accepted_at IS NOT NULL)
      ORDER BY f.requested_at DESC
    `).all({ id }) as (Contact & { accepted: number | null })[];
    const friends: Contact[] = [], requests: Contact[] = [];
    for (const { accepted, ...contact } of rows) {
      (accepted === null ? requests : friends).push(contact);
    }
    return { friends, requests };
  }

  const findPair = db.prepare(`SELECT sender, accepted_at FROM account_friendships
    WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)`);
  function relationship(id: string, peer: string) {
    return findPair.get(id, peer, peer, id) as { sender: string; accepted_at: number | null } | undefined;
  }

  function areFriends(id: string, peer: string) {
    return relationship(id, peer)?.accepted_at != null;
  }

  function hasConversation(id: string, peer: string) {
    return !!db.prepare('SELECT 1 FROM account_conversations WHERE account_id=? AND peer_id=? AND hidden=0').get(id, peer);
  }

  // The job survives a crash between committing the relationship change and unlinking the chat.
  db.exec(`CREATE TABLE IF NOT EXISTS account_chat_cleanup (
    first TEXT NOT NULL, second TEXT NOT NULL, PRIMARY KEY (first, second)
  )`);
  const deleteFriend = db.transaction((id: string, peer: string) => {
    if (!/^p_[a-f0-9]{24}$/.test(peer) || !areFriends(id, peer)) return false;
    db.prepare(`DELETE FROM account_friendships WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)`)
      .run(id, peer, peer, id);
    db.prepare(`DELETE FROM account_conversations WHERE (account_id=? AND peer_id=?) OR (account_id=? AND peer_id=?)`)
      .run(id, peer, peer, id);
    db.prepare('INSERT INTO account_chat_cleanup VALUES(?,?)').run(...[id, peer].sort());
    return true;
  });

  function pendingChatDeletes() {
    return db.prepare('SELECT first, second FROM account_chat_cleanup').all() as { first: string; second: string }[];
  }

  function finishChatDelete(first: string, second: string) {
    db.prepare('DELETE FROM account_chat_cleanup WHERE first=? AND second=?').run(first, second);
  }

  const handleFriend = db.transaction((id: string, peer: string, action: 'request' | 'accept' | 'ignore'): FriendResult => {
    if (id === peer || !/^p_[a-f0-9]{24}$/.test(peer) || !getAccount(id)) return 'invalid';
    const pair = relationship(id, peer);
    if (pair?.accepted_at != null) return 'friends';
    if (action !== 'ignore' && !getAccount(peer)) return 'invalid';
    if (action === 'request') {
      if (db.prepare('SELECT 1 FROM account_chat_cleanup WHERE first=? AND second=?').get(...[id, peer].sort())) return 'cleaning';
      if (pair) return pair.sender === id ? 'pending' : 'incoming';
      db.prepare('INSERT INTO account_friendships(sender,recipient,requested_at) VALUES(?,?,?)').run(id, peer, Date.now());
      return 'sent';
    }
    if (pair?.sender !== peer) return 'missing';
    if (action === 'ignore') {
      db.prepare('DELETE FROM account_friendships WHERE sender=? AND recipient=?').run(peer, id);
      return 'ignored';
    }
    db.prepare('UPDATE account_friendships SET accepted_at=? WHERE sender=? AND recipient=?').run(Date.now(), peer, id);
    upsertConversation(id, peer);
    upsertConversation(peer, id);
    return 'accepted';
  });

  const cleanupTimer = setInterval(() => {
    sessionDB.prepare('DELETE FROM account_sessions WHERE expires_at<=?').run(Date.now());
    for (const [id, record] of challenges) if (record.expiresAt <= Date.now()) challenges.delete(id);
  }, 60 * 1000);

  return {
    createChallenge,
    verifyChallenge,
    verifySession,
    getSessionAccountId,
    getAccount,
    updateDisplayName,
    getConversations,
    upsertConversation,
    deleteConversation,
    updateRemark,
    getContacts,
    areFriends,
    hasConversation,
    deleteFriend: deleteFriend.immediate,
    pendingChatDeletes,
    finishChatDelete,
    handleFriend: handleFriend.immediate,
    close: () => { clearInterval(cleanupTimer); db.close(); sessionDB.close(); }
  };
}
