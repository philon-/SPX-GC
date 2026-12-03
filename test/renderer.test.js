// The web renderer page (/renderer, views/view-renderer.handlebars): what
// it does with the commands the server sends it. A probe template records
// the calls the renderer makes into it; an OGraf graphic is a stand-in web
// component (jsdom cannot import modules), so the renderer's own handling
// of OGraf graphics (static/js/ograf_functions.js) runs as in a browser.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { io } = require('socket.io-client');
const { startServer, sleep } = require('./helpers/spx-server');
const { openPage } = require('./helpers/page');
const { post, request } = require('./helpers/http');

const PROBE = '/probe/Probe.html';

// Records each call the renderer makes, in the renderer page's __probe.
const PROBE_HTML = `<!doctype html><html><body><script>
  function rec(name, arg) {
    (parent.__probe = parent.__probe || []).push([location.pathname, name, arg]);
  }
  window.update = function (data) { rec('update', data); };
  window.play = function () { rec('play'); };
  window.next = function () { rec('next'); };
  window.stop = function () { rec('stop'); };
  window.probeFunction = function (params) { rec('probeFunction', params); };
</script></body></html>`;

// An OGraf graphic, as the module of a real one defines it.
const GRAPHIC = `
  window.__graphic = [];
  class ProbeGraphic extends HTMLElement {
    rec(name, arg) { window.__graphic.push([this.parentElement && this.parentElement.id, name, arg]); }
    async load(params) { this.rec('load', params.data); }
    async updateAction(params) { this.rec('updateAction', params.data); }
    async playAction(params) { this.rec('playAction', params && params.data); }
    async stopAction() { this.rec('stopAction'); }
    async customAction(params) { this.rec('customAction', params.id); }
    async dispose() { this.rec('dispose'); this.remove(); }
  }
  customElements.define('probe-graphic-v1.0.0', ProbeGraphic);
  // A graphic that draws into an iframe, as many do: the renderer waits for
  // the iframe before it updates and plays the graphic.
  class FramedGraphic extends ProbeGraphic {
    async load(params) {
      const frame = document.createElement('iframe');
      frame.src = '/templates/empty.html';
      this.appendChild(frame);
      this.rec('load', params.data);
    }
  }
  customElements.define('framed-graphic-v2', FramedGraphic);`;

describe('Web renderer', () => {
  let spx;
  let relay; // a socket like an extension's: SPXWebRendererMessage reaches every renderer
  const pages = [];
  before(async () => {
    spx = await startServer();
    const folder = path.join(spx.dir, 'ASSETS', 'templates', 'probe');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'Probe.html'), PROBE_HTML);
    relay = io(spx.baseUrl, { transports: ['websocket'], reconnection: false });
    await new Promise((resolve, reject) => {
      relay.once('connect', resolve);
      relay.once('connect_error', reject);
    });
  });
  after(async () => {
    relay?.close();
    // Every page is closed (and the server stopped) even when one had errors.
    const problems = [];
    for (const page of pages) await page.close().catch((e) => problems.push(e.message));
    await spx?.stop();
    if (problems.length) throw new Error(problems.join('\n'));
  });

  const open = async (query = '', options = {}) => {
    const page = await openPage(`${spx.baseUrl}/renderer${query}`, {
      ready: (w) => w.socket?.connected,
      beforeParse(window) {
        window.eval(GRAPHIC);
        options.beforeParse?.(window);
      },
    });
    pages.push(page);
    return page;
  };
  // Values made in the page (its own Array and Object) as plain ones.
  const plain = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
  const probe = (page) => plain(page.window.__probe || []);
  const callsOn = (page, layerPath, name) => probe(page).filter(([p, n]) => p === layerPath && n === name);
  const layerSrc = (page, n) => page.document.getElementById('layer' + n).getAttribute('src');
  const send = (data) => relay.emit('SPXWebRendererMessage', data);

  // What an extension or the controller sends for a template without a
  // rundown item: /gc/playout with prepopulated data.
  const playout = (command, extra = {}) =>
    post(`${spx.baseUrl}/gc/playout`, {
      prepopulated: 'true',
      command,
      relpath: PROBE,
      playserver: '-',
      playchannel: '1',
      playlayer: '1',
      webplayout: '2',
      dataformat: 'json',
      fields: [{ field: 'f0', value: 'Hello' }],
      ...extra,
    });

  describe('HTML templates', () => {
    let page;
    before(async () => {
      page = await open();
    });

    it('play loads the template into its layer, then gives it the data and plays it', async () => {
      assert.equal((await playout('play')).status, 200);
      await page.waitFor(() => callsOn(page, '/templates' + PROBE, 'play').length === 1, 'play');
      assert.match(layerSrc(page, 2), /^\/templates\/probe\/Probe\.html\?random=\d+$/);
      const calls = probe(page).map(([, name, arg]) => [name, arg]);
      assert.deepEqual(calls, [['update', '{"f0":"Hello"}'], ['play', null]]);
    });

    it('update, next and stop call the template on the same layer', async () => {
      page.window.__probe = [];
      assert.equal((await playout('update', { fields: [{ field: 'f0', value: 'Changed' }] })).status, 200);
      await page.waitFor(() => callsOn(page, '/templates' + PROBE, 'update').length === 1, 'update');
      assert.equal((await playout('next')).status, 200);
      await page.waitFor(() => callsOn(page, '/templates' + PROBE, 'next').length === 1, 'next');
      assert.equal((await playout('stop')).status, 200);
      await page.waitFor(() => callsOn(page, '/templates' + PROBE, 'stop').length === 1, 'stop');
      assert.deepEqual(
        probe(page).map(([, name, arg]) => [name, arg]),
        [['update', '{"f0":"Changed"}'], ['next', null], ['stop', null]],
      );
      assert.match(layerSrc(page, 2), /Probe\.html/, 'the template stays loaded');
    });

    it('a template function is called by name, with its parameters', async () => {
      page.window.__probe = [];
      send({ spxcmd: 'invokeFunction', webplayout: '2', function: 'probeFunction', params: 'some text' });
      await page.waitFor(() => callsOn(page, '/templates' + PROBE, 'probeFunction').length === 1, 'the function');
      assert.deepEqual(probe(page).at(-1).slice(1), ['probeFunction', 'some text']);
      // There is no OGraf graphic on the layer: nothing to warn about.
      await sleep(100);
      assert.deepEqual(page.logs.filter((l) => /^warn: .*(Error invoking|not found on OGraf)/.test(l)), []);
    });

    it('the old invoke string still calls the function, with a deprecation warning', async () => {
      page.window.__probe = [];
      assert.equal((await playout('invoke', { invoke: "probeFunction('old style')" })).status, 200);
      await page.waitFor(() => callsOn(page, '/templates' + PROBE, 'probeFunction').length === 1, 'the function');
      assert.deepEqual(probe(page).at(-1).slice(1), ['probeFunction', 'old style']);
      assert.ok(page.logs.some((l) => /^warn: .*DEPRECATION WARNING/.test(l)));
    });

    it('a function the template does not have is reported, not called', async () => {
      send({ spxcmd: 'invokeFunction', webplayout: '2', function: 'noSuchFunction', params: 'x' });
      await page.waitFor(() => page.logs.some((l) => /Function "noSuchFunction" not found on layer 2/.test(l)), 'the warning');
    });

    it('loadTemplate loads a template without playing it; clearLayer empties one layer', async () => {
      page.window.__probe = [];
      send({ spxcmd: 'loadTemplate', webplayout: '3', relpath: PROBE });
      await page.waitFor(() => /Probe\.html/.test(layerSrc(page, 3) || ''), 'layer 3 loaded');
      await sleep(200);
      assert.deepEqual(probe(page), [], 'not played');
      send({ spxcmd: 'clearLayer', layerno: '3' });
      await page.waitFor(() => /\/templates\/empty\.html\?random=/.test(layerSrc(page, 3)), 'layer 3 cleared');
      assert.match(layerSrc(page, 2), /Probe\.html/, 'other layers keep their template');
    });

    it('panic clears every layer and stops the watermark', async () => {
      page.window.__lottie.length = 0;
      assert.equal((await request(`${spx.baseUrl}/api/v1/panic`)).status, 200);
      await page.waitFor(() => [1, 2, 3, 4, 5].every((n) => /empty\.html/.test(layerSrc(page, n) || '')), 'all layers cleared');
      assert.ok(page.window.__lottie.some(([what]) => what === 'stop'));
      await page.waitFor(() => page.document.getElementById('root').style.opacity === '1', 'the renderer shown again');
    });

    it('sets and removes the project background', async () => {
      const root = page.document.getElementById('root');
      send({ spxcmd: 'setRendererBackgroundImage', background: 'media/images/bg.png' });
      await page.waitFor(() => /media\/images\/bg\.png/.test(root.style.backgroundImage), 'the background');
      assert.equal(root.style.backgroundImage, 'url(/media/images/bg.png)');
      send({ spxcmd: 'setRendererBackgroundImage', background: '' });
      await page.waitFor(() => root.style.backgroundImage === '', 'no background');
    });

    it('forceWM shows the watermark animation', async () => {
      page.window.__lottie.length = 0;
      send({ spxcmd: 'forceWM' });
      await page.waitFor(() => page.window.__lottie.some(([what]) => what === 'play'), 'the watermark played');
      assert.deepEqual(plain(page.window.__lottie).slice(0, 3), [['load', '/img/json/wm-0.json'], ['seek', 0], ['play']]);
    });
  });

  describe('OGraf graphics', () => {
    let page;
    before(async () => {
      page = await open();
    });
    const graphic = () => plain(page.window.__graphic);
    const resetGraphic = () => (page.window.__graphic.length = 0);
    const ografPlay = (extra = {}) => ({
      spxcmd: 'playTemplate',
      projectFormat: 'OGRAF',
      webplayout: '4',
      relpath: '/probe/Lower.ograf.json',
      ografProps: { id: 'probe-graphic', version: '1.0.0', graphicPath: '/probe/lower.mjs' },
      fields: [{ name: 'Ada' }, {}, { role: 'Pioneer' }],
      ...extra,
    });

    it('play adds the graphic to its layer, loads it with the data, then updates and plays it', async () => {
      send(ografPlay());
      await page.waitFor(() => graphic().some(([, name]) => name === 'playAction'), 'playAction');
      const data = { name: 'Ada', role: 'Pioneer' };
      assert.deepEqual(graphic(), [
        ['div4', 'load', data],
        ['div4', 'updateAction', data],
        ['div4', 'playAction', data],
      ]);
      const element = page.document.querySelector('#div4 > probe-graphic-v1\\.0\\.0');
      assert.ok(element, 'in the OGraf layer');
      assert.equal(element.className, 'ografRenderTarget');
    });

    it('update gives the playing graphic the new data', async () => {
      resetGraphic();
      send({ spxcmd: 'updateTemplate', projectFormat: 'OGRAF', webplayout: '4', fields: [{ name: 'Grace' }] });
      await page.waitFor(() => graphic().length > 0, 'updateAction');
      assert.deepEqual(graphic(), [['div4', 'updateAction', { name: 'Grace' }]]);
      assert.deepEqual(page.pageErrors(), []);
    });

    it('next, custom actions and stop go to the graphic', async () => {
      resetGraphic();
      send({ spxcmd: 'nextTemplate', projectFormat: 'OGRAF', webplayout: '4' });
      send({ spxcmd: 'customAction', projectFormat: 'OGRAF', webplayout: '4', id: 'highlight' });
      send({ spxcmd: 'stopTemplate', projectFormat: 'OGRAF', webplayout: '4' });
      await page.waitFor(() => graphic().some(([, name]) => name === 'stopAction'), 'stopAction');
      assert.deepEqual(
        graphic().map(([, name, arg]) => (name === 'customAction' ? [name, arg] : [name])),
        [['playAction'], ['customAction', 'highlight'], ['stopAction']],
      );
    });

    it('a new play on the layer replaces the graphic', async () => {
      resetGraphic();
      send(ografPlay({ fields: [{ name: 'Linus' }] }));
      await page.waitFor(() => graphic().some(([, name]) => name === 'playAction'), 'playAction');
      assert.deepEqual(graphic().map(([, name]) => name), ['dispose', 'load', 'updateAction', 'playAction']);
      assert.equal(page.document.querySelectorAll('#div4 > *').length, 1);
    });

    it('a graphic with an iframe is played once its iframe has loaded', async () => {
      resetGraphic();
      send(ografPlay({ webplayout: '5', ografProps: { id: 'framed-graphic', version: '2', graphicPath: '/probe/framed.mjs' } }));
      await page.waitFor(() => graphic().some(([, name]) => name === 'playAction'), 'playAction');
      assert.deepEqual(graphic().map(([layer, name]) => [layer, name]), [['div5', 'load'], ['div5', 'updateAction'], ['div5', 'playAction']]);
      assert.ok(page.document.querySelector('#div5 iframe'));
    });

    it('a custom action on a layer without a graphic does nothing', async () => {
      resetGraphic();
      send({ spxcmd: 'customAction', projectFormat: 'OGRAF', webplayout: '3', id: 'highlight' });
      await sleep(200);
      assert.deepEqual(graphic(), []);
      assert.deepEqual(page.pageErrors(), []);
    });

    it('panic empties the OGraf layers', async () => {
      assert.equal((await request(`${spx.baseUrl}/api/v1/panic`)).status, 200);
      await page.waitFor(() => page.document.getElementById('div4').innerHTML === '', 'layer 4 emptied');
    });
  });

  describe('which renderer plays what', () => {
    it('a preview renderer plays previews only, always on layer 1', async () => {
      const preview = await open('?preview=true');
      const program = await open();
      // A preview from the controller (its item focused).
      assert.equal((await playout('preview', { webplayout: '3' })).status, 200);
      await preview.waitFor(() => callsOn(preview, '/templates' + PROBE, 'play').length === 1, 'the preview');
      assert.match(layerSrc(preview, 1), /Probe\.html/);
      await sleep(200);
      assert.deepEqual(probe(program), [], 'the program renderer ignores previews');
      // A program play: only the program renderer.
      assert.equal((await playout('play', { webplayout: '3' })).status, 200);
      await program.waitFor(() => callsOn(program, '/templates' + PROBE, 'play').length === 1, 'the play');
      assert.match(layerSrc(program, 3), /Probe\.html/);
      assert.equal(callsOn(preview, '/templates' + PROBE, 'play').length, 1, 'the preview renderer ignores plays');
    });

    it("a play meant for the controller's own preview (autoPlayLocal) is ignored elsewhere", async () => {
      const page = await open();
      send({ spxcmd: 'playTemplate', modify: 'autoPlayLocal', webplayout: '2', relpath: PROBE, fields: [{ f0: 'x' }] });
      await sleep(300);
      assert.equal(layerSrc(page, 2), 'about:blank');
    });

    it('a renderer limited to some layers ignores the others', async () => {
      const limited = await open('?layers=[3]');
      assert.equal((await playout('play', { webplayout: '2' })).status, 200);
      assert.equal((await playout('play', { webplayout: '3' })).status, 200);
      await limited.waitFor(() => callsOn(limited, '/templates' + PROBE, 'play').length === 1, 'the play on layer 3');
      assert.match(layerSrc(limited, 3), /Probe\.html/);
      assert.equal(layerSrc(limited, 2), 'about:blank');
      assert.ok(limited.logs.some((l) => /Layer 2 blocked/.test(l)));
    });

    it('a remote renderer reloads with the layers sent to its name', async () => {
      const studio = await open('?remote=true&name=Studio');
      const other = await open('?remote=true&name=Other');
      send({ spxcmd: 'reloadRendererWithLayers', name: 'STUDIO', layers: [1, 2] });
      await studio.waitFor(() => studio.navigations() === 1, 'the reload');
      await sleep(100);
      assert.equal(other.navigations(), 0, 'another name is not reloaded');
    });

    it("the controller's commands are not for the renderer: loading a rundown leaves it in place", async () => {
      const page = await open();
      assert.equal((await request(`${spx.baseUrl}/api/v1/rundown/load?file=MyFirstProject/MySecondRundown`)).status, 200);
      await sleep(500);
      assert.deepEqual(page.navigatedTo(), []);
    });
  });
});
