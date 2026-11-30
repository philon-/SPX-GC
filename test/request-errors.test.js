// Requests with missing or unknown data get an error answer instead of
// hanging (these handlers used to throw before answering, or answer
// nothing), and change nothing. Also the settings page's template form.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/spx-server');

describe('Requests with missing or unknown data', () => {
  let spx;
  let profileFile;
  let dataDir;
  before(async () => {
    spx = await startServer();
    profileFile = path.join(spx.dir, 'DATAROOT', 'MyFirstProject', 'profile.json');
    dataDir = path.join(spx.dir, 'DATAROOT', 'MyFirstProject', 'data');
  });
  after(async () => {
    await spx?.stop();
  });

  const send = (urlPath, body, type = 'json') =>
    fetch(spx.baseUrl + urlPath, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': type === 'json' ? 'application/json' : 'application/x-www-form-urlencoded' },
      body: type === 'json' ? JSON.stringify(body) : new URLSearchParams(body),
      signal: AbortSignal.timeout(4000), // a hang fails the test
    });

  // What the settings page posts for template `index` (view-showconfig).
  const templateForm = (index, template, changes = {}) => ({
    showFolder: 'MyFirstProject',
    TemplIndex: String(index),
    'templateData[DataFields]': encodeURI(JSON.stringify(template.DataFields)),
    'templateData[relpath]': template.relpath,
    'templateData[description]': template.description,
    ...changes,
  });

  it('the template form saves the changes and keeps steps and fields', async () => {
    const profile = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
    const index = profile.templates.findIndex((t) => t.steps);
    assert.ok(index > 0, 'fixture has a template with steps (not the first)');
    const template = profile.templates[index];

    const res = await send('/show/MyFirstProject/config/saveTemplate', templateForm(index, template, { 'templateData[description]': 'Changed' }), 'form');
    assert.equal(res.status, 302);
    const saved = JSON.parse(fs.readFileSync(profileFile, 'utf8')).templates[index];
    assert.equal(saved.description, 'Changed');
    assert.equal(saved.steps, template.steps);
    assert.deepEqual(saved.DataFields, template.DataFields);
    assert.deepEqual(JSON.parse(fs.readFileSync(profileFile, 'utf8')).templates[0], profile.templates[0], 'other templates untouched');
  });

  it('the template form answers 4xx for a missing project, index or data, and saves nothing', async () => {
    const before = fs.readFileSync(profileFile, 'utf8');
    const template = JSON.parse(before).templates[0];
    assert.equal((await send('/show/MyFirstProject/config/saveTemplate', {})).status, 404);
    assert.equal((await send('/show/MyFirstProject/config/saveTemplate', templateForm(99, template), 'form')).status, 400);
    const noFields = templateForm(0, template);
    delete noFields['templateData[DataFields]'];
    assert.equal((await send('/show/MyFirstProject/config/saveTemplate', noFields, 'form')).status, 400);
    assert.equal(fs.readFileSync(profileFile, 'utf8'), before);
  });

  it('an unknown or missing rundown command answers 400 and changes nothing', async () => {
    const before = fs.readFileSync(path.join(dataDir, 'MyFirstRundown.json'), 'utf8');
    for (const body of [{ command: 'noSuchCommand' }, {}]) {
      const res = await send('/gc/MyFirstProject/MyFirstRundown/', body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal(fs.readFileSync(path.join(dataDir, 'MyFirstRundown.json'), 'utf8'), before);
  });

  it('duplicating a rundown without its names answers 400 and creates nothing', async () => {
    const files = fs.readdirSync(dataDir).sort();
    for (const body of [{}, { foldname: 'MyFirstProject' }, { filename: 'MyFirstRundown.json' }]) {
      const res = await send('/gc/duplicateRundown', body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.deepEqual(fs.readdirSync(dataDir).sort(), files);
  });
});
