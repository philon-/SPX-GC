// Requests from SPX pages to the server (static/js/spx_request.js): what a
// page gets back, and how a failure is shown. The scripts run in jsdom
// against a real SPX server, as they do in a browser page.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { startServer } = require('./helpers/spx-server');
const { openController } = require('./helpers/controller');
const { itemById, fieldValue } = require('./helpers/rundown');

const JS = path.join(__dirname, '..', 'static', 'js');

// A page of the server with the given scripts loaded.
function page(baseUrl, scripts) {
  // jsdom also reports a failed connection itself; the tests check what
  // the page makes of it.
  const virtualConsole = new VirtualConsole();
  const dom = new JSDOM('<!doctype html><body></body>', { url: baseUrl + '/', runScripts: 'outside-only', virtualConsole });
  const { window } = dom;
  window.io = () => ({ on() {}, emit() {} }); // spx_gc.js connects a socket; not used here
  for (const script of scripts) window.eval(fs.readFileSync(path.join(JS, script), 'utf8'));
  return window;
}

// A port nothing listens on.
async function closedPort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  return port;
}

describe('Page requests (spx_request.js)', () => {
  let spx;
  let window;
  let shown; // what the page showed: [function, ...arguments]
  before(async () => {
    spx = await startServer();
    window = page(spx.baseUrl, ['spx_request.js']);
    // The page's own status bar, message slider and busy indicator.
    for (const name of ['statusbar', 'showMessageSlider', 'working']) {
      window[name] = (...args) => shown.push([name, ...args]);
    }
  });
  after(async () => {
    window?.close();
    await spx?.stop();
  });

  it('spxRequest resolves with the answer: text as text, JSON as an object', async () => {
    assert.match(await window.spxRequest('/api/'), /api\/v1/);
    const list = await window.spxRequest('/api/files');
    assert.equal(typeof list, 'object');
    assert.ok(Array.isArray(list.files));
  });

  it("spxRequest rejects with the status and the server's message", async () => {
    // A JSON answer: its message.
    const json = await window.spxRequest('/api/v1/rundown/get').then(assert.fail, (e) => e);
    assert.equal(json.status, 404);
    assert.match(json.message, /No rundown/);
    // A text answer: the text.
    const text = await window.spxRequest('/api/logger/', { data: { message: 'x', level: 'nope' } }).then(assert.fail, (e) => e);
    assert.equal(text.status, 400);
    assert.match(text.message, /Unknown log level/);
  });

  it('spxRequest rejects with status 0 when the server cannot be reached', async () => {
    const port = await closedPort();
    const error = await window.spxRequest(`http://127.0.0.1:${port}/api/`).then(assert.fail, (e) => e);
    assert.equal(error.status, 0);
    assert.match(error.message, /connection error/);
  });

  it('ajaxpost shows the answer in the status bar and resolves with it', async () => {
    shown = [];
    const data = { message: 'from the client test', level: 'info' };
    assert.equal(await window.ajaxpost('/api/logger/', data), 'OK');
    assert.equal(data.prepopulated, 'false');
    assert.deepEqual(shown, [['working', ''], ['statusbar', 'OK']]);
  });

  it("ajaxpost shows a refused request in the status bar and the message slider, with the server's reason", async () => {
    shown = [];
    assert.equal(await window.ajaxpost('/api/logger/', { message: 'x', level: 'nope' }, 'true'), null);
    const reason = shown.find(([name]) => name === 'statusbar')[1];
    assert.match(reason, /Unknown log level/);
    assert.deepEqual(shown, [['working', ''], ['statusbar', reason, 'error'], ['showMessageSlider', reason, 'error']]);
  });

  it('ajaxpost shows a lost connection in the status bar only', async () => {
    shown = [];
    const port = await closedPort();
    assert.equal(await window.ajaxpost(`http://127.0.0.1:${port}/gc/playout`, {}), null);
    assert.deepEqual(shown, [['working', ''], ['statusbar', 'SPX server connection error', 'error']]);
  });

  it('ajaxpost works on a page without a status bar (the renderer: spx_request.js without spx_gc.js)', async () => {
    const bare = page(spx.baseUrl, ['spx_request.js']);
    try {
      const logged = [];
      bare.console.log = (...args) => logged.push(args.join(' '));
      assert.equal(await bare.ajaxpost('/api/logger/', { message: 'x', level: 'info' }), 'OK');
      assert.equal(await bare.ajaxpost('/api/logger/', { message: 'x', level: 'nope' }), null);
      assert.ok(logged.some((l) => /request failed \(400\).*Unknown log level/.test(l)), logged.join('\n'));
    } finally {
      bare.close();
    }
  });

  it('AJAXGET resolves with true when answered, false when refused', async () => {
    const gcPage = page(spx.baseUrl, ['spx_request.js', 'spx_gc.js']);
    try {
      gcPage.console.log = () => {};
      assert.equal(await gcPage.AJAXGET('/api/'), true);
      assert.equal(await gcPage.AJAXGET('/api/v1/rundown/get'), false);
    } finally {
      gcPage.close();
    }
  });
});

describe('Requests from the controller page', () => {
  const PROJECT = 'MyFirstProject';
  const RUNDOWN = 'MyFirstRundown';
  const ITEM = '1773083297693';
  let spx;
  let gc;
  before(async () => {
    spx = await startServer();
    gc = await openController(spx.baseUrl, PROJECT, RUNDOWN);
  });
  after(async () => {
    try {
      await gc?.close();
    } finally {
      await spx?.stop();
    }
  });

  // What the page shows in its status bar: [message, level].
  const statusMessages = () => {
    const shown = [];
    const statusbar = gc.window.statusbar;
    gc.window.statusbar = (msg, level) => {
      shown.push([msg, level]);
      return statusbar(msg, level);
    };
    return { shown, stop: () => (gc.window.statusbar = statusbar) };
  };

  it("the item's save button saves the fields and shows the server's answer", async () => {
    const status = statusMessages();
    try {
      const row = gc.row(ITEM);
      row.querySelector('[data-update="f0"]').value = 'Saved from the page';
      const save = [...row.querySelectorAll('button')].find((b) => /saveTemplateItemChangesByElement/.test(b.getAttribute('onClick')));
      save.click();
      await gc.waitFor(() => fieldValue(itemById(spx.readRundown(PROJECT, RUNDOWN), ITEM)) === 'Saved from the page');
      await gc.waitFor(() => row.querySelector('.truncate').textContent.includes('Saved from the page'));
      // (Clicking into the row also previews it; that answer is shown too.)
      assert.ok(status.shown.some(([msg, level]) => msg === 'Item changes saved' && level === undefined), JSON.stringify(status.shown));
    } finally {
      status.stop();
    }
  });

  it('a refused save shows the reason in the status bar', async () => {
    const status = statusMessages();
    const datafile = gc.window.document.getElementById('datafile');
    // The page's rundown file, gone behind its back.
    datafile.value = spx.rundownFile(PROJECT, 'NoSuchRundown');
    try {
      gc.window.saveTemplateItemChangesByElement(gc.row(ITEM));
      await gc.waitFor(() => status.shown.some(([, level]) => level === 'error'));
      const [msg] = status.shown.find(([, level]) => level === 'error');
      assert.match(msg, /Rundown file not found/);
      assert.ok(gc.window.document.getElementById('statusbar').classList.contains('statusBarError'));
    } finally {
      datafile.value = spx.rundownFile(PROJECT, RUNDOWN);
      status.stop();
    }
  });
});
