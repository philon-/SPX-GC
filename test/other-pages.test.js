// Pages beside the main controller: the light mode controller
// (/gc/<project>/<rundown>/light), the popup renderer windows
// (/renderwindow/program|preview) and the renderer's start-up script
// (static/js/spx_rendererUtils.js).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, sleep } = require('./helpers/spx-server');
const { openPage } = require('./helpers/page'); // before jsdom, see there
const { JSDOM, VirtualConsole } = require('jsdom');

const PROJECT = 'MyFirstProject';
const RUNDOWN = 'MyFirstRundown';
const EMPTY = '<!doctype html><html><body></body></html>';

describe('Light mode controller', () => {
  let spx;
  let page;
  before(async () => {
    spx = await startServer();
    page = await openPage(`${spx.baseUrl}/gc/${PROJECT}/${RUNDOWN}/light?msg=Hello%20from%20the%20link`, {
      ready: (w) => w.socket?.connected && w.document.querySelector('#rundownSelector option'),
      stubs: { '/renderer': EMPTY, '/templates/empty.html': EMPTY },
    });
  });
  after(async () => {
    try {
      await page?.close();
    } finally {
      await spx?.stop();
    }
  });

  const el = (id) => page.document.getElementById(id);

  it('shows the message of its address', () => {
    assert.match(el('messageSlider').textContent, /Hello from the link/);
  });

  it('without a list of all rundowns (SPX Solo) it lists the open one', () => {
    const options = [...el('rundownSelector').options].map((o) => [o.value, o.textContent, o.selected]);
    assert.deepEqual(options, [[`${PROJECT}/${RUNDOWN}`, RUNDOWN, true]]);
    assert.ok(page.logs.some((l) => /No rundown list: Not Implemented/.test(l)), page.logs.join('\n'));
  });

  it('choosing a rundown opens it in light mode', () => {
    const option = page.document.createElement('option');
    option.value = `${PROJECT}/MySecondRundown`;
    el('rundownSelector').appendChild(option);
    el('rundownSelector').value = option.value;
    el('rundownSelector').dispatchEvent(new page.window.Event('change'));
    assert.equal(page.navigatedTo().at(-1), `${spx.baseUrl}/gc/${PROJECT}/MySecondRundown/light`);
  });

  it('the rundown load API opens that rundown in light mode', async () => {
    const before = page.navigatedTo().length;
    assert.equal((await fetch(`${spx.baseUrl}/api/v1/rundown/load?file=${PROJECT}/MySecondRundown`)).status, 200);
    await page.waitFor(() => page.navigatedTo().length > before, 'the rundown');
    assert.equal(page.navigatedTo().at(-1), `${spx.baseUrl}/gc/${PROJECT}/MySecondRundown/light`);
  });

  it('the buttons show and hide the preview, the rundown and the plugins', () => {
    el('btnPrv').click();
    assert.equal(el('previewBG').style.display, 'none');
    assert.equal(el('previewIF').getAttribute('src'), '/templates/empty.html');
    el('btnPrv').click();
    assert.equal(el('previewBG').style.display, 'block');
    assert.equal(el('previewIF').getAttribute('src'), '/renderer?preview=true');
    el('btnRun').click();
    assert.equal(el('rundownElements').style.display, 'none');
    el('btnRun').click();
    assert.equal(el('rundownElements').style.display, 'block');
    el('btnPlu').click();
    assert.equal(el('controllerPluginButtons').style.display, 'block');
    el('btnPlu').click();
    assert.equal(el('controllerPluginButtons').style.display, 'none');
  });

  it('plays an item like the controller does', async () => {
    const item = page.document.querySelector('.itemrow');
    const itemID = item.getAttribute('data-spx-epoch');
    page.window.playItem(item);
    await page.waitFor(() => spx.readRundown(PROJECT, RUNDOWN).templates.find((t) => t.itemID === itemID).onair === 'true', 'on air');
    page.window.playItem(item);
    await page.waitFor(() => spx.readRundown(PROJECT, RUNDOWN).templates.find((t) => t.itemID === itemID).onair === 'false', 'off air');
  });
});

describe('Popup renderer windows', () => {
  let spx;
  before(async () => {
    spx = await startServer();
  });
  after(async () => {
    await spx?.stop();
  });

  // A popup window; window.close() is recorded (the test closes it).
  const openWindow = (type) =>
    openPage(`${spx.baseUrl}/renderwindow/${type}`, {
      stubs: { '/renderer': EMPTY },
      beforeParse(window) {
        window.__closeRequested = 0;
        window.close = () => window.__closeRequested++;
      },
    });

  it('shows the program or preview renderer, scaled into the window', async () => {
    const program = await openWindow('program');
    const preview = await openWindow('preview');
    try {
      assert.equal(program.document.getElementById('previewIF').getAttribute('src'), '/renderer');
      assert.equal(preview.document.getElementById('previewIF').getAttribute('src'), '/renderer?preview=true');
      assert.ok(program.document.querySelector('.watermark.prog'));
      assert.ok(preview.document.querySelector('.watermark.prev'));
    } finally {
      await program.close();
      await preview.close();
    }
  });

  it('closes itself when the controller turns it off, and only that window', async () => {
    const program = await openWindow('program');
    const preview = await openWindow('preview');
    const controller = await openPage(`${spx.baseUrl}/gc/${PROJECT}/${RUNDOWN}`, {
      ready: (w) => w.socket?.connected && w.document.querySelector('.itemrow'),
      stubs: { '/renderer': EMPTY },
      beforeParse(window) {
        window.localRendererLoaded = () => {};
        window.open = () => {};
      },
    });
    try {
      await sleep(300); // the windows have identified themselves
      controller.window.handleRendererPopups({ type: 'program', command: 'close' });
      await program.waitFor(() => program.window.__closeRequested === 1, 'the program window closed');
      await sleep(200);
      assert.equal(preview.window.__closeRequested, 0, 'the preview window stays');
      controller.window.handleRendererPopups({ type: 'preview', command: 'close' });
      await preview.waitFor(() => preview.window.__closeRequested === 1, 'the preview window closed');
    } finally {
      await program.close();
      await preview.close();
      await controller.close();
    }
  });
});

describe('Socket connections', () => {
  let spx;
  before(async () => {
    spx = await startServer();
    // An extension page made the documented way: its own io(), then spx_gc.js.
    const folder = path.join(spx.dir, 'ASSETS', 'plugins', 'probe');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, 'extension.html'),
      '<!doctype html><html><body><script src="/js/socket.io.js"></script><script>var socket = io();</script>' +
        '<script src="/js/spx_gc.js"></script></body></html>',
    );
  });
  after(async () => {
    await spx?.stop();
  });

  // The connections a page opens: each io() call opens one.
  const connections = async (urlPath, stubs = {}) => {
    const page = await openPage(spx.baseUrl + urlPath, {
      stubs,
      beforeParse(window) {
        window.__connections = 0;
        window.localRendererLoaded = () => {};
        window.open = () => {};
        let io;
        Object.defineProperty(window, 'io', {
          configurable: true,
          get: () => io,
          set(real) {
            io = Object.assign((...args) => (window.__connections++, real(...args)), real);
          },
        });
      },
    });
    try {
      await sleep(200);
      return page.window.__connections;
    } finally {
      await page.close();
    }
  };

  it('the renderer and the controllers open one each', async () => {
    assert.equal(await connections('/renderer'), 1, 'renderer');
    assert.equal(await connections(`/gc/${PROJECT}/${RUNDOWN}`, { '/renderer': EMPTY }), 1, 'controller');
    assert.equal(await connections(`/gc/${PROJECT}/${RUNDOWN}/light`, { '/renderer': EMPTY }), 1, 'light mode controller');
  });

  it('spx_gc.js uses the connection an extension page has made', async () => {
    assert.equal(await connections('/plugins/probe/extension.html'), 1);
  });
});

// spx_rendererUtils.js is a module script, which jsdom does not run; it
// is run here as the renderer page's onload handler it defines.
describe('Renderer start-up script', () => {
  const SCRIPT = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'spx_rendererUtils.js'), 'utf8');

  const run = async (url) => {
    const logs = [];
    const virtualConsole = new VirtualConsole();
    for (const level of ['log', 'error']) virtualConsole.on(level, (...args) => logs.push(level + ': ' + args.join(' ')));
    const dom = new JSDOM('<!doctype html><body></body>', { url, runScripts: 'outside-only', virtualConsole });
    dom.window.eval(SCRIPT);
    dom.window.onload();
    await sleep(100);
    dom.window.close();
    return logs;
  };

  it('with ?runScript=<name>, loads ExtraFunctions/<name>.js and runs its init()', async () => {
    const logs = await run('http://127.0.0.1/renderer?runScript=myStartup');
    assert.ok(logs.includes('log: SPX rendererUtils -> /ExtraFunctions/myStartup.js -> init()'), logs.join('\n'));
    // jsdom cannot import modules: this is what a missing script reports.
    assert.ok(logs.some((l) => /^error: SPX Error - loading init script .*\/ExtraFunctions\/myStartup\.js/.test(l)), logs.join('\n'));
  });

  it('without it, loads nothing', async () => {
    assert.deepEqual(await run('http://127.0.0.1/renderer?layers=[1]'), []);
    assert.deepEqual(await run('http://127.0.0.1/renderer'), []);
  });
});
