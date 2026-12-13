import type { AttachmentService } from '../services/attachment-service.js';
import { MAX_FILE_SIZE } from '../config/constants.js';
import { WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { UIDService } from '../services/uid-service.js';
import type { SessionDBService } from '../services/session-db-service.js';
import type { StorageService } from '../services/storage-service.js';
import type { AccountService } from '../services/account-service.js';
import {
  handleCallRequest,
  handleCallAccept,
  handleCallReject,
  handleCallEnd,
  handleCallMediaState,
  handleCallRestart,
  handleCallOffer,
  handleCallAnswer,
  handleIceCandidate,
  cleanupCallTracking
} from './signaling-handler.js';

export interface ClientInfo {
  ws: WebSocket;
  status: string;
  expiresAt: number | null;
  activeChat: string | null;
  identityType: 'guest' | 'permanent';
  accountId?: string;
  connectedAt: number;
  ip?: string;
}

export interface ConnectionHandlerDeps {
  clients: Map<string, ClientInfo>;
  broadcastOnline: () => void;
  uidService: UIDService;
  dbService: SessionDBService;
  storageService: StorageService;
  attachments: AttachmentService;
  accountService: AccountService;
  sweepAttachments: () => void;
  adminRegister: (token: string, ws: WebSocket) => boolean;
  adminNotify: (topic: 'accounts' | 'chats' | 'uids' | 'monitor' | 'logs') => void;
}

type WSMessage =
  | { type: 'ping'; clientTime?: unknown }
  | { type: 'adminBind'; token?: unknown }
  | { type: 'bind'; uid: string; authToken?: string }
  | { type: 'syncConversations'; conversations?: unknown }
  | { type: 'updateConversation'; peerId?: unknown; remark?: unknown; lastMessageTime?: unknown }
  | { type: 'deleteConversation'; peerId?: unknown }
  | { type: 'updateRemark'; peerId?: unknown; remark?: unknown }
  | { type: 'request'; to: string }
  | { type: 'accept'; from: string }
  | { type: 'ignore'; from: string }
  | { type: 'deleteFriend'; peerId: string }
  | { type: 'getHistory'; with: string }
  | { type: 'activeChat'; with?: string }
  | { type: 'message'; to: string; content: unknown; quoteId?: unknown }
  | { type: 'file_message'; to: string; msgType: unknown; content: unknown; quoteId?: unknown }
  | { type: 'editMessage'; messageId: unknown; to: string; content: unknown }
  | { type: 'recallMessage'; messageId: unknown; to: string }
  | { type: 'callRequest'; to: string; callType: unknown }
  | { type: 'callAccept'; from: string }
  | { type: 'callReject'; from: string; reason?: unknown }
  | { type: 'callEnd'; to: string }
  | { type: 'callMediaState'; to: string; mediaType: unknown; reason?: unknown }
  | { type: 'callRestart'; to: string }
  | { type: 'callOffer'; to: string; sdp: unknown }
  | { type: 'callAnswer'; to: string; sdp: unknown }
  | { type: 'iceCandidate'; to: string; candidate: unknown };

export function createConnectionHandler({ clients, broadcastOnline, uidService, dbService, storageService, attachments, accountService, sweepAttachments, adminRegister, adminNotify }: ConnectionHandlerDeps) {
  function registerClient(id: string, client: ClientInfo) {
    const previous = clients.get(id)?.ws;
    clients.set(id, client);
    // Only a successfully bound page can take over. The old close handler checks socket ownership.
    if (previous && previous.readyState === WebSocket.OPEN) {
      previous.send(JSON.stringify({ type: 'sessionReplaced' }));
      previous.close(4001, 'session replaced');
    }
  }

  return (ws: WebSocket, req: IncomingMessage): void => {
    let uid: string | undefined;

    const forwarded = req.headers['x-forwarded-for'];
    const ip = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim() || req.socket.remoteAddress;
    console.log(`[连接建立] IP: ${ip}`);

    ws.on('message', async data => {
      try {
        const msg: WSMessage = JSON.parse(data.toString());

        if (msg.type === 'ping') {
          const clientTime = Number(msg.clientTime);
          ws.send(JSON.stringify({
            type: 'pong',
            clientTime: Number.isFinite(clientTime) ? clientTime : null,
            serverTime: Date.now()
          }));
          return;
        }

        if (msg.type === 'adminBind') {
          const token = typeof msg.token === 'string' ? msg.token : '';
          const ok = adminRegister(token, ws);
          ws.send(JSON.stringify({ type: 'adminBindResult', success: ok }));
          return;
        }

        if (msg.type === 'bind') {
          if (uid || typeof msg.uid !== 'string' || !msg.uid) return;
          const isPermanent = msg.uid.startsWith('p_');
          if (isPermanent) {
            if (typeof msg.authToken !== 'string' || !accountService.verifySession(msg.authToken, msg.uid)) {
              ws.send(JSON.stringify({ type: 'bindResult', success: false, reason: 'account_auth_failed', message: '永久账号认证已失效，请重新登录' }));
              return;
            }
            uid = msg.uid;
            registerClient(uid, { ws, status: 'permanent', expiresAt: null, activeChat: null, identityType: 'permanent', accountId: uid, connectedAt: Date.now(), ip });
            const profile = accountService.getAccount(uid);
            const conversations = accountService.getConversations(uid);
            ws.send(JSON.stringify({ type: 'bindResult', success: true, ttl: null, status: 'permanent',
              identityType: 'permanent', profile, conversations, ...accountService.getContacts(uid) }));
            for (const [peerId, peer] of clients) {
              if (peerId !== uid && peer.identityType === 'permanent' && peer.ws.readyState === WebSocket.OPEN) {
                const peerProfile = accountService.getAccount(peerId);
                if (peerProfile) ws.send(JSON.stringify({ type: 'profile', profile: peerProfile }));
              }
            }
            if (profile) {
              for (const [peerId, peer] of clients) {
                if (peerId !== uid && peer.identityType === 'permanent' && peer.ws.readyState === WebSocket.OPEN) {
                  peer.ws.send(JSON.stringify({ type: 'profile', profile }));
                }
              }
            }
            broadcastOnline();
            adminNotify('monitor');
            return;
          }
          const uidStatus = uidService.registerUID(msg.uid);

          if (!uidStatus.valid) {
            ws.send(JSON.stringify({
              type: 'bindResult',
              success: false,
              reason: 'uid_expired',
              message: '您的 UID 已过期，请刷新页面生成新的 UID'
            }));
            console.log(`[绑定失败] UID: ${msg.uid} 已过期 | IP: ${ip}`);
            return;
          }

          uid = msg.uid;
          const uidInfo = uidService.getUIDInfo(uid);
          registerClient(uid, {
            ws,
            status: uidStatus.status,
            expiresAt: uidInfo ? uidInfo.expiresAt : null,
            activeChat: null,
            identityType: 'guest',
            connectedAt: Date.now(),
            ip
          });

          ws.send(JSON.stringify({
            type: 'bindResult',
            success: true,
            ttl: uidStatus.ttl,
            status: uidStatus.status,
            identityType: 'guest'
          }));

          console.log(`[绑定成功] UID: ${uid} | 状态: ${uidStatus.status} | 剩余: ${Math.floor(uidStatus.ttl / 1000)}秒 | IP: ${ip}`);
          broadcastOnline();
          adminNotify('monitor');
          adminNotify('uids');
          return;
        }

        if (!uid || clients.get(uid)?.ws !== ws) {
          ws.send(JSON.stringify({ type: 'error', message: '请重新连接并完成身份验证' }));
          return;
        }
        // 按操作选取实际使用的对端，避免附带其他字段绕过校验。
        const peerId = msg.type === 'getHistory' || msg.type === 'activeChat' ? msg.with
          : msg.type === 'accept' || msg.type === 'ignore' || msg.type === 'callAccept' || msg.type === 'callReject' ? msg.from
          : 'to' in msg ? msg.to : undefined;
        const attachmentKey = msg.type === 'file_message' ? (msg.content as {fileKey?: unknown} | null)?.fileKey : undefined;
        const fileKey = typeof attachmentKey === 'string' ? attachmentKey : undefined;
        const permanent = uid.startsWith('p_');
        if (msg.type === 'deleteFriend') {
          const peer = msg.peerId;
          try {
            if (!permanent || typeof peer !== 'string' || !accountService.deleteFriend(uid, peer)) {
              ws.send(JSON.stringify({ type: 'error', message: '只能删除已添加的好友' }));
              return;
            }
          } catch (error) {
            console.error('[删除好友]', error);
            ws.send(JSON.stringify({ type: 'error', message: '删除好友失败，请稍后重试' }));
            return;
          }
          sweepAttachments();
          for (const [id, other] of [[uid, peer], [peer, uid]]) {
            const client = clients.get(id);
            if (!client) continue;
            if (client.activeChat === other) client.activeChat = null;
            if (client.ws.readyState === WebSocket.OPEN) {
              client.ws.send(JSON.stringify({ type: 'contactDeleted', peer: other }));
            }
          }
          adminNotify('accounts');
          adminNotify('chats');
          return;
        }
        if (permanent && (msg.type === 'request' || msg.type === 'accept' || msg.type === 'ignore')) {
          const peer = typeof peerId === 'string' ? peerId : '';
          let result;
          try {
            result = accountService.handleFriend(uid, peer, msg.type);
          } catch (err) {
            console.error('[好友申请]', err);
            result = 'failed';
          }
          const target = clients.get(peer)?.ws;
          if (result === 'accepted') {
            ws.send(JSON.stringify({ type: 'accepted', from: peer, profile: accountService.getAccount(peer) }));
            if (target?.readyState === WebSocket.OPEN) {
              target.send(JSON.stringify({ type: 'accepted', from: uid, profile: accountService.getAccount(uid) }));
            }
            adminNotify('accounts');
          } else {
            ws.send(JSON.stringify({ type: 'friendResult', action: msg.type, peer, result }));
            if (result === 'sent' && target?.readyState === WebSocket.OPEN) {
              target.send(JSON.stringify({ type: 'request', from: uid, profile: accountService.getAccount(uid) }));
            }
          }
          return;
        }

        if (msg.type === 'ignore') return;
        if (typeof peerId === 'string' && peerId.startsWith('p_') !== permanent) {
          ws.send(JSON.stringify({ type: 'error', fileKey, message: '不允许跨账号类型通信' }));
          return;
        }
        if (permanent && msg.type !== 'syncConversations' && msg.type !== 'updateConversation'
            && msg.type !== 'deleteConversation' && msg.type !== 'updateRemark'
            && !(msg.type === 'activeChat' && !peerId)) {
          const history = msg.type === 'getHistory' || msg.type === 'activeChat';
          if (!peerId || typeof peerId !== 'string' || (!accountService.areFriends(uid, peerId)
              && !(history && accountService.hasConversation(uid, peerId)))) {
            ws.send(JSON.stringify({ type: 'error', fileKey, message: '请先添加对方为好友' }));
            return;
          }
        }

        if (msg.type === 'syncConversations') {
          if (!uid || !uid.startsWith('p_') || !clients.has(uid)) return;
          if (!Array.isArray(msg.conversations)) return;
          for (const item of msg.conversations) {
            if (!item || typeof item.peerId !== 'string' || !accountService.areFriends(uid, item.peerId)) continue;
            const remark = item.remark === undefined || item.remark === null ? null : String(item.remark).trim();
            const lastMessageTime = Number(item.lastMessageTime);
            accountService.upsertConversation(uid, item.peerId, remark, Number.isFinite(lastMessageTime) ? lastMessageTime : null);
          }
          const conversations = accountService.getConversations(uid);
          ws.send(JSON.stringify({ type: 'conversations', conversations }));
          return;
        }

        if (msg.type === 'updateConversation') {
          if (!uid || !uid.startsWith('p_') || !clients.has(uid)) return;
          const peerId = typeof msg.peerId === 'string' ? msg.peerId : null;
          if (!peerId || !accountService.areFriends(uid, peerId)) return;
          const remark = msg.remark === undefined || msg.remark === null ? null : String(msg.remark).trim();
          const lastMessageTime = Number(msg.lastMessageTime);
          accountService.upsertConversation(uid, peerId, remark, Number.isFinite(lastMessageTime) ? lastMessageTime : null);
          return;
        }

        if (msg.type === 'deleteConversation') {
          if (!uid || !uid.startsWith('p_') || !clients.has(uid)) return;
          const peerId = typeof msg.peerId === 'string' ? msg.peerId : null;
          if (!peerId) return;
          accountService.deleteConversation(uid, peerId);
          return;
        }

        if (msg.type === 'updateRemark') {
          if (!uid || !uid.startsWith('p_') || !clients.has(uid)) return;
          const peerId = typeof msg.peerId === 'string' ? msg.peerId : null;
          if (!peerId || !accountService.hasConversation(uid, peerId)) return;
          const remark = msg.remark === undefined || msg.remark === null ? null : String(msg.remark).trim();
          if (remark !== null && remark.length > 20) return;
          accountService.updateRemark(uid, peerId, remark);
          return;
        }

        if (msg.type === 'request') {
          if (!uid || uidService.isUIDExpired(uid)) {
            ws.send(JSON.stringify({ type: 'error', message: '您的 UID 已过期' }));
            return;
          }

          console.log(`[请求连接] ${uid} -> ${msg.to}`);
          const target = clients.get(msg.to);

          if (target && target.identityType !== (uid.startsWith('p_') ? 'permanent' : 'guest')) {
            ws.send(JSON.stringify({ type: 'error', message: '游客账号只能连接游客账号，永久账号只能连接永久账号' }));
            return;
          }

          if (target && !uidService.isUIDExpired(msg.to) && target.ws.readyState === WebSocket.OPEN) {
            target.ws.send(JSON.stringify({ type: 'request', from: uid }));
          } else {
            ws.send(JSON.stringify({ type: 'error', message: '对方 UID 已过期或离线' }));
          }
        }

        if (msg.type === 'accept') {
          if (!uid || uidService.isUIDExpired(uid)) {
            ws.send(JSON.stringify({ type: 'error', message: '您的 UID 已过期' }));
            return;
          }

          console.log(`[同意连接] ${uid} <-> ${msg.from}`);
          const target = clients.get(msg.from);

          if (target && target.identityType !== (uid.startsWith('p_') ? 'permanent' : 'guest')) {
            ws.send(JSON.stringify({ type: 'error', message: '不允许跨账号类型建立会话' }));
            return;
          }

          if (target && !uidService.isUIDExpired(msg.from) && target.ws.readyState === WebSocket.OPEN) {
            target.ws.send(JSON.stringify({ type: 'accepted', from: uid }));
          }
          ws.send(JSON.stringify({ type: 'accepted', from: msg.from }));
        }

        if (msg.type === 'getHistory') {
          if (!uid || uidService.isUIDExpired(uid)) {
            ws.send(JSON.stringify({ type: 'error', message: '您的 UID 已过期' }));
            return;
          }

          const sessionDB = dbService.getSessionDB(uid, msg.with);
          const readUpdates = dbService.updateMessagesReadState(sessionDB, uid, msg.with);
          const history = sessionDB.prepare('SELECT * FROM messages WHERE (sender=? AND receiver=?) OR (sender=? AND receiver=?) ORDER BY time ASC');
          const list = history.all(uid, msg.with, msg.with, uid).map(row => {
            const payload = dbService.toMessagePayload(row as Parameters<typeof dbService.toMessagePayload>[0]);
            if (payload.quoteId !== null) {
              payload.quoteMessage = dbService.getQuotedMessage(sessionDB, payload.quoteId);
            }
            return payload;
          });

          ws.send(JSON.stringify({ type: 'history', list }));

          if (readUpdates.length > 0) {
            const target = clients.get(msg.with);
            if (target && !uidService.isUIDExpired(msg.with) && target.ws.readyState === WebSocket.OPEN) {
              target.ws.send(JSON.stringify({ type: 'messagesRead', messages: readUpdates }));
            }
          }
        }

        if (msg.type === 'activeChat') {
          if (!uid || !clients.has(uid)) {
            return;
          }

          const clientInfo = clients.get(uid)!;
          clientInfo.activeChat = typeof msg.with === 'string' && msg.with.trim() ? msg.with.trim() : null;

          if (clientInfo.activeChat) {
            console.log(`[会话激活] ${uid} 正在查看与 ${clientInfo.activeChat} 的会话`);
          }
        }

        if (msg.type === 'message') {
          if (!uid || uidService.isUIDExpired(uid)) {
            ws.send(JSON.stringify({ type: 'error', message: '您的 UID 已过期，无法发送消息' }));
            return;
          }

          if (!msg.to) {
            ws.send(JSON.stringify({ type: 'error', message: '接收方不能为空' }));
            return;
          }

          const content = typeof msg.content === 'string' ? msg.content.trim() : '';
          if (!content) {
            ws.send(JSON.stringify({ type: 'error', message: '消息内容不能为空' }));
            return;
          }

          const quoteId = Number.isInteger(Number(msg.quoteId)) && Number(msg.quoteId) > 0 ? Number(msg.quoteId) : null;
          let quoteMessage = null;

          const sessionDB = dbService.getSessionDB(uid, msg.to);

          if (quoteId !== null) {
            quoteMessage = dbService.getQuotedMessage(sessionDB, quoteId);
            if (!quoteMessage) {
              ws.send(JSON.stringify({ type: 'error', message: '引用的消息不存在' }));
              return;
            }
          }


          const now = Date.now();
          const target = clients.get(msg.to);
          const receiverIsActive = !!(
            target &&
            !uidService.isUIDExpired(msg.to) &&
            target.ws.readyState === WebSocket.OPEN &&
            target.activeChat === uid
          );
          const readAt = receiverIsActive ? now : null;

          const insert = sessionDB.prepare('INSERT INTO messages (sender,receiver,content,time,status,edited_at,read_at,msg_type,quote_id) VALUES (?,?,?,?,?,?,?,?,?)');
          const result = insert.run(uid, msg.to, content, now, 'normal', null, readAt, 'text', quoteId);

          if (uid.startsWith('p_') && msg.to.startsWith('p_')) {
            accountService.upsertConversation(uid, msg.to, undefined, now);
            accountService.upsertConversation(msg.to, uid, undefined, now);
          }

          const messagePayload = {
            id: Number(result.lastInsertRowid),
            sender: uid,
            receiver: msg.to,
            content,
            time: now,
            status: 'normal',
            editedAt: null,
            readAt,
            msgType: 'text',
            quoteId,
            quoteMessage
          };

          ws.send(JSON.stringify({ type: 'msg', message: messagePayload }));

          if (target && !uidService.isUIDExpired(msg.to) && target.ws.readyState === WebSocket.OPEN) {
            target.ws.send(JSON.stringify({ type: 'msg', message: messagePayload }));
          }
          adminNotify('chats');
        }

        if (msg.type === 'file_message') {
          const sender = uid;
          const peer = msg.to;
          if (!sender || typeof peer !== 'string' || clients.get(sender)?.ws !== ws || uidService.isUIDExpired(sender)) {
            ws.send(JSON.stringify({ type: 'error', fileKey, message: '上传身份已失效' }));
            return;
          }
          try {
            const key = fileKey;
            if (typeof key !== 'string') throw new Error('缺少附件标识');
            const upload = attachments.forConfirmation(key, sender, peer);
            const object = upload.state === 'pending' ? await storageService.getObjectInfo(key) : null;
            if (clients.get(sender)?.ws !== ws || uid !== sender || uidService.isUIDExpired(sender)) return;
            if (permanent && !accountService.areFriends(sender, peer)) throw new Error('好友关系已解除');
            if (object && object.size > MAX_FILE_SIZE) throw new Error('附件实际大小超出限制');
            const chat = dbService.getSessionDB(sender, peer);
            const target = clients.get(peer);
            const confirmation = attachments.confirm(chat, key, sender, peer, object?.size ?? upload.size!, (file, now, expiresAt) => {
              const type = msg.msgType === 'image' && object?.contentType.startsWith('image/') ? 'image' : 'file';
              const quote = Number(msg.quoteId) || null;
              if (quote && !dbService.getQuotedMessage(chat, quote)) throw new Error('引用的消息不存在');
              const content = JSON.stringify({ name: file.name, size: object!.size, fileKey: key, expiresAt,
                url: '/api/download?preview=1&key=' + encodeURIComponent(key) });
              const readAt = target?.activeChat === sender && target.ws.readyState === WebSocket.OPEN ? now : null;
              return Number(chat.prepare('INSERT INTO messages(sender,receiver,content,time,read_at,msg_type,file_key,quote_id) VALUES (?,?,?,?,?,?,?,?)')
                .run(sender, peer, content, now, readAt, type, key, quote).lastInsertRowid);
            });
            const row = dbService.getConversationMessage(chat, confirmation.id, sender, peer);
            if (!row) throw new Error('附件消息已删除');
            const message = dbService.toMessagePayload(row);
            if (message.quoteId) message.quoteMessage = dbService.getQuotedMessage(chat, message.quoteId);
            const event = JSON.stringify({ type: 'msg', message });
            if (confirmation.created && sender.startsWith('p_')) {
              accountService.upsertConversation(sender, peer, undefined, message.time);
              accountService.upsertConversation(peer, sender, undefined, message.time);
            }
            ws.send(event);
            if (confirmation.created) {
              if (target?.ws.readyState === WebSocket.OPEN && !uidService.isUIDExpired(peer)) target.ws.send(event);
              adminNotify('chats');
            }
          } catch (error) {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'error', fileKey, message: '附件确认失败：' + (error as Error).message }));
          }
          return;
        }

        if (msg.type === 'editMessage') {
          if (!uid || uidService.isUIDExpired(uid)) {
            ws.send(JSON.stringify({ type: 'error', message: '您的 UID 已过期，无法编辑消息' }));
            return;
          }

          const messageId = Number(msg.messageId);
          const newContent = typeof msg.content === 'string' ? msg.content.trim() : '';

          console.log(`[消息编辑请求] ${uid} -> ${msg.to || '未知目标'} | 消息ID: ${messageId || '无效'}`);

          if (!Number.isInteger(messageId) || messageId <= 0 || !msg.to) {
            ws.send(JSON.stringify({ type: 'error', message: '编辑参数无效' }));
            return;
          }

          if (!newContent) {
            ws.send(JSON.stringify({ type: 'error', message: '编辑内容不能为空' }));
            return;
          }

          const sessionDB = dbService.getSessionDB(uid, msg.to);
          const row = dbService.getConversationMessage(sessionDB, messageId, uid, msg.to);

          if (!row) {
            ws.send(JSON.stringify({ type: 'error', message: '消息不存在或不在当前会话中' }));
            return;
          }

          if (row.sender !== uid) {
            ws.send(JSON.stringify({ type: 'error', message: '只能编辑自己发送的消息' }));
            return;
          }

          if ((row.status || 'normal') === 'recalled') {
            ws.send(JSON.stringify({ type: 'error', message: '已撤回消息不能编辑' }));
            return;
          }

          const editedAt = Date.now();
          const update = sessionDB.prepare('UPDATE messages SET content=?, edited_at=? WHERE id=?');
          update.run(newContent, editedAt, messageId);

          const updatedPayload = dbService.toMessagePayload({
            ...row,
            content: newContent,
            edited_at: editedAt,
            status: row.status || 'normal'
          });
          if (updatedPayload.quoteId !== null) {
            updatedPayload.quoteMessage = dbService.getQuotedMessage(sessionDB, updatedPayload.quoteId);
          }
          const eventPayload = JSON.stringify({ type: 'messageEdited', message: updatedPayload });

          ws.send(eventPayload);

          const target = clients.get(msg.to);
          if (target && !uidService.isUIDExpired(msg.to) && target.ws.readyState === WebSocket.OPEN) {
            target.ws.send(eventPayload);
          }
          adminNotify('chats');

        }

        if (msg.type === 'recallMessage') {
          if (!uid || uidService.isUIDExpired(uid)) {
            ws.send(JSON.stringify({ type: 'error', message: '您的 UID 已过期，无法撤回消息' }));
            return;
          }

          const messageId = Number(msg.messageId);
          console.log(`[消息撤回请求] ${uid} -> ${msg.to || '未知目标'} | 消息ID: ${messageId || '无效'}`);

          if (!Number.isInteger(messageId) || messageId <= 0 || !msg.to) {
            ws.send(JSON.stringify({ type: 'error', message: '撤回参数无效' }));
            return;
          }

          const sessionDB = dbService.getSessionDB(uid, msg.to);
          const row = dbService.getConversationMessage(sessionDB, messageId, uid, msg.to);

          if (!row) {
            ws.send(JSON.stringify({ type: 'error', message: '消息不存在或不在当前会话中' }));
            return;
          }

          if (row.sender !== uid) {
            ws.send(JSON.stringify({ type: 'error', message: '只能撤回自己发送的消息' }));
            return;
          }

          if ((row.status || 'normal') !== 'recalled') {
            const update = sessionDB.prepare("UPDATE messages SET content='[消息已撤回]', status='recalled', edited_at=NULL WHERE id=?");
            if (row.file_key) attachments.enqueueDelete(row.file_key);
            update.run(messageId);

            if ((row.msg_type === 'image' || row.msg_type === 'file') && row.file_key) {
              attachments.deleteQueued(row.file_key).catch(err =>
                console.error('[消息撤回] 删除 R2 文件失败:', row.file_key, (err as Error).message)
              );
              console.log(`[消息撤回] 已请求删除 R2 文件: ${row.file_key}`);
            }
          }

          const recalledPayload = dbService.toMessagePayload({
            ...row,
            content: '[消息已撤回]',
            status: 'recalled',
            edited_at: null
          });
          const eventPayload = JSON.stringify({ type: 'messageRecalled', message: recalledPayload });

          ws.send(eventPayload);

          const target = clients.get(msg.to);
          if (target && !uidService.isUIDExpired(msg.to) && target.ws.readyState === WebSocket.OPEN) {
            target.ws.send(eventPayload);
          }
          adminNotify('chats');

        }

        if (msg.type === 'callRequest') {
          if (!uid || uidService.isUIDExpired(uid)) {
            ws.send(JSON.stringify({ type: 'error', message: '您的 UID 已过期' }));
            return;
          }
          handleCallRequest({ clients, uidService }, uid, msg);
          return;
        }

        if (msg.type === 'callAccept') {
          if (!uid || uidService.isUIDExpired(uid)) {
            ws.send(JSON.stringify({ type: 'error', message: '您的 UID 已过期' }));
            return;
          }
          handleCallAccept({ clients, uidService }, uid, msg);
          return;
        }

        if (msg.type === 'callReject') {
          if (!uid || uidService.isUIDExpired(uid)) {
            return;
          }
          handleCallReject({ clients, uidService }, uid, msg);
          return;
        }

        if (msg.type === 'callEnd') {
          if (!uid) return;
          handleCallEnd({ clients, uidService }, uid, msg);
          return;
        }

        if (msg.type === 'callMediaState') {
          if (!uid || uidService.isUIDExpired(uid)) return;
          handleCallMediaState({ clients, uidService }, uid, msg);
          return;
        }

        if (msg.type === 'callRestart') {
          if (!uid || uidService.isUIDExpired(uid)) return;
          handleCallRestart({ clients, uidService }, uid, msg);
          return;
        }

        if (msg.type === 'callOffer') {
          if (!uid) return;
          handleCallOffer({ clients, uidService }, uid, msg);
          return;
        }

        if (msg.type === 'callAnswer') {
          if (!uid) return;
          handleCallAnswer({ clients, uidService }, uid, msg);
          return;
        }

        if (msg.type === 'iceCandidate') {
          if (!uid) return;
          handleIceCandidate({ clients, uidService }, uid, msg);
        }
      } catch (e) {
        console.error('[错误]', (e as Error).message);
      }
    });

    ws.on('close', () => {
      console.log(`[连接断开] UID: ${uid || '未绑定'} | IP: ${ip}`);

      if (uid && clients.get(uid)?.ws === ws) {
        clients.delete(uid);
        cleanupCallTracking(uid, clients);
        broadcastOnline();
        adminNotify('monitor');
      }
    });
  };
}
