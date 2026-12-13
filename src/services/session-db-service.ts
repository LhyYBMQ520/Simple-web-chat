import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

import { ACCOUNT_CHAT_DB_DIR, DB_DIR, GUEST_CHAT_DB_DIR, UID_LIFETIME } from '../config/constants.js';

export interface MessageRow {
  id: number;
  sender: string;
  receiver: string;
  content: string;
  time: number;
  status: string;
  edited_at: number | null;
  read_at: number | null;
  msg_type: string;
  file_key: string | null;
  quote_id: number | null;
}

export interface QuoteMessage {
  id: number;
  sender: string;
  content: string;
  msgType: string;
  status: string;
}

export interface MessagePayload {
  id: number;
  sender: string;
  receiver: string;
  content: string;
  time: number;
  status: string;
  editedAt: number | null;
  readAt: number | null;
  msgType: string;
  fileKey: string | null;
  quoteId: number | null;
  quoteMessage: QuoteMessage | null;
}

export interface SessionDBService {
  getSessionDB(uid1: string, uid2: string): Database.Database;
  openReadonlySessionDB(uid1: string, uid2: string): Database.Database | null;
  collectFileKeys(uid1: string, uid2: string): string[];
  closeSessionDB(uid1: string, uid2: string): void;
  closeAllSessionDBs(): void;
  deleteSessionDBFile(uid1: string, uid2: string): boolean;
  purgeFriendChat(uid1: string, uid2: string, queue: (keys: string[]) => void): void;
  listMessageFilesWithCount(dir: string): { file: string; uid1: string; uid2: string; size: number; mtime: number; count: number | null }[];
  deleteAllSessionDBsForUID(targetUID: string): void;
  cleanupOrphanedDBFiles(): void;
  toMessagePayload(row: MessageRow): MessagePayload;
  getQuotedMessage(db: Database.Database, quoteId: number): QuoteMessage | null;
  updateMessagesReadState(sessionDB: Database.Database, readerUid: string, peerUid: string): MessagePayload[];
  getConversationMessage(sessionDB: Database.Database, messageId: number, uid1: string, uid2: string): MessageRow | undefined;
  previewContent(content: unknown, maxLength?: number): string;
}

export function createSessionDBService(): SessionDBService {
  const sessionDBCache = new Map<string, Database.Database>();

  function ensureDBDirExists(): void {
    for (const dir of [DB_DIR, GUEST_CHAT_DB_DIR, ACCOUNT_CHAT_DB_DIR]) {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    }

    // 旧版本把游客会话直接存放在 db 根目录，启动时迁移到分类目录。
    for (const file of fs.readdirSync(DB_DIR)) {
      if (!file.endsWith('.db')) continue;
      const oldPath = path.join(DB_DIR, file);
      const newPath = path.join(GUEST_CHAT_DB_DIR, file);
      if (!fs.existsSync(newPath)) {
        fs.renameSync(oldPath, newPath);
        console.log('[迁移] 游客会话数据库:', file);
      }
    }
  }

  function getSessionDBPath(uid1: string, uid2: string): string {
    const [smaller, larger] = [uid1, uid2].sort();
    const directory = uid1.startsWith('p_') && uid2.startsWith('p_')
      ? ACCOUNT_CHAT_DB_DIR
      : GUEST_CHAT_DB_DIR;
    return path.join(directory, `${smaller},${larger}.db`);
  }

  function getSessionDB(uid1: string, uid2: string): Database.Database {
    const dbPath = getSessionDBPath(uid1, uid2);
    const key = dbPath;

    if (sessionDBCache.has(key)) {
      return sessionDBCache.get(key)!;
    }

    const db = new Database(dbPath);

    db.exec(`CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender TEXT,
      receiver TEXT,
      content TEXT,
      time INTEGER,
      status TEXT DEFAULT 'normal',
      edited_at INTEGER,
      read_at INTEGER
    )`);

    const columns = db.prepare('PRAGMA table_info(messages)').all().map((col: unknown) => (col as { name: string }).name);
    if (!columns.includes('status')) {
      db.exec("ALTER TABLE messages ADD COLUMN status TEXT DEFAULT 'normal'");
    }
    if (!columns.includes('edited_at')) {
      db.exec('ALTER TABLE messages ADD COLUMN edited_at INTEGER');
    }
    if (!columns.includes('read_at')) {
      db.exec('ALTER TABLE messages ADD COLUMN read_at INTEGER');
    }
    if (!columns.includes('msg_type')) {
      db.exec("ALTER TABLE messages ADD COLUMN msg_type TEXT DEFAULT 'text'");
    }
    if (!columns.includes('file_key')) {
      db.exec('ALTER TABLE messages ADD COLUMN file_key TEXT');
    }
    if (!columns.includes('quote_id')) {
      db.exec('ALTER TABLE messages ADD COLUMN quote_id INTEGER');
    }

    sessionDBCache.set(key, db);
    return db;
  }

  function closeSessionDB(uid1: string, uid2: string): void {
    const dbPath = getSessionDBPath(uid1, uid2);
    const key = dbPath;

    if (sessionDBCache.has(key)) {
      try {
        const db = sessionDBCache.get(key)!;
        db.close();
        sessionDBCache.delete(key);
      } catch (err) {
        console.error('[警告] 关闭数据库失败:', (err as Error).message);
      }
    }
  }

  function closeAllSessionDBs(): void {
    sessionDBCache.forEach((db, key) => {
      try {
        db.close();
      } catch (err) {
        console.error('[警告] 关闭数据库失败:', key, (err as Error).message);
      }
    });
    sessionDBCache.clear();
  }

  function openReadonlySessionDB(uid1: string, uid2: string): Database.Database | null {
    const dbPath = getSessionDBPath(uid1, uid2);
    if (!fs.existsSync(dbPath)) return null;
    try {
      return new Database(dbPath, { readonly: true, fileMustExist: true });
    } catch (err) {
      console.error('[只读打开] 失败:', dbPath, (err as Error).message);
      return null;
    }
  }

  function collectFileKeys(uid1: string, uid2: string): string[] {
    const db = openReadonlySessionDB(uid1, uid2);
    if (!db) return [];
    try {
      const rows = db.prepare("SELECT DISTINCT file_key FROM messages WHERE file_key IS NOT NULL AND file_key != ''").all() as { file_key: string }[];
      return rows.map(row => row.file_key);
    } catch {
      return [];
    } finally {
      db.close();
    }
  }

  function tryDeleteDBFile(filePath: string): void {
    const tryDelete = (attempts = 5, delay = 100): void => {
      setTimeout(() => {
        try {
          fs.unlinkSync(filePath);
          console.log('[清理] 删除会话数据库:', path.basename(filePath));
        } catch (err) {
          const nodeErr = err as NodeJS.ErrnoException;
          if (nodeErr.code === 'ENOENT') {
            console.log('[清理] 文件已被清理:', path.basename(filePath));
            return;
          }

          if (attempts > 1 && nodeErr.code === 'EBUSY') {
            console.log(`[清理] 数据库被占用，${delay}ms 后重试... (${attempts - 1} 次尝试剩余) - ${path.basename(filePath)}`);
            tryDelete(attempts - 1, delay * 2);
          } else if (attempts > 1) {
            console.log(`[清理] 删除失败 (${nodeErr.code}), ${delay}ms 后重试... (${attempts - 1} 次尝试剩余)`);
            tryDelete(attempts - 1, delay * 2);
          } else {
            console.error('[清理] 删除数据库失败:', path.basename(filePath), nodeErr.message);
          }
        }
      }, delay);
    };

    tryDelete();
  }

  function purgeFriendChat(uid1: string, uid2: string, queue: (keys: string[]) => void) {
    const file = getSessionDBPath(uid1, uid2);
    closeSessionDB(uid1, uid2);
    if (!fs.existsSync(file)) return;
    const keys: string[] = [];
    const chat = new Database(file, { readonly: true, fileMustExist: true });
    try {
      if (chat.prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name='file_key'").get()) {
        const rows = chat.prepare("SELECT DISTINCT file_key FROM messages WHERE file_key IS NOT NULL AND file_key != ''").pluck();
        for (const key of rows.iterate()) keys.push(key as string);
      }
    } finally {
      chat.close();
    }
    // Persist the keys before unlinking. Failed unlinks are retried via account_chat_cleanup.
    queue(keys);
    fs.rmSync(file, { force: true });
  }

  function deleteSessionDBFile(uid1: string, uid2: string): boolean {
    const dbPath = getSessionDBPath(uid1, uid2);
    closeSessionDB(uid1, uid2);
    if (!fs.existsSync(dbPath)) return false;
    try {
      fs.unlinkSync(dbPath);
      console.log('[管理] 删除会话数据库:', path.basename(dbPath));
      return true;
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') return true;
      console.warn(`[管理] 立即删除失败 (${nodeErr.code})，转入后台重试:`, path.basename(dbPath));
      tryDeleteDBFile(dbPath);
      return true;
    }
  }

  function listMessageFilesWithCount(dir: string): { file: string; uid1: string; uid2: string; size: number; mtime: number; count: number | null }[] {
    if (!fs.existsSync(dir)) return [];
    const result: { file: string; uid1: string; uid2: string; size: number; mtime: number; count: number | null }[] = [];

    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.db')) continue;
      const base = file.slice(0, -3);
      const parts = base.split(',');
      if (parts.length !== 2) continue;
      const filePath = path.join(dir, file);

      let size = 0;
      let mtime = 0;
      try {
        const stat = fs.statSync(filePath);
        size = stat.size;
        mtime = stat.mtimeMs;
      } catch {
        continue;
      }

      let count: number | null = null;
      let db: Database.Database | null = null;
      try {
        db = new Database(filePath, { readonly: true, fileMustExist: true });
        const row = db.prepare('SELECT COUNT(*) AS count FROM messages').get() as { count: number };
        count = row.count;
      } catch {
        count = null;
      } finally {
        try { db?.close(); } catch { /* ignore */ }
      }

      result.push({ file, uid1: parts[0], uid2: parts[1], size, mtime, count });
    }

    return result;
  }

  function deleteAllSessionDBsForUID(targetUID: string): void {
    if (!fs.existsSync(DB_DIR)) {
      console.log('[清理] db 目录不存在');
      return;
    }

    const files = fs.existsSync(GUEST_CHAT_DB_DIR) ? fs.readdirSync(GUEST_CHAT_DB_DIR) : [];
    console.log(`[清理] 开始清理 UID: ${targetUID} 的游客数据库, 当前文件有 ${files.length} 个`);

    files.forEach(file => {
      if (!file.endsWith('.db')) return;

      const fileName = file.replace('.db', '');
      const [uid1, uid2] = fileName.split(',');

      if (uid1 === targetUID || uid2 === targetUID) {
        console.log(`[清理] 找到需要删除的数据库文件: ${file}`);
        closeSessionDB(uid1, uid2);
        tryDeleteDBFile(path.join(GUEST_CHAT_DB_DIR, file));
      }
    });
  }

  function toMessagePayload(row: MessageRow): MessagePayload {
    return {
      id: row.id,
      sender: row.sender,
      receiver: row.receiver,
      content: row.content,
      time: row.time,
      status: row.status || 'normal',
      editedAt: row.edited_at || null,
      readAt: row.read_at || null,
      msgType: row.msg_type || 'text',
      fileKey: row.file_key || null,
      quoteId: row.quote_id || null,
      quoteMessage: null
    };
  }

  function getQuotedMessage(db: Database.Database, quoteId: number): QuoteMessage | null {
    const row = db.prepare('SELECT id, sender, content, msg_type, status FROM messages WHERE id=?').get(quoteId) as {
      id: number; sender: string; content: string; msg_type: string; status: string;
    } | undefined;
    if (!row) return null;
    return {
      id: row.id,
      sender: row.sender,
      content: row.content,
      msgType: row.msg_type || 'text',
      status: row.status || 'normal'
    };
  }

  function updateMessagesReadState(sessionDB: Database.Database, readerUid: string, peerUid: string): MessagePayload[] {
    const unreadRows = sessionDB.prepare(
      "SELECT id FROM messages WHERE sender=? AND receiver=? AND read_at IS NULL AND (status IS NULL OR status != 'recalled')"
    ).all(peerUid, readerUid) as { id: number }[];

    if (unreadRows.length === 0) {
      return [];
    }

    const now = Date.now();
    const ids = unreadRows.map(row => row.id);
    const placeholders = ids.map(() => '?').join(',');

    sessionDB.prepare(`UPDATE messages SET read_at=? WHERE id IN (${placeholders})`).run(now, ...ids);

    const updatedRows = sessionDB.prepare(
      `SELECT * FROM messages WHERE id IN (${placeholders}) ORDER BY time ASC`
    ).all(...ids) as MessageRow[];

    console.log(`[消息已读] ${readerUid} 已读来自 ${peerUid} 的 ${ids.length} 条消息`);

    return updatedRows.map(toMessagePayload);
  }

  function getConversationMessage(sessionDB: Database.Database, messageId: number, uid1: string, uid2: string): MessageRow | undefined {
    const stmt = sessionDB.prepare(
      'SELECT * FROM messages WHERE id=? AND ((sender=? AND receiver=?) OR (sender=? AND receiver=?))'
    );
    return stmt.get(messageId, uid1, uid2, uid2, uid1) as MessageRow | undefined;
  }

  function previewContent(content: unknown, maxLength = 36): string {
    const text = String(content || '').replace(/\s+/g, ' ').trim();
    if (text.length <= maxLength) {
      return text;
    }
    return `${text.slice(0, maxLength)}...`;
  }

  function cleanupOrphanedDBFiles(): void {
    if (!fs.existsSync(GUEST_CHAT_DB_DIR)) return;

    const files = fs.readdirSync(GUEST_CHAT_DB_DIR);
    const now = Date.now();
    let deletedCount = 0;

    files.forEach(file => {
      if (!file.endsWith('.db')) return;

      const filePath = path.join(GUEST_CHAT_DB_DIR, file);
      try {
        const stat = fs.statSync(filePath);
        const fileAgeMs = stat.birthtimeMs || stat.ctimeMs;

        if (now - fileAgeMs > UID_LIFETIME) {
          try {
            fs.unlinkSync(filePath);
            deletedCount++;
            console.log('[启动清理] 删除过期数据库:', file);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
              console.error('[启动清理] 删除失败:', file, (err as Error).message);
            }
          }
        }
      } catch (err) {
        console.error('[启动清理] 检查文件失败:', file, (err as Error).message);
      }
    });

    if (deletedCount > 0) {
      console.log(`[启动清理] 共清理 ${deletedCount} 个过期数据库文件`);
    }
  }

  ensureDBDirExists();

  return {
    getSessionDB,
    openReadonlySessionDB,
    collectFileKeys,
    closeSessionDB,
    closeAllSessionDBs,
    purgeFriendChat,
    deleteSessionDBFile,
    listMessageFilesWithCount,
    deleteAllSessionDBsForUID,
    cleanupOrphanedDBFiles,
    toMessagePayload,
    getQuotedMessage,
    updateMessagesReadState,
    getConversationMessage,
    previewContent
  };
}
