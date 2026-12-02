// Test helper: starts a real SPX-GC server (node server.js) in an isolated
// temporary folder and connects a socket.io client to it.
//
// The socket client stands in for an open SPX controller page / web renderer:
// API calls such as /api/v1/item/play are delivered to those pages as
// socket.io messages, so tests assert on what the client receives.

const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');
const { request } = require('./http');

const ROOT = path.resolve(__dirname, '..', '..');
const RUNTIME_FOLDERS = ['ASSETS', 'DATAROOT', 'locales'];

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// Copy the git-tracked runtime files (same set a release build ships), so
// local, untracked user content never influences test results.
function copyRuntimeFiles(destDir) {
  const out = execFileSync('git', ['ls-files', '-z', '--', ...RUNTIME_FOLDERS], { cwd: ROOT, encoding: 'utf8' });
  for (const rel of out.split('\0').filter(Boolean)) {
    const dest = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dest);
  }
}

function writeConfig(dir, port, general, casparcgServers = []) {
  const slash = (p) => p.replace(/\\/g, '/') + '/';
  const config = {
    general: {
      username: '',
      password: '',
      hostname: 'spx-test',
      greeting: '',
      langfile: 'english.json',
      loglevel: 'warn',
      launchBrowser: false,
      apikey: '',
      logfolder: slash(path.join(dir, 'LOG')),
      dataroot: slash(path.join(dir, 'DATAROOT')),
      templatesource: 'spx-ip-address',
      port,
      disableConfigUI: false,
      disableLocalRenderer: false,
      disableOpenFolderCommand: false,
      disableSeveralControllersWarning: true,
      hideRendererCursor: false,
      resolution: 'HD',
      preview: 'selected',
      renderer: 'normal',
      autoplayLocalRenderer: true,
      recents: [],
      ...general,
    },
    casparcg: { servers: casparcgServers },
    osc: { enable: false, port: 57121 },
    globalExtras: { customscript: '/ExtraFunctions/demoFunctions.js', CustomControls: [] },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config, null, 2));
}

// A stand-in CasparCG server: accepts SPX's AMCP connection and records the
// command lines it receives. Silent unless told to reply (respond, send).
class FakeCasparCG {
  constructor() {
    this.commands = [];
    this.waiters = [];
    this.sockets = new Set();
    this.handler = null;
    this.server = net.createServer((socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
      socket.on('error', () => {}); // e.g. SPX resets the connection
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk;
        const lines = buffer.split('\r\n');
        buffer = lines.pop();
        for (const line of lines.map((l) => l.trim()).filter(Boolean)) this._receive(line, socket);
      });
    });
  }

  // Calls handler(line, socket) for each command line received from now on
  // (on any connection, after it is recorded). It can reply with
  // socket.write('202 PLAY OK\r\n') or drop the connection with
  // socket.resetAndDestroy(). respond(null) makes the fake silent again.
  respond(handler) {
    this.handler = handler;
  }

  // Writes raw data, such as a reply or part of one, to SPX's connections.
  send(data) {
    for (const s of this.sockets) s.write(data);
  }

  // Resets SPX's connections (TCP RST), so SPX gets a socket error, and
  // keeps listening.
  async resetConnections() {
    for (const s of this.sockets) s.resetAndDestroy();
    while (this.sockets.size > 0) await sleep(20);
  }

  listen() {
    return new Promise((resolve) => {
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        resolve();
      });
    });
  }

  async connected(timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (this.sockets.size === 0) {
      if (Date.now() > deadline) throw new Error('SPX did not connect to the fake CasparCG server');
      await sleep(50);
    }
  }

  _receive(line, socket) {
    this.commands.push(line);
    if (this.handler) this.handler(line, socket);
    this.waiters = this.waiters.filter((w) => {
      if (w.match(line)) {
        clearTimeout(w.timer);
        w.resolve(line);
        return false;
      }
      return true;
    });
  }

  // Resolves with the first command line (received from now on) for which
  // match(line) is true. Call BEFORE triggering the request.
  next(match, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const waiter = { match, resolve };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error('Timed out waiting for a CasparCG command'));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  // Drops SPX's connections but keeps listening (like a CasparCG restart).
  async dropConnections() {
    for (const s of this.sockets) s.destroy();
    while (this.sockets.size > 0) await sleep(20);
  }

  close() {
    for (const s of this.sockets) s.destroy();
    return new Promise((r) => this.server.close(() => r()));
  }
}

class SocketListener {
  constructor(url) {
    this.messages = []; // { event, data }
    this.waiters = [];
    this.socket = io(url, { transports: ['websocket'], reconnection: false });
    for (const event of ['SPXMessage2Controller', 'SPXMessage2Client']) {
      this.socket.on(event, (data) => this._receive(event, data));
    }
  }

  connected() {
    if (this.socket.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.socket.once('connect', resolve);
      this.socket.once('connect_error', reject);
    });
  }

  // Identify this connection like an SPX page does on connect, e.g. the
  // controller page sends 'SPX_CONTROLLER'.
  async identify(name) {
    this.socket.emit('SPXMessage2Server', { spxcmd: 'identifyClient', name });
    await sleep(200); // let the server process it
  }

  _receive(event, data) {
    this.messages.push({ event, data });
    this.waiters = this.waiters.filter((w) => {
      if (w.event === event && w.match(data)) {
        clearTimeout(w.timer);
        w.resolve(data);
        return false;
      }
      return true;
    });
  }

  // Resolves with the first message (received from now on) on `event`
  // for which match(data) is true. Call BEFORE triggering the request.
  next(event, match = () => true, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const waiter = { event, match, resolve };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error(`Timed out waiting for ${event} message`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  // Collects all messages on `event` that arrive during `ms` from now.
  // Only for messages that the server can send after the request has been
  // answered (timers); to check what a request sent, use record().
  async collect(event, ms = 300) {
    const rec = this.record(event);
    return rec.after(ms);
  }

  // Starts recording messages on `event`. Call BEFORE triggering the
  // request: the server often sends before it answers. rec.messages() is
  // what arrived so far; await rec.after(ms) waits `ms` more first.
  record(event) {
    const start = this.messages.length;
    const messages = () => this.messages.slice(start).filter((m) => m.event === event).map((m) => m.data);
    return {
      messages,
      after: async (ms) => {
        await sleep(ms);
        return messages();
      },
    };
  }

  close() {
    this.socket.close();
  }
}

// Starts a server. `general` overrides config.general values. With
// `casparcg: true`, a fake CasparCG server named OVERLAY is configured and
// available as `.casparcg`.
async function startServer({ general = {}, casparcg = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spx-test-'));
  copyRuntimeFiles(dir);
  let fakeCasparCG = null;
  if (casparcg) {
    fakeCasparCG = new FakeCasparCG();
    await fakeCasparCG.listen();
  }
  const ccgServers = fakeCasparCG ? [{ name: 'OVERLAY', host: '127.0.0.1', port: fakeCasparCG.port }] : [];

  // freePort() only finds a port that was free a moment ago: until the
  // server listens on it, another test process can take it. The server then
  // exits (EADDRINUSE) while the port answers for the other process's
  // server, so a server only counts as started when it serves this
  // attempt's id file; otherwise retry with a new port.
  let child;
  let port;
  let output = '';
  for (let attempt = 1; ; attempt++) {
    port = await freePort();
    writeConfig(dir, port, general, ccgServers);
    const id = crypto.randomUUID();
    fs.writeFileSync(path.join(dir, 'ASSETS', 'spx-test-id.txt'), id);
    output = '';
    child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    const started = await waitUntilServing(child, `http://127.0.0.1:${port}/spx-test-id.txt`, id);
    if (started) break;
    if (child.exitCode === null) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill();
      await exited;
    }
    if (attempt === 3 || !/EADDRINUSE/.test(output)) {
      if (fakeCasparCG) await fakeCasparCG.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      throw new Error(`SPX server did not start (port ${port}, attempt ${attempt}):\n${output}`);
    }
  }
  const baseUrl = `http://127.0.0.1:${port}`;

  // Files of this server's dataroot (the default one, DATAROOT).
  const configFile = path.join(dir, 'config.json');
  const dataFolder = (project) => path.join(dir, 'DATAROOT', project, 'data');
  const rundownFile = (project, rundown) => path.join(dataFolder(project), `${rundown}.json`);
  const profileFile = (project) => path.join(dir, 'DATAROOT', project, 'profile.json');

  const listener = new SocketListener(baseUrl);
  const stop = async () => {
    listener.close();
    if (fakeCasparCG) await fakeCasparCG.close();
    if (child.exitCode === null) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill();
      await exited;
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    await listener.connected();
    if (fakeCasparCG) await fakeCasparCG.connected();
  } catch (e) {
    await stop(); // no server or temp folder left behind
    throw new Error(`SPX server started but setup failed: ${e.message}\n${output}`);
  }

  return {
    dir,
    port,
    baseUrl,
    listener,
    casparcg: fakeCasparCG,
    output: () => output,
    configFile,
    dataFolder,
    rundownFile,
    profileFile,
    readConfig: () => readJson(configFile),
    readRundown: (project, rundown) => readJson(rundownFile(project, rundown)),
    readProfile: (project) => readJson(profileFile(project)),
    // The rundown open in the controller, as the server holds it in memory.
    openRundown: async () => (await request(`${baseUrl}/api/v1/rundown/get`)).json(),
    stop,
  };
}

// True once `url` answers with `id` (this child's server is listening);
// false when the child exits first or does not start within 30 s.
async function waitUntilServing(child, url, id) {
  const deadline = Date.now() + 30000;
  while (child.exitCode === null && Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok && (await res.text()) === id) return true;
    } catch (e) {
      // not listening yet
    }
    await sleep(200);
  }
  return false;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Resolves once check() returns a truthy value (which it resolves with),
// polling every 25 ms; rejects with `what` after timeoutMs.
//
// Use it instead of a fixed sleep for anything the server finishes after
// its HTTP response or socket message: nothing orders the HTTP response,
// socket.io messages, file writes and the access log against each other,
// and on a busy CI runner they arrive in any order.
async function waitFor(check, what = 'condition', timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(25);
  }
}

module.exports = { startServer, waitFor, sleep };
