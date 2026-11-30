// Creating, deleting, renaming, duplicating and sorting rundowns.
//
// Each change must reach both the rundown file and SPX's in-memory copy
// (the rundown store): a deleted or renamed rundown that stays in memory
// can still be played, and playing it writes the file back.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/spx-server');

const PROJECT = 'MyFirstProject';
const ITEM = '1773083297691'; // the first item of MyFirstRundown

const post = (url, body) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000), // a request that is never answered fails here
  });
// Like the page's form posts: urlencoded, and redirects are not followed.
const postForm = (url, fields) =>
  fetch(url, { method: 'POST', redirect: 'manual', body: new URLSearchParams(fields), signal: AbortSignal.timeout(5000) });

describe('Rundown files', () => {
  let spx;
  let dataDir;
  before(async () => {
    spx = await startServer();
    dataDir = path.join(spx.dir, 'DATAROOT', PROJECT, 'data');
  });
  after(async () => {
    await spx?.stop();
  });

  const fileOf = (name) => path.join(dataDir, name + '.json');
  const read = (name) => JSON.parse(fs.readFileSync(fileOf(name), 'utf8'));
  const ids = (rundown) => rundown.templates.map((t) => t.itemID);
  // A new rundown with the items of MyFirstRundown.
  const copyOfFirst = (name) => fs.copyFileSync(fileOf('MyFirstRundown'), fileOf(name));
  const open = async (name) => {
    const res = await fetch(`${spx.baseUrl}/gc/${PROJECT}/${encodeURIComponent(name)}`);
    assert.equal(res.status, 200);
  };
  const current = async () => (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json();

  // An item of a rundown that is gone must not play (from memory), and the
  // attempt must not write the file back.
  const assertNotPlayable = async (name) => {
    const sent = spx.listener.record('SPXMessage2Client');
    const res = await post(`${spx.baseUrl}/gc/playout`, { datafile: fileOf(name), epoch: ITEM, command: 'play' });
    assert.equal(res.status, 500);
    assert.deepEqual((await sent.after(300)).filter((m) => m.spxcmd === 'playTemplate'), [], 'nothing played');
    assert.equal(fs.existsSync(fileOf(name)), false, 'the file is not written back');
  };

  describe('create', () => {
    it('makes an empty rundown file and opens it', async () => {
      const res = await postForm(`${spx.baseUrl}/show/${PROJECT}`, { filebasename: 'Morning' });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get('location'), `/gc/${PROJECT}/Morning`);
      assert.equal(read('Morning').templates, undefined, 'no items');
      await open('Morning');
    });

    it('does not overwrite an existing rundown', async () => {
      const original = fs.readFileSync(fileOf('MyFirstRundown'), 'utf8');
      const res = await postForm(`${spx.baseUrl}/show/${PROJECT}`, { filebasename: 'MyFirstRundown' });
      assert.equal(res.status, 200);
      assert.match(await res.text(), /File exists/);
      assert.equal(fs.readFileSync(fileOf('MyFirstRundown'), 'utf8'), original);
    });

    it('refuses a rundown without a name', async () => {
      const res = await postForm(`${spx.baseUrl}/show/${PROJECT}`, {});
      assert.equal(res.status, 400);
      assert.equal(fs.existsSync(fileOf('undefined')), false);
    });

    it('reports a rundown that cannot be written instead of hanging', async () => {
      const res = await postForm(`${spx.baseUrl}/show/NoSuchProject`, { filebasename: 'Morning' });
      assert.equal(res.status, 500);
      assert.equal(fs.existsSync(path.join(spx.dir, 'DATAROOT', 'NoSuchProject')), false);
    });
  });

  describe('delete', () => {
    it('removes the file and the in-memory copy', async () => {
      copyOfFirst('ToDelete');
      await open('ToDelete');
      const res = await fetch(`${spx.baseUrl}/show/${PROJECT}/ToDelete`, { method: 'DELETE' });
      assert.equal(res.status, 200);
      assert.equal(fs.existsSync(fileOf('ToDelete')), false, 'deleted before the answer');
      await assertNotPlayable('ToDelete');
      assert.equal((await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).status, 404, 'no longer the open rundown');
    });

    it('answers 404 for a rundown that does not exist', async () => {
      const res = await fetch(`${spx.baseUrl}/show/${PROJECT}/NoSuchRundown`, { method: 'DELETE' });
      assert.equal(res.status, 404);
    });

    // Folder permissions do not stop deletes on Windows, or for root.
    const noPermissions = process.platform === 'win32' || process.getuid?.() === 0;
    it('reports a failed delete with 500', { skip: noPermissions && 'needs POSIX permissions as non-root' }, async () => {
      copyOfFirst('Locked');
      fs.chmodSync(dataDir, 0o555); // its files cannot be deleted
      try {
        const res = await fetch(`${spx.baseUrl}/show/${PROJECT}/Locked`, { method: 'DELETE' });
        assert.equal(res.status, 500);
        assert.ok(fs.existsSync(fileOf('Locked')));
      } finally {
        fs.chmodSync(dataDir, 0o755);
      }
    });
  });

  describe('rename', () => {
    const rename = (orgname, newname) => post(`${spx.baseUrl}/gc/renameRundown`, { foldnam: PROJECT, orgname: orgname + '.json', newname });

    it('moves the file and drops the old name from memory', async () => {
      copyOfFirst('OldName');
      await open('OldName');
      const res = await rename('OldName', 'NewName');
      assert.equal(res.status, 200);
      assert.deepEqual(ids(read('NewName')), ids(read('MyFirstRundown')));
      await assertNotPlayable('OldName');
      await open('NewName');
      assert.equal((await current()).rundown, 'NewName');
    });

    it('adds a number when the new name is in use, and keeps the other rundown', async () => {
      copyOfFirst('Rename1');
      copyOfFirst('Rename2');
      const taken = fs.readFileSync(fileOf('MySecondRundown'), 'utf8');
      assert.equal((await rename('Rename1', 'MySecondRundown')).status, 200);
      assert.equal((await rename('Rename2', 'MySecondRundown')).status, 200);
      assert.equal(fs.readFileSync(fileOf('MySecondRundown'), 'utf8'), taken);
      assert.deepEqual(ids(read('MySecondRundown (1)')), ids(read('MyFirstRundown')));
      assert.deepEqual(ids(read('MySecondRundown (2)')), ids(read('MyFirstRundown')));
      assert.equal(fs.existsSync(fileOf('Rename1')) || fs.existsSync(fileOf('Rename2')), false);
    });

    it('to its own name changes nothing', async () => {
      // The rename prompt starts with the current name.
      copyOfFirst('SameName');
      assert.equal((await rename('SameName', 'SameName')).status, 200);
      assert.ok(fs.existsSync(fileOf('SameName')));
      assert.equal(fs.existsSync(fileOf('SameName (1)')), false);
    });

    it('refuses a missing new name', async () => {
      copyOfFirst('KeepName');
      assert.equal((await rename('KeepName', undefined)).status, 400);
      assert.equal((await rename('KeepName', '')).status, 400);
      assert.ok(fs.existsSync(fileOf('KeepName')));
      assert.deepEqual(fs.readdirSync(dataDir).filter((f) => /^(undefined)?\.json$/.test(f)), []);
    });
  });

  describe('duplicate', () => {
    const duplicate = (name) => post(`${spx.baseUrl}/gc/duplicateRundown`, { foldname: PROJECT, filename: name + '.json' });

    it('copies the rundown next to it', async () => {
      copyOfFirst('Original');
      assert.equal((await duplicate('Original')).status, 200);
      assert.deepEqual(read('Original copy').templates, read('Original').templates);
    });

    it('does not overwrite an earlier copy', async () => {
      copyOfFirst('Twice');
      assert.equal((await duplicate('Twice')).status, 200);
      const edited = read('Twice copy');
      edited.templates.pop();
      fs.writeFileSync(fileOf('Twice copy'), JSON.stringify(edited));
      assert.equal((await duplicate('Twice')).status, 200);
      assert.deepEqual(read('Twice copy'), edited, 'the edited copy is kept');
      assert.deepEqual(read('Twice copy (1)').templates, read('Twice').templates);
    });

    it('answers 500 for a rundown that does not exist', async () => {
      assert.equal((await duplicate('NoSuchRundown')).status, 500);
    });
  });

  describe('sort', () => {
    it('saves the new order to the file and to memory', async () => {
      copyOfFirst('Sorted');
      await open('Sorted');
      // The page sends the IDs in their new order; a deleted row is left out.
      const order = ids(read('Sorted')).reverse().slice(1);
      const res = await post(`${spx.baseUrl}/gc/sortTemplates`, { rundownfile: fileOf('Sorted'), newTemplateOrderArr: order });
      assert.equal(res.status, 200);
      assert.deepEqual(ids(read('Sorted')), order);
      assert.deepEqual(ids(await current()), order);
    });

    it('answers 500 for a rundown that does not exist', async () => {
      const res = await post(`${spx.baseUrl}/gc/sortTemplates`, { rundownfile: fileOf('NoSuchRundown'), newTemplateOrderArr: [ITEM] });
      assert.equal(res.status, 500);
      assert.equal(fs.existsSync(fileOf('NoSuchRundown')), false);
    });
  });
});
