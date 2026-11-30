// /api/saverundownfile and /api/savefile, used by extensions to write
// rundowns and other JSON files. A rundown open in the controller is kept in
// memory (utils/rundown_store.js), and the next play saves that copy: an
// extension's write must replace it, or the play writes the old data back.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, waitFor } = require('./helpers/spx-server');
const { openController } = require('./helpers/controller');

const PROJECT = 'MyFirstProject';
const RUNDOWN = 'MyFirstRundown';
const EDITED = '1773083297693'; // NAME_LEFT, f0 is edited
const PLAYED = '1773083297691'; // INFO_LEFT, played afterwards (saves the rundown)

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const f0 = (rundown, itemID) => rundown.templates.find((t) => t.itemID === itemID).DataFields.find((f) => f.field === 'f0').value;

describe('Extension file writes with the rundown open', () => {
  let spx;
  let gc;
  let datafile;
  before(async () => {
    spx = await startServer();
    datafile = path.join(spx.dir, 'DATAROOT', PROJECT, 'data', RUNDOWN + '.json');
    gc = await openController(spx.baseUrl, PROJECT, RUNDOWN);
  });
  after(async () => {
    try {
      await gc?.close();
    } finally {
      await spx?.stop();
    }
  });

  const playout = (body) => post(`${spx.baseUrl}/gc/playout`, { datafile, ...body });
  const memory = async () => (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json();

  // Plays and stops PLAYED, which saves the in-memory rundown to the file.
  const playAndStop = async () => {
    assert.equal((await playout({ epoch: PLAYED, command: 'play' })).status, 200);
    assert.equal((await playout({ epoch: PLAYED, command: 'stop' })).status, 200);
  };

  it('saverundownfile saves the rundown, and a later play keeps the change', async () => {
    const data = spx.readRundown(PROJECT, RUNDOWN);
    data.templates.find((t) => t.itemID === EDITED).DataFields.find((f) => f.field === 'f0').value = 'Saved by an extension';
    const res = await post(`${spx.baseUrl}/api/saverundownfile/${PROJECT}/${RUNDOWN}`, data);
    assert.equal(res.status, 200);
    assert.equal(f0(spx.readRundown(PROJECT, RUNDOWN), EDITED), 'Saved by an extension');
    assert.equal(f0(await memory(), EDITED), 'Saved by an extension', 'the open rundown in memory');

    await playAndStop();
    const saved = spx.readRundown(PROJECT, RUNDOWN);
    assert.equal(f0(saved, EDITED), 'Saved by an extension');
    assert.equal(saved.templates.find((t) => t.itemID === PLAYED).onair, 'false');
  });

  it('saverundownfile tells the controller to reload', async () => {
    const slider = () => gc.window.document.getElementById('messageSlider');
    // Clear the message of the previous test.
    slider().innerHTML = '';
    const msg = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'showMessageSlider');
    const res = await post(`${spx.baseUrl}/api/saverundownfile/${PROJECT}/${RUNDOWN}`, spx.readRundown(PROJECT, RUNDOWN));
    assert.equal(res.status, 200);
    assert.equal((await msg).persist, true);
    await gc.waitFor(() => /modified by API/.test(slider().innerHTML));
    assert.equal(slider().className, 'warnMsg');
  });

  it('savefile writes the JSON body to a file in the dataroot', async () => {
    const body = { hello: 'world', list: [1, 2, 3] };
    const res = await post(`${spx.baseUrl}/api/savefile/${PROJECT}%2Fextension-data`, body);
    assert.equal(res.status, 200);
    const file = path.join(spx.dir, 'DATAROOT', PROJECT, 'extension-data.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.hello, 'world');
    assert.deepEqual(saved.list, [1, 2, 3]);
  });

  it('savefile on the open rundown: a later play keeps the change', async () => {
    const data = spx.readRundown(PROJECT, RUNDOWN);
    data.templates.find((t) => t.itemID === EDITED).DataFields.find((f) => f.field === 'f0').value = 'Saved with savefile';
    const res = await post(`${spx.baseUrl}/api/savefile/${PROJECT}%2Fdata%2F${RUNDOWN}`, data);
    assert.equal(res.status, 200);
    assert.equal(f0(spx.readRundown(PROJECT, RUNDOWN), EDITED), 'Saved with savefile');

    await playAndStop();
    await waitFor(() => spx.readRundown(PROJECT, RUNDOWN).templates.find((t) => t.itemID === PLAYED).onair === 'false', 'the play saved');
    assert.equal(f0(spx.readRundown(PROJECT, RUNDOWN), EDITED), 'Saved with savefile');
    assert.equal(f0(await memory(), EDITED), 'Saved with savefile');
  });
});
