// Run after building with a Node version matching the installed better-sqlite3 binary.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { fork } = require('node:child_process');
const Database = require('better-sqlite3');
const WebSocket = require('ws');

// Each restart runs the real HTTP/WS server with its own SQLite directory and a random port.
if (process.argv.includes('--fixture')) {
  const listen = http.Server.prototype.listen;
  http.Server.prototype.listen = function (_port, callback) {
    return listen.call(this, 0, '127.0.0.1', () => { callback(); process.send(this.address().port); });
  };
  require(path.join(process.cwd(), 'dist/server.js'));
} else test('attachment confirmation, expiry, restart, cleanup retry and legacy downloads', { timeout: 30000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webchat-retention-'));
  fs.cpSync(path.resolve('dist'), path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  const objects = new Map();
  let rejectDelete = false;
  const storage = http.createServer(async (req, res) => {
    const key = new URL(req.url, 'http://localhost').pathname.replace(/^\/test-bucket\//, '');
    if (req.method === 'PUT') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      objects.set(key, Buffer.concat(chunks));
    } else if (req.method === 'DELETE') {
      if (rejectDelete) { res.writeHead(403); res.end(); return; }
      objects.delete(key);
    } else if (objects.has(key)) {
      res.setHeader('Content-Length', objects.get(key).length);
      res.setHeader('Content-Type', 'image/png');
    } else res.statusCode = 404;
    res.end();
  });
  storage.listen(0, '127.0.0.1');
  await once(storage, 'listening');
  let child, registry, base;
  async function start(days) {
    child = fork(__filename, ['--fixture'], { cwd: root, stdio: ['ignore','ignore','inherit','ipc'], env: {
      ...process.env, NODE_PATH: path.resolve('node_modules'), FILE_RETENTION_DAYS: String(days),
      STORAGE_ENDPOINT: 'http://127.0.0.1:' + storage.address().port, STORAGE_BUCKET: 'test-bucket',
      STORAGE_REGION: 'auto', STORAGE_ACCESS_KEY: 'test', STORAGE_SECRET_KEY: 'test', UPLOAD_URL_EXPIRY: '300'
    }});
    const [port] = await once(child, 'message');
    base = 'http://127.0.0.1:' + port;
  }
  async function stop() {
    if (child?.exitCode == null && child && !child.signalCode) {
      const done = once(child, 'exit'); child.kill(); await done;
    }
  }
  t.after(async () => {
    await stop(); registry?.close(); storage.closeAllConnections(); storage.close();
    fs.rmSync(root, { force: true, recursive: true });
  });
  async function bind(uid, authToken) {
    const socket = new WebSocket(base.replace('http:', 'ws:'));
    await once(socket, 'open');
    assert.equal((await command(socket, { type:'bind', uid, authToken }, ['bindResult'])).success, true);
    return socket;
  }
  function command(socket, payload, types) {
    return new Promise(resolve => {
      function onMessage(data) {
        const msg = JSON.parse(data);
        if (types.includes(msg.type)) { socket.off('message', onMessage); resolve(msg); }
      }
      socket.on('message', onMessage); socket.send(JSON.stringify(payload));
    });
  }
  async function upload(uid, to, authToken) {
    const response = await fetch(base + '/api/upload/presign', { method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({uid, to, authToken, fileName:'test.png', contentType:'image/png', fileSize:1}) });
    assert.equal(response.status, 200);
    const signed = await response.json();
    const put = await fetch(signed.uploadUrl, {method:'PUT', headers:{...signed.headers,'Content-Type':'image/png'},body:Buffer.from('sample')});
    assert.equal(put.status, 200);
    return signed;
  }
  const download = key => fetch(base + '/api/download?key=' + encodeURIComponent(key), {redirect:'manual'});
  const row = key => registry.prepare('SELECT * FROM attachments WHERE file_key=?').get(key);
  const waitFor = async predicate => {
    for (let n=0; n<150; n++) { if (predicate()) return; await new Promise(r=>setTimeout(r,20)); }
    assert.fail('cleanup did not reach expected state');
  };
  await start(14);
  registry = new Database(path.join(root,'db/attachments/attachments.db'));
  const permanentId = 'p_' + 'a'.repeat(24);
  const otherId = 'p_' + 'b'.repeat(24);
  const token = require('node:crypto').randomUUID();
  const accounts = new Database(path.join(root,'db/accounts/accounts.db'));
  accounts.prepare('INSERT INTO accounts(id,public_key,created_at,last_login_at) VALUES(?,?,?,?)').run(permanentId,'test-public-key',1,1);
  accounts.prepare('INSERT INTO accounts(id,public_key,created_at,last_login_at) VALUES(?,?,?,?)').run(otherId,'peer-public-key',1,1);
  accounts.prepare('INSERT INTO account_friendships VALUES(?,?,?,?)').run(permanentId,otherId,1,1);
  const damagedPeer = 'p_' + 'c'.repeat(24);
  accounts.prepare('INSERT INTO accounts(id,public_key,created_at,last_login_at) VALUES(?,?,1,1)').run(damagedPeer,'third-public-key');
  accounts.prepare('INSERT INTO account_friendships VALUES(?,?,1,1)').run(damagedPeer,permanentId);
  accounts.close();
  const sessions = new Database(path.join(root,'db/sessions/account-sessions.db'));
  sessions.prepare('INSERT INTO account_sessions(token_hash,account_id,expires_at,created_at) VALUES(?,?,?,?)')
    .run(require('node:crypto').createHash('sha256').update(token).digest('hex'),permanentId,Date.now()+60000,Date.now());
  sessions.close();
  const permanentSocket = await bind(permanentId,token);
  const permanentUpload = await upload(permanentId,otherId,token);
  const permanentMessage = await command(permanentSocket,{type:'file_message',to:otherId,msgType:'file',content:{fileKey:permanentUpload.fileKey}},['msg','error']);
  assert.equal(permanentMessage.type,'msg');
  assert.equal(row(permanentUpload.fileKey).expires_at-row(permanentUpload.fileKey).confirmed_at,14*86400000);
  const unfinished = await upload(permanentId,otherId,token);
  // A broken chat must not delay deletion of registered objects or affect another pair.
  const damagedPath = path.join(root,'db/account-chats',permanentId+','+damagedPeer+'.db');
  const damagedUpload = await upload(permanentId,damagedPeer,token);
  const damagedKey = damagedUpload.fileKey;
  const confirmedBeforeDamage = await command(permanentSocket,
    {type:'file_message',to:damagedPeer,msgType:'file',content:{fileKey:damagedKey}},['msg','error']);
  assert.equal(confirmedBeforeDamage.type,'msg');
  const pendingKey = (await upload(permanentId,damagedPeer,token)).fileKey;
  permanentSocket.terminate();
  await stop();
  const backup = fs.readFileSync(damagedPath);
  fs.writeFileSync(damagedPath,'invalid SQLite database');
  await start(14);
  const reconnected = await bind(permanentId,token);
  const result = await command(reconnected,{type:'deleteFriend',peerId:damagedPeer},['contactDeleted','error']);
  assert.equal(result.peer,damagedPeer);
  for (const k of [damagedKey,pendingKey]) assert.equal((await download(k)).status,410);
  await waitFor(()=>!objects.has(damagedKey) && !objects.has(pendingKey));
  assert.equal(row(permanentUpload.fileKey).state,'active');
  assert.equal(row(unfinished.fileKey).state,'pending');
  const requestAgain = {type:'request',to:damagedPeer};
  assert.equal((await command(reconnected,requestAgain,['friendResult'])).result,'cleaning');
  fs.writeFileSync(damagedPath,backup);
  const chatPath = path.join(root,'db/account-chats',permanentId+','+otherId+'.db');
  const oldKey = 'chat/old-attachment.png';
  objects.set(oldKey,Buffer.from('legacy'));
  const chat = new Database(chatPath);
  chat.prepare('INSERT INTO messages(sender,receiver,file_key) VALUES(?,?,?)').run(otherId,permanentId,oldKey);
  chat.close();
  rejectDelete = true;
  const removed = await command(reconnected,{type:'deleteFriend',peerId:otherId},['contactDeleted','error']);
  assert.equal(removed.peer,otherId);
  assert.ok(!fs.existsSync(chatPath));
  const deletedKeys = [permanentUpload.fileKey,unfinished.fileKey,oldKey];
  await waitFor(()=>deletedKeys.every(k=>row(k)?.retry_at>Date.now()));
  for (const k of deletedKeys) assert.equal((await download(k)).status,410);
  rejectDelete = false;
  registry.prepare("UPDATE attachments SET retry_at=0,upload_deadline=1 WHERE state='deleting'").run();
  assert.ok(!fs.existsSync(damagedPath));
  assert.equal((await command(reconnected,requestAgain,['friendResult'])).result,'sent');
  reconnected.terminate();
  const socket = await bind('alice');
  const signed = await upload('alice','bob');
  const key = signed.fileKey;
  const send = (to, source = socket) => command(source, {type:'file_message',to,msgType:'image',content:{fileKey:key}}, ['msg','error']);
  assert.equal((await download(key)).status,404);
  assert.equal((await send('charlie')).type,'error');
  const first = await send('bob');
  assert.equal(first.type,'msg',first.message);
  assert.equal(JSON.parse(first.message.content).size,6);
  assert.equal(row(key).expires_at-row(key).confirmed_at,14*86400000);
  assert.equal((await send('bob')).message.id,first.message.id);
  const preview = await fetch(base + signed.publicUrl,{redirect:'manual'});
  assert.equal(preview.status,307);
  assert.equal(new URL(preview.headers.get('location')).searchParams.get('response-content-disposition'),'inline');
  const orphan = await upload('alice','bob');
  const originalExpiry = row(key).expires_at;
  socket.terminate(); await stop(); await start(7);
  await waitFor(()=>deletedKeys.every(k=>row(k).state==='deleted' && !objects.has(k)));
  assert.equal(row(key).expires_at, originalExpiry);
  assert.equal(row(orphan.fileKey).state,'pending');
  const again = await bind('alice');
  const confirmed = await command(again,{type:'file_message',to:'bob',msgType:'file',content:{fileKey:orphan.fileKey}},['msg','error']);
  assert.equal(confirmed.type,'msg');
  assert.equal(row(orphan.fileKey).expires_at-row(orphan.fileKey).confirmed_at,7*86400000);
  await command(again,{type:'recallMessage',to:'bob',messageId:confirmed.message.id},['messageRecalled']);
  await waitFor(()=>!objects.has(orphan.fileKey));
  const pending = await upload('alice','bob');
  registry.prepare('UPDATE attachments SET expires_at=? WHERE file_key=?').run(Date.now()+15000,key);
  const ttl = Number(new URL((await download(key)).headers.get('location')).searchParams.get('X-Amz-Expires'));
  assert.ok(ttl > 0 && ttl <= 15);
  registry.prepare('UPDATE attachments SET expires_at=1,upload_deadline=1 WHERE file_key=?').run(key);
  assert.equal((await download(key)).status,410);
  assert.equal((await fetch(base+signed.publicUrl,{redirect:'manual'})).status,410);
  again.terminate(); await stop();
  fs.unlinkSync(path.join(root,'db/guest-chats/alice,bob.db'));
  registry.prepare('UPDATE attachments SET upload_deadline=1 WHERE file_key=?').run(pending.fileKey);
  const legacy='guest-chats/old-file.png'; objects.set(legacy,Buffer.from('old'));
  rejectDelete=true; await start(7);
  await waitFor(()=>row(key).retry_at>Date.now() && row(pending.fileKey).retry_at>Date.now());
  assert.ok(objects.has(key));
  await stop(); rejectDelete=false;
  registry.prepare("UPDATE attachments SET retry_at=0 WHERE state='deleting'").run();
  await start(7);
  await waitFor(()=>row(key).state==='deleted' && row(pending.fileKey).state==='deleted');
  assert.ok(!objects.has(key) && !objects.has(pending.fileKey));
  assert.ok(objects.has(legacy)); assert.equal(row(legacy),undefined);
  assert.equal((await download(legacy)).status,307);
});
