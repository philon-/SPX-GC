// socket.io connections: who may connect, and what the server does with
// connected clients (log lines, controller count, lost-client notices).
//
// Rule (utils/spx_access.js maySocketConnect): the same as for browser HTTP
// requests. A socket opened by a page of another site (other host or port,
// Origin: null) is disconnected at once unless its origin is in
// config.general.allowedOrigins; same-origin pages (controller, renderers,
// templates served by SPX) and non-browser clients (no Origin) connect,
// with or without a login session.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');
const { startServer, waitFor } = require('./helpers/spx-server');
const { scryptHash, login, openSocket, recordSocket } = require('./helpers/auth');

const EVIL = 'http://evil.example';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sends API calls that broadcast to renderers (panic) and controllers
// (item/play, panic).
async function broadcast(spx, query = '') {
  assert.equal((await fetch(`${spx.baseUrl}/api/v1/item/play${query}`)).status, 200);
  assert.equal((await fetch(`${spx.baseUrl}/api/v1/panic${query}`)).status, 200);
}

// Opens a socket that may be disconnected right after connecting: what it
// receives and the disconnect reason are recorded from the start.
function openWatched(baseUrl, headers) {
  const socket = io(baseUrl, { transports: ['websocket'], reconnection: false, extraHeaders: headers });
  const received = recordSocket(socket);
  const gone = new Promise((resolve) => socket.once('disconnect', resolve));
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve({ socket, received, gone }));
    socket.once('connect_error', reject);
  });
}

describe('Sockets opened by pages of other sites', () => {
  let spx;
  before(async () => {
    spx = await startServer({ general: { allowedOrigins: ['http://panel.example'] } });
  });
  after(async () => {
    await spx?.stop();
  });

  it('are disconnected and receive no broadcasts', async () => {
    const otherPort = `http://127.0.0.1:${spx.port === 65535 ? 1 : spx.port + 1}`;
    for (const origin of [EVIL, otherPort, 'null']) {
      const { socket, received, gone } = await openWatched(spx.baseUrl, { Origin: origin });
      const rec = spx.listener.record('SPXMessage2Controller');
      await broadcast(spx);
      await rec.after(300); // the listener got the broadcast, so it was sent
      assert.ok(rec.messages().length > 0);
      assert.deepEqual(received, [], `${origin}: received broadcasts`);
      assert.equal(await Promise.race([gone, sleep(2000).then(() => 'still connected')]), 'io server disconnect', origin);
      socket.close();
    }
  });

  it('cannot write to the log', async () => {
    const marker = 'auth-evil-log-' + Date.now();
    const socket = await openSocket(spx.baseUrl, { Origin: EVIL });
    socket.emit('SPXMessage2Server', { spxcmd: 'saveToLog', level: 'error', message: marker });
    // A same-origin socket's line written afterwards shows the log is flushed.
    const same = await openSocket(spx.baseUrl, { Origin: spx.baseUrl });
    const flushed = 'auth-same-log-' + Date.now();
    same.emit('SPXMessage2Server', { spxcmd: 'saveToLog', level: 'error', message: flushed });
    await waitFor(() => spx.output().includes(flushed), 'the same-origin log line');
    await sleep(200);
    assert.doesNotMatch(spx.output(), new RegExp(marker));
    socket.close();
    same.close();
  });

  it('are accepted from an origin in allowedOrigins', async () => {
    const socket = await openSocket(spx.baseUrl, { Origin: 'http://panel.example' });
    const received = recordSocket(socket);
    await broadcast(spx);
    await waitFor(() => received.some((m) => m.event === 'SPXMessage2Controller'), 'a controller broadcast');
    assert.equal(socket.connected, true);
    socket.close();
  });
});

describe('Same-origin and non-browser sockets', () => {
  it('without login: connect and receive broadcasts', async () => {
    const spx = await startServer();
    try {
      const page = await openSocket(spx.baseUrl, { Origin: spx.baseUrl });
      const received = recordSocket(page);
      await broadcast(spx);
      await waitFor(() => new Set(received.map((m) => m.event)).size === 2, 'renderer and controller broadcasts');
      assert.equal(page.connected, true);
      page.close();
    } finally {
      await spx.stop();
    }
  });

  describe('with login on', () => {
    let spx;
    before(async () => {
      spx = await startServer({ general: { username: 'admin', password: scryptHash('pw'), apikey: 'secret' } });
    });
    after(async () => {
      await spx?.stop();
    });

    it('a renderer (same origin, no session) connects and gets renderer messages', async () => {
      const renderer = await openSocket(spx.baseUrl, { Origin: spx.baseUrl });
      renderer.emit('SPXMessage2Server', { spxcmd: 'identifyClient', name: 'SPX_RENDERER' });
      const received = recordSocket(renderer);
      await broadcast(spx, '?apikey=secret');
      await waitFor(() => received.some((m) => m.data.spxcmd === 'clearAllLayers'), 'clearAllLayers');
      renderer.close();
    });

    it('a logged-in controller page connects and gets controller messages', async () => {
      const { cookie } = await login(spx, 'admin', 'pw');
      const controller = await openSocket(spx.baseUrl, { Origin: spx.baseUrl, Cookie: cookie });
      const received = recordSocket(controller);
      await broadcast(spx, '?apikey=secret');
      await waitFor(() => received.some((m) => m.data.APIcmd === 'ItemPlay'), 'ItemPlay');
      controller.close();
    });

    it('a page of another site is refused even when the browser sends the session cookie', async () => {
      const { cookie } = await login(spx, 'admin', 'pw');
      const { socket, received, gone } = await openWatched(spx.baseUrl, { Origin: EVIL, Cookie: cookie });
      await broadcast(spx, '?apikey=secret');
      await sleep(300);
      assert.deepEqual(received, []);
      assert.equal(await Promise.race([gone, sleep(2000).then(() => 'still connected')]), 'io server disconnect');
      socket.close();
    });
  });
});

describe('Template log lines (SPXMessage2Server saveToLog)', () => {
  let spx;
  before(async () => {
    spx = await startServer(); // loglevel warn
  });
  after(async () => {
    await spx?.stop();
  });

  it('logs at the given level, case-insensitive', async () => {
    const socket = await openSocket(spx.baseUrl);
    const marker = 'auth-level-' + Date.now();
    socket.emit('SPXMessage2Server', { spxcmd: 'saveToLog', level: 'WARN', message: marker, fileref: 'tpl.html' });
    const line = await waitFor(() => spx.output().split('\n').find((l) => l.includes(marker)), 'the log line');
    assert.match(line, /warn: TemplateLog \[tpl\.html\] --> auth-level-/);
    socket.close();
  });

  it('uses info for a level that is not a log level, so a logger method name cannot be called', async () => {
    const socket = await openSocket(spx.baseUrl);
    // "clear" would remove every log transport; "info" is below loglevel warn.
    const hidden = 'auth-hidden-' + Date.now();
    socket.emit('SPXMessage2Server', { spxcmd: 'saveToLog', level: 'clear', message: hidden });
    const marker = 'auth-after-' + Date.now();
    socket.emit('SPXMessage2Server', { spxcmd: 'saveToLog', level: 'error', message: marker });
    // Matched with the log format: without transports winston prints a
    // warning that contains the message too.
    await waitFor(() => spx.output().includes('error: TemplateLog [unknown] --> ' + marker), 'a log line after the bad level');
    assert.doesNotMatch(spx.output(), new RegExp(hidden));
    socket.close();
  });
});

describe('Controller count and lost clients', () => {
  it('reports how many SPX_CONTROLLER sockets are connected', async () => {
    const spx = await startServer({ general: { disableSeveralControllersWarning: false } });
    try {
      const a = await openSocket(spx.baseUrl);
      const b = await openSocket(spx.baseUrl);
      a.emit('SPXMessage2Server', { spxcmd: 'identifyClient', name: 'SPX_CONTROLLER' });
      b.emit('SPXMessage2Server', { spxcmd: 'identifyClient', name: 'SPX_CONTROLLER' });
      await sleep(300); // identified before the next count
      const isCount = (d) => d.spxcmd === 'notifyMultipleControllers';

      const onConnect = spx.listener.next('SPXMessage2Client', isCount);
      const renderer = await openSocket(spx.baseUrl);
      assert.equal((await onConnect).count, 2);

      const lost = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'clientLostNotification');
      const onDisconnect = spx.listener.next('SPXMessage2Client', isCount);
      b.close();
      assert.deepEqual(await lost, { spxcmd: 'clientLostNotification', source: 'windowClose', clientName: 'SPX_CONTROLLER' });
      assert.equal((await onDisconnect).count, 1);

      const unnamed = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'clientLostNotification');
      renderer.close();
      assert.equal((await unnamed).clientName, '** no name **');
      a.close();
    } finally {
      await spx.stop();
    }
  });

  it('sends no count when disableSeveralControllersWarning is set', async () => {
    const spx = await startServer({ general: { disableSeveralControllersWarning: true } });
    try {
      const rec = spx.listener.record('SPXMessage2Client');
      const a = await openSocket(spx.baseUrl);
      a.emit('SPXMessage2Server', { spxcmd: 'identifyClient', name: 'SPX_CONTROLLER' });
      await sleep(200);
      a.close();
      const messages = await rec.after(500);
      assert.ok(messages.some((d) => d.spxcmd === 'clientLostNotification'), 'connection events were handled');
      assert.deepEqual(messages.filter((d) => d.spxcmd === 'notifyMultipleControllers'), []);
    } finally {
      await spx.stop();
    }
  });
});
