// Paths built from request data: /api/v1/rundown/load and the CSV export
// file name.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/spx-server');

describe('/api/v1/rundown/load', () => {
  let spx;
  before(async () => {
    spx = await startServer();
  });
  after(async () => {
    await spx?.stop();
  });
  const load = (file) => fetch(`${spx.baseUrl}/api/v1/rundown/load?file=${encodeURIComponent(file)}`);

  it('answers 400 for anything but Project/Rundown, also when the file exists', async () => {
    // dataroot/../data/auth-outside.json is what "../auth-outside" used to check.
    fs.mkdirSync(path.join(spx.dir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(spx.dir, 'data', 'auth-outside.json'), '{"templates":[]}');
    const rec = spx.listener.record('SPXMessage2Controller');
    for (const file of ['../auth-outside', '..\\auth-outside', 'MyFirstProject', 'MyFirstProject/MyFirstRundown/x', '/MyFirstRundown', '']) {
      const res = await load(file);
      assert.equal(res.status, 400, JSON.stringify(file));
    }
    assert.deepEqual(await rec.after(300), [], 'nothing sent to the controller');
  });

  it('still loads an existing rundown and answers 404 for a missing one', async () => {
    const loaded = spx.listener.next('SPXMessage2Controller', (d) => d.APIcmd === 'RundownLoad');
    assert.equal((await load('MyFirstProject/MyFirstRundown')).status, 200);
    assert.equal((await loaded).file, 'MyFirstProject/MyFirstRundown');
    assert.equal((await load('MyFirstProject/NoSuchRundown')).status, 404);
  });
});

describe('CSV export file name', () => {
  let spx;
  before(async () => {
    spx = await startServer();
  });
  after(async () => {
    await spx?.stop();
  });

  // Rundowns saved on Windows can have backslashes in relpath; the export
  // names the file after the template, in ASSETS/csv.
  for (const relpath of ['auth\\sub\\INFO_LEFT.html', 'auth/sub\\deeper\\INFO_LEFT.html', 'auth/sub/INFO_LEFT.html']) {
    it(`is named after the template for relpath ${relpath}`, async () => {
      const rundown = spx.readRundown('MyFirstProject', 'MyFirstRundown');
      const item = { ...rundown.templates[0], relpath, itemID: '1' };
      const name = 'AuthCsv' + Date.now();
      fs.writeFileSync(path.join(spx.dir, 'DATAROOT', 'MyFirstProject', 'data', name + '.json'), JSON.stringify({ templates: [item] }));
      const res = await fetch(`${spx.baseUrl}/api/exportCSVfile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ foldername: 'MyFirstProject', datafile: name, itemID: '1' }),
      });
      assert.equal(res.status, 200);
      const file = (await res.text()).replace('Generated file ', '');
      // Real paths: on macOS the server reports /private/var for /var.
      assert.equal(fs.realpathSync(path.dirname(file)), fs.realpathSync(path.join(spx.dir, 'ASSETS', 'csv')));
      assert.match(path.basename(file), /^INFO_LEFT_[\d-]+\.csv$/);
      assert.ok(fs.existsSync(file));
    });
  }
});
