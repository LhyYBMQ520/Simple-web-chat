import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { DB_DIR, FILE_RETENTION_DAYS, UPLOAD_URL_EXPIRY } from '../config/constants.js';
import type { StorageService } from './storage-service.js';

const DAY = 86_400_000;
export const CLEANUP_INTERVAL = 5 * 60_000;
const UPLOAD_GRACE = 60 * 60_000;

interface Attachment {
  file_key: string;
  name: string;
  uploader: string | null;
  peer: string | null;
  state: 'pending' | 'active' | 'deleting' | 'deleted';
  size: number | null;
  message_id: number | null;
  confirmed_at: number | null;
  expires_at: number | null;
  upload_deadline: number;
}

export function createAttachmentService(storage: StorageService, directory = path.join(DB_DIR, 'attachments')) {
  fs.mkdirSync(directory, { recursive: true });
  const filename = path.join(directory, 'attachments.db');
  const db = new Database(filename);
  db.exec(`CREATE TABLE IF NOT EXISTS attachments (
    file_key TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', uploader TEXT, peer TEXT,
    state TEXT NOT NULL CHECK(state IN ('pending','active','deleting','deleted')),
    upload_deadline INTEGER NOT NULL DEFAULT 0, size INTEGER, confirmed_at INTEGER,
    expires_at INTEGER, message_id INTEGER, retry_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS attachment_expiry ON attachments(expires_at) WHERE state='active';
  CREATE INDEX IF NOT EXISTS attachment_pending ON attachments(upload_deadline) WHERE state='pending';
  CREATE INDEX IF NOT EXISTS attachment_pair ON attachments(uploader, peer);
  CREATE INDEX IF NOT EXISTS attachment_retry ON attachments(retry_at) WHERE state='deleting'`);

  function get(key: string) {
    return db.prepare('SELECT * FROM attachments WHERE file_key=?').get(key) as Attachment | undefined;
  }

  function register(key: string, name: string, uploader: string, peer: string) {
    db.prepare(`INSERT INTO attachments(file_key,name,uploader,peer,state,upload_deadline)
      VALUES(?,?,?,?,'pending',?)`).run(key, name, uploader, peer, Date.now() + UPLOAD_URL_EXPIRY * 1000 + UPLOAD_GRACE);
  }

  function forConfirmation(key: string, uploader: string, peer: string) {
    const row = get(key);
    if (!row || row.uploader !== uploader || row.peer !== peer) throw new Error('附件与上传者或会话不匹配');
    if (!(row.state === 'pending' && row.upload_deadline > Date.now()) &&
        !(row.state === 'active' && (row.expires_at === null || row.expires_at > Date.now()))) throw new Error('附件已失效');
    return row;
  }

  const attached = new WeakSet<Database.Database>();
  function confirm(chat: Database.Database, key: string, uploader: string, peer: string, size: number,
    insertMessage: (file: Attachment, now: number, expiresAt: number) => number) {
    const row = forConfirmation(key, uploader, peer);
    if (row.message_id !== null) return { id: row.message_id, created: false };
    // Commit the message and its attachment binding together, including on process restart.
    if (!attached.has(chat)) {
      chat.prepare('ATTACH DATABASE ? AS registry').run(filename);
      attached.add(chat);
    }
    return chat.transaction(() => {
      const now = Date.now();
      const expiresAt = now + FILE_RETENTION_DAYS * DAY;
      const id = insertMessage(row, now, expiresAt);
      const result = chat.prepare(`UPDATE registry.attachments SET state='active',size=?,confirmed_at=?,expires_at=?,message_id=?
        WHERE file_key=? AND state='pending' AND upload_deadline>?`).run(size, now, expiresAt, id, key, now);
      if (!result.changes) throw new Error('附件状态已变更');
      return { id, created: true };
    })();
  }

  // Unregistered keys only enter this queue through an explicit delete of an existing message.
  function enqueueDelete(key: string) {
    db.prepare(`INSERT INTO attachments(file_key,state) VALUES(?,'deleting')
      ON CONFLICT(file_key) DO UPDATE SET state='deleting',retry_at=0 WHERE state IN ('active','pending')`).run(key);
  }

  function enqueueChatDelete(a: string, b: string) {
    db.prepare(`UPDATE attachments SET state='deleting',retry_at=0
      WHERE state IN ('active','pending') AND ((uploader=? AND peer=?) OR (uploader=? AND peer=?))`).run(a, b, b, a);
  }

  const enqueueLegacyDeletes: (keys: string[]) => void = db.transaction((keys: string[]) => {
    // A legacy message must not delete a registered object owned by another conversation.
    const legacy = db.prepare("INSERT OR IGNORE INTO attachments(file_key,state) VALUES(?,'deleting')");
    for (const key of keys) legacy.run(key);
  });

  const running = new Map<string, Promise<boolean>>();
  function deleteQueued(key: string): Promise<boolean> {
    const existing = running.get(key);
    if (existing) return existing;
    const row = get(key);
    if (!row || row.state !== 'deleting') return Promise.resolve(row?.state === 'deleted');
    const task = (async () => {
      try {
        if (!storage.isConfigured()) throw new Error('对象存储未配置');
        await storage.deleteFile(key);
      } catch (error) {
        if ((error as { name?: string }).name !== 'NoSuchKey') {
          db.prepare('UPDATE attachments SET retry_at=? WHERE file_key=?').run(Date.now() + CLEANUP_INTERVAL, key);
          console.error('[附件清理] 稍后重试', key, (error as Error).message);
          return false;
        }
      }
      // A recently issued PUT can still finish after a recall. Delete again after its grace period.
      if (Date.now() < row.upload_deadline) {
        db.prepare('UPDATE attachments SET retry_at=? WHERE file_key=?').run(row.upload_deadline, key);
      } else {
        db.prepare("UPDATE attachments SET state='deleted' WHERE file_key=?").run(key);
      }
      return true;
    })().finally(() => running.delete(key));
    running.set(key, task);
    return task;
  }

  let sweeping = false;
  async function sweep() {
    if (sweeping) return;
    sweeping = true;
    try {
      const now = Date.now();
      db.prepare("UPDATE attachments SET state='deleting' WHERE state='active' AND expires_at<=?").run(now);
      db.prepare("UPDATE attachments SET state='deleting' WHERE state='pending' AND upload_deadline<=?").run(now);
      for (;;) {
        const rows = db.prepare("SELECT file_key FROM attachments WHERE state='deleting' AND retry_at<=? ORDER BY retry_at LIMIT 50").all(now) as { file_key: string }[];
        if (!rows.length) break;
        for (const row of rows) await deleteQueued(row.file_key);
      }
    } finally { sweeping = false; }
  }
  return { register, get, forConfirmation, confirm, enqueueDelete, enqueueChatDelete, enqueueLegacyDeletes, deleteQueued, sweep, close: (): void => { db.close(); } };
}
export type AttachmentService = ReturnType<typeof createAttachmentService>;
