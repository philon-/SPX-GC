// Creating and deleting projects (folders in the dataroot) from the
// Projects page.
//
// The page posts a form (foldername, format) to POST /shows/ and deletes
// with fetch(DELETE /shows/<name>), then reloads the list.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/spx-server');

// Like the page's form post: urlencoded, and redirects are not followed.
const send = (url, fields, method = 'POST') =>
  fetch(url, {
    method,
    redirect: 'manual',
    body: fields ? new URLSearchParams(fields) : undefined,
    signal: AbortSignal.timeout(5000), // a request that is never answered fails here
  });

describe('Projects', () => {
  let spx;
  let dataroot;
  before(async () => {
    spx = await startServer();
    dataroot = path.join(spx.dir, 'DATAROOT');
  });
  after(async () => {
    await spx?.stop();
  });

  const profile = (name) => JSON.parse(fs.readFileSync(path.join(dataroot, name, 'profile.json'), 'utf8'));
  const projects = () => fs.readdirSync(dataroot).sort();

  it('creating a project makes its folder, data folder and profile, and opens its settings', async () => {
    const res = await send(`${spx.baseUrl}/shows/`, { foldername: 'Evening News', format: 'OGRAF' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/show/Evening%20News/config');
    assert.ok(fs.statSync(path.join(dataroot, 'Evening News', 'data')).isDirectory(), 'data folder');
    assert.equal(profile('Evening News').projectFormat, 'OGRAF');
    // The new project is listed and its (empty) rundown list opens.
    assert.match(await (await fetch(`${spx.baseUrl}/shows`)).text(), /Evening News/);
    assert.equal((await fetch(`${spx.baseUrl}/show/${encodeURIComponent('Evening News')}`)).status, 200);
  });

  it('a project without a format is an SPX project', async () => {
    const res = await send(`${spx.baseUrl}/shows/`, { foldername: 'NoFormat' });
    assert.equal(res.status, 302);
    assert.equal(profile('NoFormat').projectFormat, 'SPX');
  });

  it('a missing name or an unknown format is refused, and nothing is created', async () => {
    const before = projects();
    assert.equal((await send(`${spx.baseUrl}/shows/`, { format: 'SPX' })).status, 400);
    assert.equal((await send(`${spx.baseUrl}/shows/`, { foldername: 'BadFormat', format: 'XML' })).status, 400);
    assert.deepEqual(projects(), before);
  });

  it('an existing project is not overwritten', async () => {
    const file = path.join(dataroot, 'MyFirstProject', 'profile.json');
    const original = fs.readFileSync(file, 'utf8');
    const res = await send(`${spx.baseUrl}/shows/`, { foldername: 'MyFirstProject', format: 'OGRAF' });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Folder exists/);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  });

  it('a project folder that cannot be created is reported with 500', async () => {
    // Longer than any file system allows for one name.
    const res = await send(`${spx.baseUrl}/shows/`, { foldername: 'x'.repeat(300), format: 'SPX' });
    assert.equal(res.status, 500);
  });

  it('deleting a project removes its folder with all its rundowns, also from memory', async () => {
    const rundownFile = path.join(dataroot, 'MyFirstProject', 'data', 'MyFirstRundown.json');
    // Open in a controller, so SPX holds it in memory.
    assert.equal((await fetch(`${spx.baseUrl}/gc/MyFirstProject/MyFirstRundown`)).status, 200);

    const res = await send(`${spx.baseUrl}/shows/MyFirstProject`, null, 'DELETE');
    assert.equal(res.status, 200);
    assert.equal(fs.existsSync(path.join(dataroot, 'MyFirstProject')), false);
    assert.doesNotMatch(await res.text(), /MyFirstProject/, 'the returned list no longer has it');

    // An item of the deleted rundown cannot be played from memory.
    const sent = spx.listener.record('SPXMessage2Client');
    const play = await fetch(`${spx.baseUrl}/gc/playout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ datafile: rundownFile, epoch: '1773083297691', command: 'play' }),
    });
    assert.equal(play.status, 500);
    assert.deepEqual((await sent.after(300)).filter((m) => m.spxcmd === 'playTemplate'), []);
    assert.equal(fs.existsSync(path.join(dataroot, 'MyFirstProject')), false);
  });

  // Folder permissions do not stop deletes on Windows, or for root.
  const noPermissions = process.platform === 'win32' || process.getuid?.() === 0;
  it('a failed delete answers once, with 500', { skip: noPermissions && 'needs POSIX permissions as non-root' }, async () => {
    const dataDir = path.join(dataroot, 'Locked', 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'Locked.json'), '{}');
    fs.chmodSync(dataDir, 0o555); // its files cannot be deleted
    try {
      const res = await send(`${spx.baseUrl}/shows/Locked`, null, 'DELETE');
      assert.equal(res.status, 500);
      assert.ok(fs.existsSync(path.join(dataDir, 'Locked.json')));
      await new Promise((r) => setTimeout(r, 200)); // a second answer would be attempted after the first
      assert.doesNotMatch(spx.output(), /Cannot set headers/);
    } finally {
      fs.chmodSync(dataDir, 0o755);
    }
  });
});
