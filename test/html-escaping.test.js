// Values from project profiles, templates and app config are escaped when
// the server builds HTML (Handlebars helpers in server.js).

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { startServer } = require('./helpers/spx-server');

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

  it('language strings are looked up without eval', async () => {
    const spx = await startServer();
    try {
      const html = await (await fetch(`${spx.baseUrl}/gc/MyFirstProject/MyFirstRundown`)).text();
      const english = JSON.parse(fs.readFileSync(path.join(spx.dir, 'locales', 'english.json'), 'utf8'));
      assert.ok(html.includes(english.button.play), 'button.play string rendered');
    } finally {
      await spx.stop();
    }
  });
});
