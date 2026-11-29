// Values from project profiles, templates and app config are escaped when
// the server builds HTML (Handlebars helpers in server.js).

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { startServer } = require('./helpers/spx-server');

// A value that, written into HTML unescaped, creates an element with this
// id: from text, from a quoted attribute, and from inside a <select> (where
// most tags are ignored but <input> closes the select). No "/", so it is
// also usable as a file name.
const INJECT = (id) => `"><input id="${id}">`;
// File names can't hold " < > on Windows. There an unescaped &amp; shows as
// "&", which the decoded-value checks below catch.
const fileNameValue = (id) => (process.platform === 'win32' ? `${id} &amp; 'x'` : INJECT(id));

// True when `text` is in the page as decoded text or attribute value, i.e.
// the value was rendered (so "no injected element" is not vacuous).
function rendered(document, text) {
  const walker = document.createTreeWalker(document, 4 /* NodeFilter.SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.data.includes(text)) return true;
  }
  return [...document.querySelectorAll('*')].some((el) => [...el.attributes].some((a) => a.value.includes(text)));
}

describe('HTML built by the server', () => {
  it('escapes profile and template values in the controller page', async () => {
    const spx = await startServer({ casparcg: true });
    try {
      const profileFile = path.join(spx.dir, 'DATAROOT', 'MyFirstProject', 'profile.json');
      const profile = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
      profile.showExtras = profile.showExtras || {};
      profile.showExtras.CustomControls = [
        { ftype: 'button', description: '<b id="desc">', text: '"><img id="txt">', fcall: "demo_popup('hi')", bgclass: 'bg_blue' },
      ];
      profile.templates[0].description = '<img id="tdesc" src=x>';
      fs.writeFileSync(profileFile, JSON.stringify(profile));

      const html = await (await fetch(`${spx.baseUrl}/gc/MyFirstProject/MyFirstRundown`)).text();
      assert.ok(!html.includes('<b id="desc">'), 'control description not escaped');
      assert.ok(html.includes('&lt;b id=&quot;desc&quot;&gt;'));
      assert.ok(!html.includes('<img id="txt">'), 'control text not escaped');
      assert.ok(!html.includes('<img id="tdesc"'), 'template description not escaped');
      // fcall is JavaScript by design: still works once the attribute is decoded.
      assert.ok(html.includes('onClick="demo_popup(&#39;hi&#39;)"'));
    } finally {
      await spx.stop();
    }
  });

  // Every value that a helper writes into the controller page: custom
  // controls, the playout info and collapsed headline of rundown items, the
  // file list options, the CasparCG server menu and plugin folder names.
  it('escapes every value the controller page helpers write', async () => {
    const spx = await startServer({ casparcg: true });
    try {
      const project = path.join(spx.dir, 'DATAROOT', 'MyFirstProject');
      const profileFile = path.join(project, 'profile.json');
      const profile = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
      profile.showExtras = profile.showExtras || {};
      profile.showExtras.CustomControls = [
        { ftype: 'button', description: 'b', text: 'b', fcall: 'f()', bgclass: INJECT('bgclass') },
        { ftype: 'togglebutton', description: 't', text0: INJECT('text0'), text1: INJECT('text1'), fcall: 'f()', bgclass: INJECT('tbgclass') },
        {
          ftype: 'selectbutton', description: 's', text: INJECT('stext'), fcall: 'f', bgclass: INJECT('sbgclass'),
          items: [{ text: INJECT('optext'), value: INJECT('opvalue') }],
        },
      ];
      fs.writeFileSync(profileFile, JSON.stringify(profile));

      // An unescaped & turns "&lt;b&gt;" into "<b>" (the headline strips
      // real tags before escaping, so this is the visible difference).
      const HEADLINE = 'Tom & Jerry &lt;b&gt;';
      const fileName = fileNameValue('file') + '.png';
      fs.mkdirSync(path.join(spx.dir, 'ASSETS', 'media', 'sec-files'), { recursive: true });
      fs.writeFileSync(path.join(spx.dir, 'ASSETS', 'media', 'sec-files', fileName), '');
      const rundownFile = path.join(project, 'data', 'MyFirstRundown.json');
      const rundown = JSON.parse(fs.readFileSync(rundownFile, 'utf8'));
      Object.assign(rundown.templates[0], {
        itemID: INJECT('itemid'), playserver: INJECT('pserver'), playchannel: INJECT('pchannel'),
        playlayer: INJECT('player'), out: INJECT('pout'),
      });
      rundown.templates[0].DataFields.unshift({ field: 'f97', ftype: 'textfield', title: 'Headline', value: HEADLINE });
      rundown.templates[0].DataFields.push({ field: 'f98', ftype: 'filelist', title: 'File', assetfolder: '/media/sec-files/', extension: 'png', value: '' });
      fs.writeFileSync(rundownFile, JSON.stringify(rundown, null, 2));

      // (Folders starting with "_" or "." are not listed, so only this
      // <script> line, not the "disabled plugin" comment, gets a folder name.)
      const plugin = fileNameValue('plugin');
      fs.mkdirSync(path.join(spx.dir, 'ASSETS', 'plugins', plugin));

      const config = JSON.parse(fs.readFileSync(path.join(spx.dir, 'config.json'), 'utf8'));
      Object.assign(config.casparcg.servers[0], { name: INJECT('ssname'), host: INJECT('sshost') });
      const saved = await fetch(`${spx.baseUrl}/config`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config),
      });
      assert.equal(saved.status, 200);

      const html = await (await fetch(`${spx.baseUrl}/gc/MyFirstProject/MyFirstRundown`)).text();
      const { document } = new JSDOM(html).window;
      const values = {
        bgclass: 'button bgclass', text0: 'togglebutton text0', text1: 'togglebutton text1', tbgclass: 'togglebutton bgclass',
        stext: 'selectbutton text', sbgclass: 'selectbutton bgclass', optext: 'selectbutton option text', opvalue: 'selectbutton option value',
        itemid: 'item ID', pserver: 'playout server', pchannel: 'playout channel', player: 'playout layer', pout: 'playout out',
        ssname: 'CasparCG server name', sshost: 'CasparCG server host',
      };
      for (const [id, what] of Object.entries(values)) {
        assert.equal(document.getElementById(id), null, `${what} not escaped`);
        assert.ok(rendered(document, INJECT(id)), `${what} not in the page`);
      }

      const headlines = [...document.querySelectorAll('[id^="datapreview_"]')].map((el) => el.textContent);
      assert.ok(headlines.includes(HEADLINE), `collapsed headline not escaped: ${JSON.stringify(headlines)}`);

      assert.equal(document.getElementById('file'), null, 'file list option not escaped');
      const option = [...document.querySelectorAll('option')].find((o) => o.textContent === fileName);
      assert.ok(option, 'file list option text not escaped (or missing)');
      assert.equal(option.value, '/media/sec-files/' + fileName, 'file list option value');

      assert.equal(document.getElementById('plugin'), null, 'plugin name not escaped');
      const src = `/plugins/${encodeURIComponent(plugin)}/init.js`;
      assert.ok([...document.scripts].some((el) => el.getAttribute('src') === src), 'plugin script src');
    } finally {
      await spx.stop();
    }
  });

  // Item IDs (settable with /api/v1/changeItemID) and field values end up
  // inside JavaScript strings in onclick/onmouseover attributes. HTML
  // escaping does not protect those: the browser decodes &#39; back to '
  // before running the handler.
  it('keeps item IDs and field values inside the strings of event handlers', async () => {
    const spx = await startServer();
    try {
      // The space would also split an unquoted attribute value.
      const PAYLOAD = "x'); globalThis.pwned=1; //";
      const CSS_ESCAPE = (s) => s.replace(/["\\]/g, '\\$&');
      const project = 'MyFirstProject';
      const rundownFile = path.join(spx.dir, 'DATAROOT', project, 'data', 'MyFirstRundown.json');
      const rundown = JSON.parse(fs.readFileSync(rundownFile, 'utf8'));
      const item = rundown.templates[0];
      item.DataFields.push({ field: 'f99', ftype: 'filebrowser', title: 'Pic', assetfolder: '/media', extension: 'png', value: PAYLOAD });
      fs.writeFileSync(rundownFile, JSON.stringify(rundown, null, 2));
      const changed = await fetch(`${spx.baseUrl}/api/v1/changeItemID?` + new URLSearchParams({ rundownfile: rundownFile, ID: item.itemID, newID: PAYLOAD }));
      assert.equal(changed.status, 200);

      for (const page of ['', '/light']) {
        const html = await (await fetch(`${spx.baseUrl}/gc/${project}/MyFirstRundown${page}`)).text();
        const { document } = new JSDOM(html).window;
        const calls = [];
        const record = (name) => (...args) => calls.push({ name, args });
        const context = vm.createContext(Object.fromEntries(
          ['tip', 'copyItemID', 'revealItemID', 'revealItemLayer', 'revealItemTiming', 'help', 'alert'].map((n) => [n, record(n)])
        ));
        let handlers = 0;
        for (const el of document.querySelectorAll('*')) {
          for (const attr of el.attributes) {
            // attr.value is the decoded text the browser runs.
            if (!/^on/i.test(attr.name) || !attr.value.includes('pwned')) continue;
            handlers++;
            vm.runInContext(`(function () { ${attr.value}\n}).call({})`, context);
          }
        }
        const view = page ? 'light controller' : 'controller';
        assert.ok(handlers > 0, `${view}: no handler contains the payload`);
        assert.equal(context.pwned, undefined, `${view}: the payload ran as code`);
        // The handlers still get the real values.
        assert.ok(calls.some((c) => c.name === 'tip' && c.args[0] === 'Copy ID ' + PAYLOAD), `${view}: ID tip`);
        assert.ok(calls.some((c) => c.name === 'alert' && c.args[0] === `/media png ${PAYLOAD}`), `${view}: browse button`);
        if (!page) assert.ok(calls.some((c) => c.name === 'copyItemID' && c.args[0] === PAYLOAD), `${view}: copy ID button`);
        assert.ok(document.querySelector(`[data-spx-epoch="${CSS_ESCAPE(PAYLOAD)}"]`), `${view}: data-spx-epoch split into other attributes`);
      }
    } finally {
      await spx.stop();
    }
  });

  // The project config page looks up 'error.' + ?ERR= as a language string.
  // lang() used to do eval('lang.' + str), so a link (also from another
  // site: GET pages are open cross-site) ran code on the server.
  it('language strings are looked up without eval', async () => {
    const spx = await startServer();
    try {
      const marker = path.join(spx.dir, 'sec-lang-marker');
      const ERR = `x;require('fs').writeFileSync(${JSON.stringify(marker)}, '1');//`;
      const res = await fetch(`${spx.baseUrl}/show/MyFirstProject/config?ERR=${encodeURIComponent(ERR)}`, {
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      });
      assert.equal(res.status, 200);
      assert.match(await res.text(), /error\.x;require\(/, 'the ERR value reached the page');
      assert.equal(fs.existsSync(marker), false, 'the ERR value ran as code');

      const html = await (await fetch(`${spx.baseUrl}/gc/MyFirstProject/MyFirstRundown`)).text();
      const english = JSON.parse(fs.readFileSync(path.join(spx.dir, 'locales', 'english.json'), 'utf8'));
      assert.ok(html.includes(english.button.play), 'button.play string rendered');
    } finally {
      await spx.stop();
    }
  });
});
