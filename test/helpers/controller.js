// Opens the real SPX controller page (/gc/<project>/<rundown>) in jsdom,
// with its scripts and socket.io connection, so tests can check how an open
// controller reacts to API calls (e.g. a Companion button press).
//
// The embedded preview renderer frame is not loaded: it is not needed for
// controller behaviour and would register as an extra renderer. The tooltip
// library is replaced by a stand-in (see TestResourceLoader), and
// Element.scrollIntoView, which jsdom lacks, by a no-op.
//
// Errors on the page (uncaught exceptions, console.error) make close()
// throw, so a test cannot pass while the page code it relies on is broken.

const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');

// jsdom's selector engine cannot handle the tooltip library, which makes
// the controller's main inline script stop at its first line; a no-op
// stand-in keeps the rest of the page running as in a browser.
const TOOLTIP_STUB = 'window.Tooltip = function Tooltip() {};';

class TestResourceLoader extends ResourceLoader {
  fetch(url, options) {
    const pathname = new URL(url).pathname;
    if (/\/renderer\b/.test(pathname)) {
      return Promise.resolve(Buffer.from('<!doctype html><html><body></body></html>'));
    }
    if (pathname === '/js/vanilla-js-tooltip.js') {
      return Promise.resolve(Buffer.from(TOOLTIP_STUB));
    }
    return super.fetch(url, options);
  }
}

async function openController(baseUrl, project, rundown) {
  const virtualConsole = new VirtualConsole();
  const logs = [];
  let reloads = 0;
  virtualConsole.on('jsdomError', (e) => {
    // jsdom does not implement navigation; location.reload() reports this.
    if (/navigation/i.test(e.message)) reloads++;
    else logs.push('error: ' + e.message);
  });
  for (const level of ['log', 'warn', 'error']) {
    virtualConsole.on(level, (...args) => logs.push(level + ': ' + args.join(' ')));
  }

  const dom = await JSDOM.fromURL(`${baseUrl}/gc/${project}/${rundown}`, {
    runScripts: 'dangerously',
    resources: new TestResourceLoader(),
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.Element.prototype.scrollIntoView = function scrollIntoView() {};
      // jsdom can fire the preview frame's onLoad before the script that
      // defines its handler has run; a browser loads the frame much later.
      // Until the page defines it, this stand-in waits and then calls it.
      const waiting = function localRendererLoaded() {
        const call = () => (window.localRendererLoaded !== waiting ? window.localRendererLoaded() : window.setTimeout(call, 50));
        call();
      };
      window.localRendererLoaded = waiting;
    },
  });
  const window = dom.window;

  // Ready when the page's socket is connected and the rows are rendered.
  const deadline = Date.now() + 15000;
  while (!(window.socket && window.socket.connected && window.document.querySelector('.itemrow'))) {
    if (Date.now() > deadline) throw new Error('Controller page did not get ready:\n' + logs.join('\n'));
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 300)); // let it identify itself to the server

  let closed = false;
  const row = (itemID) =>
    [...window.document.querySelectorAll('.itemrow')].find((r) => r.getAttribute('data-spx-epoch') === itemID);

  const pageErrors = () => logs.filter((l) => l.startsWith('error: '));

  return {
    window,
    logs,
    pageErrors,
    reloads: () => reloads,
    row,
    onair: (itemID) => row(itemID)?.getAttribute('data-spx-onair'),
    async waitFor(predicate, timeoutMs = 5000) {
      const end = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() > end) throw new Error('Timed out waiting for the controller');
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    // Safe to call more than once. Throws if the page had errors, unless
    // allowErrors is set (for tests that expect some).
    async close({ allowErrors = false } = {}) {
      if (closed) return;
      closed = true;
      window.socket?.disconnect();
      await new Promise((r) => setTimeout(r, 500)); // let pending requests settle
      window.close();
      const errors = pageErrors();
      if (errors.length && !allowErrors) throw new Error('Errors on the controller page:\n' + errors.join('\n'));
    },
  };
}

module.exports = { openController };
