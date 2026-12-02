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
const { request, post } = require('./helpers/http');
const { itemById, fieldValue } = require('./helpers/rundown');

const PROJECT = 'MyFirstProject';
const RUNDOWN = 'MyFirstRundown';
const EDITED = '1773083297693'; // NAME_LEFT, f0 is edited
const PLAYED = '1773083297691'; // INFO_LEFT, played afterwards (saves the rundown)

describe('Extension file writes with the rundown open', () => {
  let spx;
  let gc;
  let datafile;
  before(async () => {
    spx = await startServer();
    datafile = spx.rundownFile(PROJECT, RUNDOWN);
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
  const memory = () => spx.openRundown();

  // Plays and stops PLAYED, which saves the in-memory rundown to the file.
  const playAndStop = async () => {
    assert.equal((await playout({ epoch: PLAYED, command: 'play' })).status, 200);
    assert.equal((await playout({ epoch: PLAYED, command: 'stop' })).status, 200);
  };

  it('saverundownfile saves the rundown, and a later play keeps the change', async () => {
    const data = spx.readRundown(PROJECT, RUNDOWN);
    itemById(data, EDITED).DataFields.find((f) => f.field === 'f0').value = 'Saved by an extension';
    const res = await post(`${spx.baseUrl}/api/saverundownfile/${PROJECT}/${RUNDOWN}`, data);
    assert.equal(res.status, 200);
    assert.equal(fieldValue(itemById(spx.readRundown(PROJECT, RUNDOWN), EDITED)), 'Saved by an extension');
    assert.equal(fieldValue(itemById(await memory(), EDITED)), 'Saved by an extension', 'the open rundown in memory');

    await playAndStop();
    const saved = spx.readRundown(PROJECT, RUNDOWN);
    assert.equal(fieldValue(itemById(saved, EDITED)), 'Saved by an extension');
    assert.equal(itemById(saved, PLAYED).onair, 'false');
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

  it('files lists the .json files of the dataroot', async () => {
    const dataroot = path.join(spx.dir, 'DATAROOT');
    fs.writeFileSync(path.join(dataroot, 'listed.json'), '{}');
    fs.writeFileSync(path.join(dataroot, 'UPPER.JSON'), '{}');
    fs.writeFileSync(path.join(dataroot, 'notes.txt'), 'not listed');
    const res = await request(`${spx.baseUrl}/api/files`);
    assert.equal(res.status, 200);
    const list = await res.json();
    assert.equal(path.resolve(list.folder), path.resolve(dataroot));
    assert.deepEqual(list.files.map((f) => f.name).sort(), ['UPPER.JSON', 'listed.json']);
    assert.deepEqual(list.files.map((f) => f.id).sort(), [0, 1]);
    for (const f of list.files) assert.ok(!Number.isNaN(Date.parse(f.date)), f.date);
  });

  it('savefile on the open rundown: a later play keeps the change', async () => {
    const data = spx.readRundown(PROJECT, RUNDOWN);
    itemById(data, EDITED).DataFields.find((f) => f.field === 'f0').value = 'Saved with savefile';
    const res = await post(`${spx.baseUrl}/api/savefile/${PROJECT}%2Fdata%2F${RUNDOWN}`, data);
    assert.equal(res.status, 200);
    assert.equal(fieldValue(itemById(spx.readRundown(PROJECT, RUNDOWN), EDITED)), 'Saved with savefile');

    await playAndStop();
    await waitFor(() => itemById(spx.readRundown(PROJECT, RUNDOWN), PLAYED).onair === 'false', 'the play saved');
    assert.equal(fieldValue(itemById(spx.readRundown(PROJECT, RUNDOWN), EDITED)), 'Saved with savefile');
    assert.equal(fieldValue(itemById(await memory(), EDITED)), 'Saved with savefile');
  });
});
