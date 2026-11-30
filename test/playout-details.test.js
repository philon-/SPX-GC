// Playout details (utils/playout_service.js and the API routes using it):
// stop after the template was removed, preview and autoPlayLocal stay off
// CasparCG and off air, a missing rundown file, XML data for CasparCG,
// out "none", and directplayout UI updates for a rundown that is not loaded.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, waitFor } = require('./helpers/spx-server');
const { openController } = require('./helpers/controller');
const { companionAction } = require('./helpers/companion');

const PROJECT = 'MyFirstProject';
const RUNDOWN = 'MyFirstRundown';
const INFO_LEFT = '1773083297691'; // OVERLAY 1-4, webplayout 4
const NAME_LEFT = '1773083297693'; // OVERLAY 1-3, webplayout 3
const NAME_RIGHT = '1773083297694'; // OVERLAY 1-2, webplayout 2
const BUMPER = '1773083297690'; // OVERLAY 1-5, webplayout 5, out none
const TEMPLATE = '/softpix/html/Template_Pack_1.4.0/INFO_LEFT.html';

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('Playout details with CasparCG', () => {
  let spx;
  let datafile;
  before(async () => {
    spx = await startServer({ casparcg: true });
    datafile = path.join(spx.dir, 'DATAROOT', PROJECT, 'data', RUNDOWN + '.json');
    assert.equal((await fetch(`${spx.baseUrl}/gc/${PROJECT}/${RUNDOWN}`)).status, 200);
  });
  after(async () => {
    await spx?.stop();
  });

  const playout = (body) => post(`${spx.baseUrl}/gc/playout`, { datafile, ...body });
  const fileItem = (itemID) => spx.readRundown(PROJECT, RUNDOWN).templates.find((t) => t.itemID === itemID);
  const memoryItem = async (itemID) =>
    (await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json()).templates.find((t) => t.itemID === itemID);
  // CasparCG commands received from now on.
  const recordCasparCG = () => {
    const start = spx.casparcg.commands.length;
    return () => spx.casparcg.commands.slice(start);
  };

  it('stops an item whose template was removed while it was on air', async () => {
    assert.equal((await playout({ epoch: NAME_LEFT, command: 'play' })).status, 200);
    assert.equal(fileItem(NAME_LEFT).onair, 'true');
    const changed = await fetch(
      `${spx.baseUrl}/api/v1/changeItemData?` +
        new URLSearchParams({ rundownfile: datafile, ID: NAME_LEFT, key: 'relpath', newValue: '/removed/NAME_LEFT.html' })
    );
    assert.equal(changed.status, 200);

    const web = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'stopTemplate');
    const ccg = spx.casparcg.next((l) => / STOP /.test(l));
    const res = await playout({ epoch: NAME_LEFT, command: 'stop' });
    assert.equal(res.status, 200, await res.text());
    assert.equal((await web).webplayout, '3');
    assert.equal(await ccg, 'CG 1-3 STOP 1');
    assert.equal(fileItem(NAME_LEFT).onair, 'false');
  });

  it('preview plays on the web renderer only, never on CasparCG', async () => {
    const ccg = recordCasparCG();
    const web = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'playTemplate' && d.playmode === 'preview');
    assert.equal((await playout({ epoch: INFO_LEFT, command: 'preview' })).status, 200);
    assert.equal((await web).relpath, TEMPLATE);
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(ccg().filter((l) => l.startsWith('CG ')), []);
    assert.equal(fileItem(INFO_LEFT).onair, 'false');
    assert.equal((await memoryItem(INFO_LEFT)).onair, 'false');
  });

  it('autoPlayLocal plays on the local renderer only and does not put the item on air', async () => {
    const ccg = recordCasparCG();
    const fileBefore = fs.readFileSync(datafile, 'utf8');
    const web = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'playTemplate');
    assert.equal((await playout({ epoch: INFO_LEFT, command: 'autoPlayLocal' })).status, 200);
    const msg = await web;
    // Renderers other than the controller's own preview skip this.
    assert.equal(msg.modify, 'autoPlayLocal');
    assert.equal(msg.relpath, TEMPLATE);
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(ccg().filter((l) => l.startsWith('CG ')), []);
    assert.equal(fs.readFileSync(datafile, 'utf8'), fileBefore);
    assert.equal((await memoryItem(INFO_LEFT)).onair, 'false');
  });

  it('answers 500 with a clear message for a rundown file that does not exist', async () => {
    const missing = path.join(spx.dir, 'DATAROOT', PROJECT, 'data', 'NoSuchRundown.json');
    const rec = spx.listener.record('SPXMessage2Client');
    const ccg = recordCasparCG();
    const res = await post(`${spx.baseUrl}/gc/playout`, { datafile: missing, epoch: INFO_LEFT, command: 'play' });
    assert.equal(res.status, 500);
    assert.match(await res.text(), /Rundown \[.*NoSuchRundown\.json\] not found/);
    assert.deepEqual((await rec.after(300)).filter((d) => d.spxcmd === 'playTemplate'), []);
    assert.deepEqual(ccg(), []);
    assert.equal(fs.existsSync(missing), false, 'no file is created');
  });

  it('directplayout sends XML data to CasparCG when asked', async () => {
    const ccg = spx.casparcg.next((l) => l.startsWith('CG 1-20 ADD'));
    const res = await companionAction(spx.port, 'directplayout', {
      body: JSON.stringify({
        casparServer: 'OVERLAY',
        casparChannel: '1',
        casparLayer: '20',
        webplayoutLayer: '-',
        relativeTemplatePath: TEMPLATE,
        dataformat: 'xml',
        DataFields: [{ field: 'f0', value: 'Breaking' }],
        command: 'play',
      }),
    });
    assert.equal(res.status, 200);
    assert.match(
      await ccg,
      /^CG 1-20 ADD 1 "[^"]*INFO_LEFT\.html" 1 "<templateData><componentData id=\\"f0\\"><data id=\\"text\\" value=\\"Breaking\\"\/><\/componentData><\/templateData>"$/
    );
  });

  it('controlRundownItemByID does not stop an item with out "none"', async () => {
    const played = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'playTemplate' && d.webplayout === '5');
    const rec = spx.listener.record('SPXMessage2Client');
    const res = await companionAction(spx.port, 'controlRundownItem', { file: `${PROJECT}/${RUNDOWN}`, id: BUMPER, command: 'play' });
    assert.equal(res.status, 200);
    await played;
    assert.deepEqual((await rec.after(1000)).filter((d) => d.spxcmd === 'stopTemplate'), []);
  });
});

describe('directplayout updateUI for a rundown that is not loaded', () => {
  let spx;
  let gc;
  before(async () => {
    spx = await startServer();
    gc = await openController(spx.baseUrl, PROJECT, RUNDOWN);
  });
  after(async () => {
    try {
      await gc?.close();
    } finally {
      await spx?.stop();
    }
  });

  it('leaves the indicator of the same item ID in the open rundown alone', async () => {
    // A duplicated rundown shares item IDs with the open one.
    const dataDir = path.join(spx.dir, 'DATAROOT', PROJECT, 'data');
    fs.copyFileSync(path.join(dataDir, RUNDOWN + '.json'), path.join(dataDir, 'OtherRundown.json'));
    const rec = spx.listener.record('SPXMessage2Client');
    const played = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'playTemplate' && d.webplayout === '2');
    const res = await companionAction(spx.port, 'directplayout', {
      body: JSON.stringify({
        webplayoutLayer: '2',
        relativeTemplatePath: '/softpix/html/Template_Pack_1.4.0/NAME_RIGHT.html',
        command: 'play',
        updateRundownItem: { itemID: NAME_RIGHT, project: PROJECT, rundown: 'OtherRundown', updateUI: true },
      }),
    });
    assert.equal(res.status, 200);
    await played;
    assert.deepEqual((await rec.after(500)).filter((d) => d.spxcmd === 'updateRundownItem'), []);
    assert.equal(gc.onair(NAME_RIGHT), 'false');
  });
});
