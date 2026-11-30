// App config: the config page (GET/POST /config), the controller's config
// toggles (/gc/saveConfigChanges) and config values written into the
// controller page.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { startServer } = require('./helpers/spx-server');
const { readConfig } = require('./helpers/auth');

const post = (url, body, signal = AbortSignal.timeout(10000)) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });

// Submits the config form as the browser does: loads GET /config, lets
// `edit` change the form, posts its fields urlencoded.
async function submitConfigPage(spx, edit = () => {}) {
  const html = await (await fetch(`${spx.baseUrl}/config`)).text();
  const { window } = new JSDOM(html);
  const form = window.document.getElementById('config');
  assert.ok(form, 'config form on the page');
  edit(form);
  const fields = new URLSearchParams([...new window.FormData(form)]);
  window.close();
  return fetch(`${spx.baseUrl}/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: fields,
    signal: AbortSignal.timeout(10000),
  });
}

describe('The config page (POST /config)', () => {
  let spx;
  before(async () => {
    spx = await startServer({
      general: {
        apikey: 'secret',
        allowedOrigins: ['http://panel.example'],
        disableSeveralControllersWarning: true,
        renderer: 'popup',
      },
    });
  });
  after(async () => {
    await spx?.stop();
  });

  it('saving the page keeps the settings that are not on it (API key, allowed origins, ...)', async () => {
    const before = readConfig(spx).general;
    const res = await submitConfigPage(spx, (form) => {
      form.querySelector('[name="general[greeting]"]').value = 'saved from the page';
    });
    assert.equal(res.status, 200);
    const after = readConfig(spx).general;
    assert.equal(after.greeting, 'saved from the page');
    for (const key of ['apikey', 'allowedOrigins', 'disableSeveralControllersWarning', 'renderer', 'templatesource', 'username', 'password']) {
      assert.deepEqual(after[key], before[key], key);
    }
    // Companion keeps working with its key; others are still refused.
    assert.equal((await fetch(`${spx.baseUrl}/api/v1/item/play?apikey=secret`)).status, 200);
    assert.equal((await fetch(`${spx.baseUrl}/api/v1/item/play`)).status, 401);
  });

  it('adds a CasparCG server from the New* fields, without saving those fields', async () => {
    const res = await submitConfigPage(spx, (form) => {
      form.querySelector('[name="NewName"]').value = 'AUTHNEW';
      form.querySelector('[name="NewHost"]').value = '127.0.0.9';
      form.querySelector('[name="NewPort"]').value = '5250';
    });
    assert.equal(res.status, 200);
    const saved = readConfig(spx);
    assert.deepEqual(saved.casparcg.servers, [{ name: 'AUTHNEW', host: '127.0.0.9', port: '5250' }]);
    for (const key of ['NewName', 'NewHost', 'NewPort']) assert.equal(key in saved, false, key);

    // A second one is added after the existing rows.
    await submitConfigPage(spx, (form) => {
      form.querySelector('[name="NewName"]').value = 'AUTHTWO';
      form.querySelector('[name="NewHost"]').value = '127.0.0.10';
      form.querySelector('[name="NewPort"]').value = '5251';
    });
    assert.deepEqual(readConfig(spx).casparcg.servers.map((s) => s.name), ['AUTHNEW', 'AUTHTWO']);

    // Only a complete new row is added.
    const partial = await submitConfigPage(spx, (form) => {
      form.querySelector('[name="NewName"]').value = 'HALF';
      form.querySelector('[name="NewHost"]').value = '127.0.0.8';
    });
    assert.equal(partial.status, 200);
    assert.deepEqual(readConfig(spx).casparcg.servers.map((s) => s.name), ['AUTHNEW', 'AUTHTWO']);
  });

  it('answers 400 for a body without general settings, and keeps the config', async () => {
    const before = fs.readFileSync(path.join(spx.dir, 'config.json'), 'utf8');
    for (const body of [{}, { general: 'x' }, { casparcg: { servers: [] } }]) {
      const res = await post(`${spx.baseUrl}/config`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal(fs.readFileSync(path.join(spx.dir, 'config.json'), 'utf8'), before);
  });

  it('answers 500 with the error when the file cannot be written, and keeps the running config', async () => {
    const file = path.join(spx.dir, 'config.json');
    const saved = fs.readFileSync(file);
    fs.rmSync(file);
    fs.mkdirSync(file); // a rename over a folder fails
    try {
      const res = await submitConfigPage(spx, (form) => {
        form.querySelector('[name="general[greeting]"]').value = 'never saved';
      });
      assert.equal(res.status, 500);
      assert.match(await res.text(), /Error saving config/);
      const page = await (await fetch(`${spx.baseUrl}/config`)).text();
      assert.doesNotMatch(page, /never saved/);
    } finally {
      fs.rmSync(file, { recursive: true, force: true });
      fs.writeFileSync(file, saved);
    }
  });
});

describe('Controller config toggles (/gc/saveConfigChanges)', () => {
  let spx;
  before(async () => {
    spx = await startServer({ general: { apikey: 'secret' } });
  });
  after(async () => {
    await spx?.stop();
  });
  const save = (body) => post(`${spx.baseUrl}/gc/saveConfigChanges`, body);

  it('saves the settings the controller page changes', async () => {
    for (const [key, val] of [
      ['autoplayLocalRenderer', false],
      ['disableLocalRenderer', true],
      ['renderer', 'popup'],
    ]) {
      const res = await save({ key, val, prepopulated: 'false' });
      assert.equal(res.status, 200, key);
      assert.deepEqual(readConfig(spx).general[key], val, key);
    }
  });

  it('refuses other keys and bad values with 400, and changes nothing', async () => {
    const before = fs.readFileSync(path.join(spx.dir, 'config.json'), 'utf8');
    for (const body of [
      { key: 'apikey', val: '' },
      { key: 'username', val: 'x' },
      { key: 'password', val: '' },
      { key: 'dataroot', val: '/' },
      { key: '__proto__', val: { polluted: true } },
      { key: 'renderer', val: 'x' },
      { key: 'autoplayLocalRenderer', val: 'true;alert(1)' },
      { key: 'renderer' }, // missing value
      { val: true }, // missing key
    ]) {
      const res = await save(body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal(fs.readFileSync(path.join(spx.dir, 'config.json'), 'utf8'), before);
    assert.equal((await fetch(`${spx.baseUrl}/api/v1/item/play`)).status, 401, 'API key still required');
  });
});

describe('autoplayLocalRenderer in the controller page', () => {
  const autoplayLine = async (value) => {
    const spx = await startServer({ general: { autoplayLocalRenderer: value } });
    try {
      const html = await (await fetch(`${spx.baseUrl}/gc/MyFirstProject/MyFirstRundown`)).text();
      return html.split('\n').find((l) => l.includes('let AutoPlayEnabled')).trim();
    } finally {
      await spx.stop();
    }
  };

  it('is written into the script as true or false only', async () => {
    assert.equal(await autoplayLine(true), 'let AutoPlayEnabled = true;');
    assert.equal(await autoplayLine('true'), 'let AutoPlayEnabled = true;'); // as saved by the config page
    assert.equal(await autoplayLine('false'), 'let AutoPlayEnabled = false;');
    assert.equal(await autoplayLine('false;window.pwned=1//'), 'let AutoPlayEnabled = false;');
  });
});

// The dataroot can be changed on the config page while SPX runs. Every
// route builds project and rundown paths from the current config (the
// extension writes used one read at startup).
describe('A dataroot changed on the config page', () => {
  let spx;
  let oldRoot;
  let newRoot;
  before(async () => {
    spx = await startServer();
    oldRoot = path.join(spx.dir, 'DATAROOT');
    newRoot = path.join(spx.dir, 'DATAROOT2');
    fs.cpSync(oldRoot, newRoot, { recursive: true });
    const res = await submitConfigPage(spx, (form) => {
      form.querySelector('[name="general[dataroot]"]').value = newRoot.replace(/\\/g, '/') + '/';
    });
    assert.equal(res.status, 200);
    assert.equal(path.resolve(readConfig(spx).general.dataroot), newRoot);
  });
  after(async () => {
    await spx?.stop();
  });

  const rundown = (root) => JSON.parse(fs.readFileSync(path.join(root, 'MyFirstProject', 'data', 'MyFirstRundown.json'), 'utf8'));

  it('is where extensions save rundowns, right away', async () => {
    const before = fs.readFileSync(path.join(oldRoot, 'MyFirstProject', 'data', 'MyFirstRundown.json'), 'utf8');
    const data = { ...rundown(newRoot), comment: 'saved by saverundownfile' };
    const res = await post(`${spx.baseUrl}/api/saverundownfile/MyFirstProject/MyFirstRundown`, data);
    assert.equal(res.status, 200);
    assert.equal(rundown(newRoot).comment, 'saved by saverundownfile');
    assert.equal(fs.readFileSync(path.join(oldRoot, 'MyFirstProject', 'data', 'MyFirstRundown.json'), 'utf8'), before, 'old dataroot untouched');

    const res2 = await post(`${spx.baseUrl}/api/savefile/${encodeURIComponent('MyFirstProject/data/MyFirstRundown')}`, { ...data, comment: 'saved by savefile' });
    assert.equal(res2.status, 200);
    assert.equal(rundown(newRoot).comment, 'saved by savefile');
    assert.equal(fs.readFileSync(path.join(oldRoot, 'MyFirstProject', 'data', 'MyFirstRundown.json'), 'utf8'), before, 'old dataroot untouched');
  });

  it('is where the project list comes from', async () => {
    fs.mkdirSync(path.join(newRoot, 'OnlyInNewRoot', 'data'), { recursive: true });
    const html = await (await fetch(`${spx.baseUrl}/shows`)).text();
    assert.match(html, /OnlyInNewRoot/);
  });
});
