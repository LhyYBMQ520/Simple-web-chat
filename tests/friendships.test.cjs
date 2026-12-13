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
} else test('permanent friends survive disconnects and restarts; guest requests stay online-only', { timeout: 30000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webchat-friends-'));
  fs.cpSync(path.resolve('dist'), path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  const crypto = require('node:crypto');
  const a = 'p_' + 'a'.repeat(24), b = 'p_' + 'b'.repeat(24), c = 'p_' + 'c'.repeat(24);
  const accountFile = path.join(root, 'db/accounts/accounts.db');
  let child, url;
  async function start() {
    child = fork(__filename, ['--fixture'], {
      cwd: root, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: { ...process.env, NODE_PATH: path.resolve('node_modules') }
    });
    const [port] = await once(child, 'message');
    url = 'ws://127.0.0.1:' + port;
  }
  async function stop() {
    const done = once(child, 'exit');
    child.kill();
    await done;
  }
  t.after(async () => {
    if (child?.exitCode === null && !child.signalCode) await stop();
    fs.rmSync(root, { force: true, recursive: true });
  });

  function receive(socket, types) {
    return new Promise(resolve => {
      function read(data) {
        const event = JSON.parse(data);
        if (!types.includes(event.type)) return;
        socket.off('message', read);
        resolve(event);
      }
      socket.on('message', read);
    });
  }
  async function login(uid) {
    const socket = new WebSocket(url);
    await once(socket, 'open');
    function send(payload) { socket.send(JSON.stringify(payload)); }
    function command(payload, ...types) {
      const event = receive(socket, [...types, 'error']);
      send(payload);
      return event;
    }
    const data = await command({ type: 'bind', uid, authToken: uid }, 'bindResult');
    assert.equal(data.success, true);
    return {
      data, send, command,
      closed: () => once(socket, 'close'),
      wait: type => receive(socket, [type]),
      friend: (type, peer) => command({ type, [type === 'request' ? 'to' : 'from']: peer }, 'friendResult', 'accepted'),
      disconnect: async () => { socket.close(); await once(socket, 'close'); }
    };
  }

  async function takeOver(uid) {
    const first = await login(uid);
    const replaced = first.wait('sessionReplaced');
    const closed = first.closed();
    const second = await login(uid);
    await replaced;
    assert.equal((await closed)[0], 4001);
    assert.equal((await second.command({ type: 'ping' }, 'pong')).type, 'pong');
    return second;
  }

  await start();
  await stop();
  // Simulate an upgrade with one mutual conversation and one unilateral conversation.
  const db = new Database(accountFile);
  const sessions = new Database(path.join(root, 'db/sessions/account-sessions.db'));
  db.exec('DROP TABLE account_friendships; ALTER TABLE account_conversations DROP COLUMN hidden');
  for (const id of [a, b, c]) {
    db.prepare('INSERT INTO accounts(id,public_key,display_name,created_at,last_login_at) VALUES(?,?,?,1,1)').run(id, id, id[2]);
    sessions.prepare('INSERT INTO account_sessions VALUES(?,?,?,1)').run(crypto.createHash('sha256').update(id).digest('hex'), id, Date.now()+60000);
  }
  for (const pair of [[a, c], [c, a], [b, c]]) {
    db.prepare('INSERT INTO account_conversations(account_id,peer_id) VALUES(?,?)').run(...pair);
  }
  db.close();
  sessions.close();
  await start();
  let alice = await takeOver(a);
  assert.deepEqual(alice.data.friends.map(f => f.id), [c]);
  assert.equal((await alice.friend('request', a)).result, 'invalid');
  assert.equal((await alice.friend('accept', b)).result, 'missing');
  assert.equal((await alice.friend('request', b)).result, 'sent');
  assert.equal((await alice.friend('request', b)).result, 'pending');
  assert.equal((await alice.friend('accept', b)).result, 'missing');
  assert.equal((await alice.command({ type: 'message', to: b, content: 'before acceptance' }, 'msg')).type, 'error');
  assert.equal((await alice.command({ type: 'callRequest', to: b, callType: 'audio' }, 'callReject')).type, 'error');
  await stop();
  await start();
  let bob = await login(b);
  assert.deepEqual(bob.data.friends, []);
  assert.deepEqual(bob.data.requests.map(r => r.displayName), ['a']);
  assert.equal((await bob.friend('request', a)).result, 'incoming');
  await bob.disconnect();
  bob = await login(b);
  assert.equal(bob.data.requests.length, 1);
  assert.equal((await bob.friend('accept', a)).type, 'accepted');
  assert.equal((await bob.friend('accept', a)).result, 'friends');
  await bob.disconnect();
  alice = await login(a);
  bob = await login(b);
  assert.deepEqual(bob.data.requests, []);
  for (const [user, peer] of [[alice, b], [bob, a]]) {
    assert.equal(user.data.conversations.filter(row => row.peerId === peer).length, 1);
    assert.equal(user.data.friends.filter(row => row.id === peer).length, 1);
  }
  const message = bob.wait('msg');
  assert.equal((await alice.command({ type: 'message', to: b, content: 'hello' }, 'msg')).type, 'msg');
  assert.equal((await message).message.content, 'hello');
  alice.send({ type: 'updateRemark', peerId: b, remark: 'B' });
  alice.send({ type: 'deleteConversation', peerId: b });
  await alice.disconnect();
  alice = await login(a);
  assert.equal(alice.data.friends.find(f => f.id === b).remark, 'B');
  assert.ok(!alice.data.conversations.some(row => row.peerId === b));
  const charlie = await login(c);
  const invite = bob.wait('request');
  assert.equal((await charlie.friend('request', b)).result, 'sent');
  assert.equal((await invite).from, c);
  assert.equal((await bob.friend('ignore', c)).result, 'ignored');
  await bob.disconnect();
  bob = await login(b);
  assert.deepEqual(bob.data.requests, []);
  const remove = { type: 'deleteFriend', peerId: b };
  assert.equal((await charlie.command(remove, 'contactDeleted')).type, 'error');
  const chatPath = path.join(root, 'db/account-chats', a + ',' + b + '.db');
  assert.ok(fs.existsSync(chatPath));
  const deleted = bob.wait('contactDeleted');
  assert.equal((await alice.command(remove, 'contactDeleted')).peer, b);
  assert.equal((await deleted).peer, a);
  assert.ok(!fs.existsSync(chatPath));
  assert.equal((await alice.command({ type: 'getHistory', with: b }, 'history')).type, 'error');
  assert.equal((await bob.command({ type: 'message', to: a, content: 'after' }, 'msg')).type, 'error');
  assert.ok(!fs.existsSync(chatPath));
  assert.equal((await alice.friend('request', b)).result, 'sent');
  assert.equal((await bob.friend('accept', a)).type, 'accepted');
  assert.deepEqual((await alice.command({ type: 'getHistory', with: b }, 'history')).list, []);
  await bob.disconnect();
  assert.equal((await alice.command(remove, 'contactDeleted')).peer, b);
  await stop();
  await start();
  bob = await login(b);
  alice = await login(a);
  assert.deepEqual(alice.data.friends.map(f => f.id), [c]);
  assert.deepEqual(bob.data.friends, []);
  assert.ok(!bob.data.conversations.some(row => row.peerId === a));
  assert.ok(!alice.data.conversations.some(row => row.peerId === b));
  assert.ok(!fs.existsSync(chatPath));
  const guest = await takeOver('guest1');
  assert.equal((await guest.friend('request', 'guest2')).type, 'error');
  const other = await login('guest2');
  const request = other.wait('request');
  guest.send({ type: 'request', to: 'guest2' });
  assert.equal((await request).from, 'guest1');
  const acceptance = guest.wait('accepted');
  assert.equal((await other.friend('accept', 'guest1')).from, 'guest1');
  assert.equal((await acceptance).from, 'guest2');
});
