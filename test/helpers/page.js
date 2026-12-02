// Opens an SPX page (any URL of the test server) in jsdom with its scripts,
// for tests of the page code itself. Like helpers/controller.js, but for
// every page: the project list, settings pages, the renderer.
//
// Stand-ins for what jsdom cannot run:
// - the tooltip library (see helpers/controller.js),
// - the Lottie player of the renderer's watermark (a web component): a
//   stand-in records what the page asks of it in window.__lottie,
// - navigation (form.submit(), location changes): jsdom reports these as
//   "not implemented"; they are counted in navigations(), location
//   changes are recorded in navigatedTo() and forms in forms() (action,
//   method and fields).
//
// Errors on the page (uncaught exceptions, console.error) make close()
// throw, unless the test expects them.

// jsdom does not navigate; it only reports that it cannot. To see where a
// page would go, its navigate() is wrapped before jsdom loads it (jsdom's
// Location keeps its own reference to it).
const path = require('node:path');
const locationModule = require.resolve('jsdom/lib/jsdom/living/window/Location-impl.js');
if (require.cache[locationModule]) {
  throw new Error('Require helpers/page before jsdom: it must wrap jsdom\'s navigate() before jsdom loads it.');
}
const navigation = require('jsdom/lib/jsdom/living/window/navigation.js');
// jsdom's own copy of whatwg-url, which made the URL record.
const { serializeURL } = require(require.resolve('whatwg-url', { paths: [path.dirname(require.resolve('jsdom'))] }));
const jsdomNavigate = navigation.navigate;
navigation.navigate = (window, newURL, flags) => {
  window.__navigatedTo?.push(serializeURL(newURL));
  return jsdomNavigate(window, newURL, flags);
};
const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');

const STUBS = {
  '/js/vanilla-js-tooltip.js': 'window.Tooltip = function Tooltip() {};',
  '/js/lib/dotlottie-player.js': `
    window.__lottie = [];
    customElements.define('dotlottie-player', class extends HTMLElement {
      load(file) { window.__lottie.push(['load', file]); }
      play() { window.__lottie.push(['play']); }
      stop() { window.__lottie.push(['stop']); }
      seek(frame) { window.__lottie.push(['seek', frame]); }
    });`,
};

class StubLoader extends ResourceLoader {
  constructor(stubs) {
    super();
    this.stubs = stubs;
  }
  fetch(url, options) {
    const { pathname } = new URL(url);
    if (pathname in this.stubs) return Promise.resolve(Buffer.from(this.stubs[pathname]));
    return super.fetch(url, options);
  }
}

// `ready(window)`: the page is ready when it returns true (default: its
// socket is connected, when it has one, else at once). `stubs` adds or
// replaces resources by path.
async function openPage(url, { ready, stubs = {}, beforeParse, timeoutMs = 15000 } = {}) {
  const virtualConsole = new VirtualConsole();
  const logs = [];
  let navigations = 0;
  virtualConsole.on('jsdomError', (e) => {
    if (/navigation/i.test(e.message)) navigations++;
    else logs.push('error: ' + e.message + (e.detail ? ' ' + (e.detail.stack || e.detail) : ''));
  });
  for (const level of ['log', 'info', 'warn', 'error']) {
    virtualConsole.on(level, (...args) => logs.push(level + ': ' + args.join(' ')));
  }
  const forms = [];
  const dom = await JSDOM.fromURL(url, {
    runScripts: 'dangerously',
    resources: new StubLoader({ ...STUBS, ...stubs }),
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.__navigatedTo = [];
      window.Element.prototype.scrollIntoView = function scrollIntoView() {};
      window.HTMLFormElement.prototype.submit = function submit() {
        forms.push({
          action: this.getAttribute('action') ?? '',
          method: (this.getAttribute('method') || 'get').toLowerCase(),
          fields: Object.fromEntries([...this.elements].filter((el) => el.name).map((el) => [el.name, el.value])),
        });
        navigations++;
      };
      beforeParse?.(window);
    },
  });
  const { window } = dom;
  const isReady = ready || ((w) => !w.socket || w.socket.connected);
  const deadline = Date.now() + timeoutMs;
  while (window.document.readyState !== 'complete' || !isReady(window)) {
    if (Date.now() > deadline) throw new Error(`Page ${url} did not get ready:\n` + logs.join('\n'));
    await new Promise((r) => setTimeout(r, 50));
  }

  let closed = false;
  const pageErrors = () => logs.filter((l) => l.startsWith('error: '));
  return {
    window,
    document: window.document,
    logs,
    pageErrors,
    forms: () => forms,
    navigations: () => navigations,
    // Addresses the page tried to go to (location changes, reloads).
    navigatedTo: () => [...window.__navigatedTo],
    async waitFor(predicate, what = 'the page', timeout = 5000) {
      const end = Date.now() + timeout;
      for (;;) {
        const value = await predicate();
        if (value) return value;
        if (Date.now() > end) throw new Error(`Timed out waiting for ${what}\n` + logs.slice(-10).join('\n'));
        await new Promise((r) => setTimeout(r, 25));
      }
    },
    // Safe to call more than once. Throws if the page had errors, unless
    // allowErrors is set.
    async close({ allowErrors = false } = {}) {
      if (closed) return;
      closed = true;
      window.socket?.disconnect?.();
      await new Promise((r) => setTimeout(r, 200)); // let pending requests settle
      window.close();
      const errors = pageErrors();
      if (errors.length && !allowErrors) throw new Error(`Errors on ${url}:\n` + errors.join('\n'));
    },
  };
}

module.exports = { openPage };
