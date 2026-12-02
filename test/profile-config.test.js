// Editing a project's settings (profile.json) on its settings page:
// importing templates, re-importing, removing, extras and the background.
//
// The page sends these as form posts and gets the settings page back
// through a redirect. Each must make exactly its change to profile.json.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { startServer, sleep } = require('./helpers/spx-server');
const { postForm } = require('./helpers/http');

const PROJECT = 'MyFirstProject';
const HTML_PACK = '/softpix/html/Template_Pack_1.4.0';
const OGRAF_PACK = '/softpix/ograf/Template_Pack_1.4.0';

// A template entry without its import time.
const withoutImported = ({ imported, ...rest }) => rest;

describe('Project settings', () => {
  let spx;
  let profileFile;
  let original; // the fixture profile
  before(async () => {
    spx = await startServer();
    profileFile = spx.profileFile(PROJECT);
    original = fs.readFileSync(profileFile, 'utf8');
  });
  after(async () => {
    await spx?.stop();
  });

  const profile = () => JSON.parse(fs.readFileSync(profileFile, 'utf8'));
  const setProfile = (data) => fs.writeFileSync(profileFile, JSON.stringify(data, null, 2));
  const reset = () => fs.writeFileSync(profileFile, original);
  const templatesDir = (pack) => path.join(spx.dir, 'ASSETS', 'templates', ...pack.split('/').filter(Boolean));
  const config = (fields, route = '') => postForm(`${spx.baseUrl}/show/${PROJECT}/config${route}`, { showFolder: PROJECT, ...fields });
  const assertBackToSettings = (res) => {
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `/show/${PROJECT}/config`);
  };

  it('the settings page lists the project templates', async () => {
    const res = await fetch(`${spx.baseUrl}/show/${PROJECT}/config`);
    assert.equal(res.status, 200);
    const html = await res.text();
    for (const t of profile().templates) assert.ok(html.includes(`value="${t.relpath}"`), t.relpath);
  });

  describe('templates', () => {
    it('importing a template appends its definition, and changes nothing else', async () => {
      reset();
      const before = profile();
      // The template browser sends the folder as shown (forward slashes).
      const res = await config({ command: 'addtemplate', curFolder: templatesDir(HTML_PACK).split(path.sep).join('/'), template: 'INFO_LEFT.html' });
      assertBackToSettings(res);
      const after = profile();
      assert.deepEqual(after.templates.slice(0, -1), before.templates);
      const added = after.templates.at(-1);
      assert.equal(added.relpath, `${HTML_PACK}/INFO_LEFT.html`);
      // The fixture's INFO_LEFT entry was imported from the same file.
      assert.deepEqual(withoutImported(added), withoutImported(before.templates[1]));
      assert.ok(Number(added.imported) > Number(before.templates[1].imported), 'import time');
      assert.deepEqual({ ...after, templates: null, updated: null }, { ...before, templates: null, updated: null });
    });

    it('importing several templates appends them in order', async () => {
      reset();
      const before = profile();
      const res = await config({ command: 'addtemplates', curFolder: templatesDir(HTML_PACK), templates: JSON.stringify(['NAME_RIGHT.html', 'NAME_LEFT.html']) });
      assertBackToSettings(res);
      const after = profile();
      assert.deepEqual(after.templates.slice(0, -2), before.templates);
      assert.deepEqual(after.templates.slice(-2).map(withoutImported), [before.templates[4], before.templates[3]].map(withoutImported));
    });

    it('importing an OGraf template converts its schema to fields', async () => {
      reset();
      const res = await config({ command: 'addtemplate', curFolder: templatesDir(OGRAF_PACK), template: 'NAME_LEFT.ograf.json' });
      assertBackToSettings(res);
      const added = profile().templates.at(-1);
      const ograf = JSON.parse(fs.readFileSync(path.join(templatesDir(OGRAF_PACK), 'NAME_LEFT.ograf.json'), 'utf8'));
      assert.equal(added.relpath, `${OGRAF_PACK}/NAME_LEFT.ograf.json`);
      assert.deepEqual(added.ografProps, { id: ograf.id, version: ograf.version, graphicPath: `${OGRAF_PACK}/${ograf.main}` });
      assert.equal(added.description, ograf.description);
      assert.equal(added.playlayer, ograf.v_spx.playlayer);
      assert.deepEqual(added.DataFields.map((f) => f.field), Object.keys(ograf.schema.properties));
      const f0 = added.DataFields.find((f) => f.field === 'f0');
      assert.deepEqual([f0.ftype, f0.title, f0.value], ['textfield', 'Fullname', 'Murph Cooper']);
    });

    it('re-importing replaces the template at its index (also index 0)', async () => {
      reset();
      const fresh = profile();
      const edited = profile();
      edited.templates[0].description = 'edited';
      edited.templates[0].DataFields = [];
      setProfile(edited);
      // As the page sends it: the folder and file name from the relpath.
      const res = await config({ command: 'addtemplate', curFolder: HTML_PACK, template: 'BUMPER.html', replaceIndex: '0' });
      assertBackToSettings(res);
      const after = profile();
      assert.deepEqual(after.templates.map(withoutImported), fresh.templates.map(withoutImported));
    });

    it('removing a template removes it, and its use of project variables', async () => {
      reset();
      const before = profile();
      const [, info, name] = before.templates.map((t) => t.relpath);
      before.variables = [{ prvar: 'v1', ftype: 'textfield', title: 'Shared', value: 'x', users: [info, name] }];
      setProfile(before);
      const res = await config({ TemplIndex: '1' }, '/removeTemplate');
      assertBackToSettings(res);
      const after = profile();
      assert.deepEqual(after.templates, before.templates.filter((t, i) => i !== 1));
      assert.deepEqual(after.variables, [{ ...before.variables[0], users: [name] }]);
    });

    it('removing a template that is not there is refused and changes nothing', async () => {
      reset();
      const res = await config({ TemplIndex: '99' }, '/removeTemplate');
      assert.equal(res.status, 400);
      assert.equal(fs.readFileSync(profileFile, 'utf8'), original);
    });
  });

  describe('extras', () => {
    const selectButton = {
      description: 'Selectbutton demo', ftype: 'selectbutton', bgclass: 'bg_blue', text: 'Play',
      fcall: 'playSelectedAudio', value: 'media/wav/applause.wav',
    };

    it('adding an extra adds the default control of its type', async () => {
      reset();
      const res = await config({ command: 'addshowextra', ftype: 'selectbutton' });
      assertBackToSettings(res);
      const controls = profile().showExtras.CustomControls;
      assert.equal(controls.length, 1);
      assert.deepEqual({ ...controls[0], items: null }, { ...selectButton, items: null });
      assert.deepEqual(controls[0].items.map((i) => i.text), ['Applause', 'No!', 'Yesss!']);
    });

    it('saving an extra replaces it with the form values, adds a new option and drops emptied ones', async () => {
      reset();
      const p = profile();
      p.showExtras = { CustomControls: [{ ftype: 'button', text: 'First' }, { ...selectButton, items: [] }] };
      setProfile(p);
      const res = await config(
        {
          ExtraIndex: '1',
          'extraData[ftype]': 'selectbutton',
          'extraData[description]': 'Sounds',
          'extraData[bgclass]': 'bg_red',
          'extraData[text]': 'Go',
          'extraData[fcall]': 'playSelectedAudio',
          'extraData[value]': 'media/wav/yes.wav',
          // Two options emptied by the operator, between two kept ones.
          'extraData[items][0][text]': 'Keep 1',
          'extraData[items][0][value]': 'k1',
          'extraData[items][1][text]': '',
          'extraData[items][1][value]': '',
          'extraData[items][2][text]': '',
          'extraData[items][2][value]': '',
          'extraData[items][3][text]': 'Keep 2',
          'extraData[items][3][value]': 'k2',
          newTXT: 'New',
          newVAL: 'n',
        },
        '/saveExtra'
      );
      assertBackToSettings(res);
      assert.deepEqual(profile().showExtras.CustomControls, [
        { ftype: 'button', text: 'First' },
        {
          ftype: 'selectbutton', description: 'Sounds', bgclass: 'bg_red', text: 'Go', fcall: 'playSelectedAudio', value: 'media/wav/yes.wav',
          items: [{ text: 'Keep 1', value: 'k1' }, { text: 'Keep 2', value: 'k2' }, { text: 'New', value: 'n' }],
        },
      ]);
    });

    it('removing an extra removes only that one', async () => {
      reset();
      const p = profile();
      p.showExtras = { customscript: 'x.js', CustomControls: [{ text: 'A' }, { text: 'B' }, { text: 'C' }] };
      setProfile(p);
      const res = await config({ ExtraIndex: '1' }, '/removeExtra');
      assertBackToSettings(res);
      assert.deepEqual(profile().showExtras, { customscript: 'x.js', CustomControls: [{ text: 'A' }, { text: 'C' }] });
    });
  });

  describe('general settings', () => {
    it('saving sets the background, and tells the renderers', async () => {
      reset();
      const before = profile();
      const sent = spx.listener.next('SPXMessage2Client', (m) => m.spxcmd === 'setRendererBackgroundImage');
      const res = await config({ background: 'media/images/hd/bg.png' }, '/saveGeneralSettings');
      assertBackToSettings(res);
      assert.equal((await sent).background, 'media/images/hd/bg.png');
      const after = profile();
      assert.deepEqual(after.general, { background: 'media/images/hd/bg.png' });
      assert.deepEqual(after.templates, before.templates);
    });
  });

  // A project without a profile (or no project at all): reported, not left
  // hanging, and no profile is made up.
  it('edits of a project that does not exist answer with an error', async () => {
    const url = (route) => `${spx.baseUrl}/show/NoSuchProject/config${route}`;
    const fields = { showFolder: 'NoSuchProject', TemplIndex: '0', ExtraIndex: '0', background: 'x.png' };
    const sent = spx.listener.record('SPXMessage2Client');
    for (const route of ['/removeTemplate', '/removeExtra', '/saveExtra', '/saveGeneralSettings']) {
      const res = await postForm(url(route), fields);
      assert.ok(res.status >= 400 && res.status < 600, `${route}: ${res.status}`);
    }
    assert.equal(fs.existsSync(path.join(spx.dir, 'DATAROOT', 'NoSuchProject')), false);
    assert.deepEqual(sent.messages().filter((m) => m.spxcmd === 'setRendererBackgroundImage'), [], 'renderers keep their background');
  });

  it('importing a file without SPXGCTemplateDefinition shows the "definition missing" message and changes nothing', async () => {
    const folder = path.join(spx.dir, 'ASSETS', 'templates', 'nodefinition');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'Plain.html'), '<!doctype html><html><body><p>No definition here</p></body></html>');
    const before = fs.readFileSync(profileFile, 'utf8');
    const res = await config({ command: 'addtemplate', curFolder: folder.split(path.sep).join('/'), template: 'Plain.html' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `/show/${PROJECT}/config?ERR=templateDefinitionMissing`);
    assert.equal(fs.readFileSync(profileFile, 'utf8'), before);
  });

  // Third-party OGraf graphics have no SPX settings (v_spx) in their
  // manifest. Their layers used to be imported as "NaN".
  it('importing an OGraf template without SPX settings gives it the default layers', async () => {
    const before = fs.readFileSync(profileFile, 'utf8');
    const folder = path.join(spx.dir, 'ASSETS', 'templates', 'plainograf');
    fs.mkdirSync(folder, { recursive: true });
    const manifest = {
      id: 'example-lower-third',
      version: '1.0.0',
      name: 'Lower third',
      main: 'lower.mjs',
      schema: { type: 'object', properties: { name: { type: 'string', title: 'Name', default: 'Ada' } } },
    };
    fs.writeFileSync(path.join(folder, 'Lower.ograf.json'), JSON.stringify(manifest));
    const res = await config({ command: 'addtemplate', curFolder: folder.split(path.sep).join('/'), template: 'Lower.ograf.json' });
    assertBackToSettings(res);
    const added = profile().templates.at(-1);
    assert.deepEqual([added.playserver, added.playchannel, added.playlayer, added.webplayout], ['OVERLAY', '1', '1', '1']);
    assert.equal(added.relpath, '/plainograf/Lower.ograf.json');
    assert.equal(added.ografProps.graphicPath, '/plainograf/lower.mjs');
    assert.deepEqual(added.DataFields.map((f) => [f.field, f.ftype, f.value]), [['name', 'textfield', 'Ada']]);
    fs.writeFileSync(profileFile, before);
  });

  // The server loads an HTML template (scripts and all) only to read its
  // definition. Its timers used to keep running in the server afterwards.
  it("importing an HTML template stops the template's own timers", async () => {
    const before = fs.readFileSync(profileFile, 'utf8');
    const ticks = [];
    const counter = http.createServer((req, res) => {
      ticks.push(req.url);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end('ok');
    });
    await new Promise((resolve) => counter.listen(0, '127.0.0.1', resolve));
    try {
      const folder = path.join(spx.dir, 'ASSETS', 'templates', 'ticking');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(
        path.join(folder, 'Ticking.html'),
        `<!doctype html><html><body><script>
          window.SPXGCTemplateDefinition = { description: 'Ticking', playlayer: '9', DataFields: [] };
          setInterval(function () {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', 'http://127.0.0.1:${counter.address().port}/tick');
            xhr.send();
          }, 20);
        </script></body></html>`,
      );
      const res = await config({ command: 'addtemplate', curFolder: folder.split(path.sep).join('/'), template: 'Ticking.html' });
      assertBackToSettings(res);
      const added = profile().templates.at(-1);
      assert.equal(added.description, 'Ticking');
      assert.deepEqual([added.playlayer, added.webplayout], ['5', '5'], 'at most 5, and 5 when not set');
      assert.deepEqual(added.DataFields, [{ ftype: 'instruction', value: 'No editable fields' }]);

      await sleep(300);
      const counted = ticks.length;
      await sleep(300);
      assert.equal(ticks.length, counted, 'the template still runs in the server');
    } finally {
      counter.close();
      counter.closeAllConnections();
      fs.writeFileSync(profileFile, before);
    }
  });

  // The project comes from the form's showFolder. Empty, it used to name
  // the dataroot itself, and a profile.json was written there.
  it('edits without a project name answer 404 and write nothing into the dataroot', async () => {
    const fields = { showFolder: '', TemplIndex: '0', ExtraIndex: '0', background: 'x.png', command: 'addtemplate', curFolder: '', template: 'x.html' };
    for (const route of ['/removeTemplate', '/removeExtra', '/saveExtra', '/saveTemplate', '/saveGeneralSettings', '']) {
      const res = await postForm(`${spx.baseUrl}/show/${PROJECT}/config${route}`, fields);
      assert.equal(res.status, 404, `${route || 'config'}: ${res.status}`);
    }
    assert.equal(fs.existsSync(path.join(spx.dir, 'DATAROOT', 'profile.json')), false);
  });
});
