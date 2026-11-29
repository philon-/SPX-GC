// /api/v1/controlRundownItemByID?file=Project/Rundown&item=ID&command=play|continue|stop
// Used by the Companion action "controlRundownItem". Runs the item on the
// server, so it works without the rundown being open in a controller.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, waitFor } = require('./helpers/spx-server');
const { companionAction } = require('./helpers/companion');

const FILE = 'MyFirstProject/MyFirstRundown';
const MANUAL_ITEM = '1773083297691'; // INFO_LEFT, out: manual, webplayout 4
const AUTO_OUT_ITEM = '1773083297692'; // INFO_RIGHT, out: 3000 ms, webplayout 5
const STEPS_ITEM = '1773083297697'; // TITLE_2_STEPS, webplayout 2

const control = (spx, command, id = MANUAL_ITEM, file = FILE) =>
  companionAction(spx.port, 'controlRundownItem', { file, id, command });

const rundownFile = (spx, rundown) => path.join(spx.dir, 'DATAROOT', 'MyFirstProject', 'data', `${rundown}.json`);

const onair = (spx, itemID, rundown = 'MyFirstRundown') =>
  spx.readRundown('MyFirstProject', rundown).templates.find((t) => t.itemID === itemID).onair;

const byID = (templates, itemID) => templates.find((t) => t.itemID === itemID);
const f0 = (item) => item.DataFields.find((f) => f.field === 'f0').value;
const setF0 = (item, value) => (item.DataFields.find((f) => f.field === 'f0').value = value);

// Changes the rundown file on disk only, behind the server's back, so that
// it differs from the copy the server holds in memory.
const editFile = (spx, change, rundown = 'MyFirstRundown') => {
  const data = spx.readRundown('MyFirstProject', rundown);
  change(data.templates);
  fs.writeFileSync(rundownFile(spx, rundown), JSON.stringify(data, null, 2));
};

const memoryItem = async (spx, itemID) => {
  const rundown = await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json();
  return byID(rundown.templates, itemID);
};

// Previews (sent by a controller page on focus) are not plays.
const isPlay = (d) => d.spxcmd === 'playTemplate' && d.playmode !== 'preview';
const uiUpdates = (messages) => messages.filter((d) => d.spxcmd === 'updateRundownItem');

describe('controlRundownItemByID without an open controller', () => {
  let spx;
  before(async () => {
    spx = await startServer();
  });
  after(async () => {
    await spx?.stop();
  });

  it('play sends the item to the renderer and saves it as on-air', async () => {
    const render = spx.listener.next('SPXMessage2Client', isPlay);
    const res = await control(spx, 'play');

    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { status: 200, message: 'OK', file: FILE, item: MANUAL_ITEM, command: 'play' });
    const out = await render;
    assert.equal(out.relpath, '/softpix/html/Template_Pack_1.4.0/INFO_LEFT.html');
    assert.equal(out.webplayout, '4');
    assert.deepEqual(out.fields.find((f) => 'f0' in f), { f0: 'Headquarters' });
    assert.equal(onair(spx, MANUAL_ITEM), 'true');
  });

  it('sends no controller UI update when the rundown is not open', async () => {
    // Recorded from before the request: an update would be sent before the
    // response.
    const rec = spx.listener.record('SPXMessage2Client');
    const render = spx.listener.next('SPXMessage2Client', (d) => isPlay(d) && d.webplayout === '3');
    const res = await control(spx, 'play', '1773083297693');
    assert.equal(res.status, 200);
    await render;
    assert.deepEqual(uiUpdates(await rec.after(300)), []);
  });

  it('does not make the rundown the open rundown of rundown/get', async () => {
    const res = await fetch(`${spx.baseUrl}/api/v1/rundown/get`);
    assert.equal(res.status, 404);
  });

  it('continue sends nextTemplate and no UI toggle', async () => {
    const rec = spx.listener.record('SPXMessage2Client');
    const render = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'nextTemplate');
    const res = await control(spx, 'continue', STEPS_ITEM);
    assert.equal(res.status, 200);
    assert.equal((await render).webplayout, '2');
    assert.deepEqual(uiUpdates(await rec.after(300)), []);
  });

  it('stop stops the item on the renderer and saves it as off-air', async () => {
    const render = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'stopTemplate');
    const res = await control(spx, 'stop');
    assert.equal(res.status, 200);
    assert.equal((await render).webplayout, '4');
    assert.equal(onair(spx, MANUAL_ITEM), 'false');
  });

  it('stops items with a numeric out time automatically', async () => {
    const stopped = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'stopTemplate', 6000);
    const res = await control(spx, 'play', AUTO_OUT_ITEM);
    assert.equal(res.status, 200);
    const started = Date.now();
    assert.equal((await stopped).webplayout, '5');
    assert.ok(Date.now() - started >= 2500, 'stopped before the 3000 ms out time');
  });

  const errors = [
    ['unknown rundown', { file: 'MyFirstProject/NoSuchRundown' }, 404, /not found/],
    ['unknown item', { id: 'no-such-item' }, 404, /not found/],
    ['missing item', { id: '' }, 400, /item/],
    ['unknown command', { command: 'explode' }, 400, /play, continue or stop/],
    ['file without rundown', { file: 'MyFirstProject' }, 400, /Project\/Rundown/],
    ['path traversal', { file: '../MyFirstProject' }, 400, /outside the dataroot/],
    ['nested path', { file: 'MyFirstProject/../../x' }, 400, /Project\/Rundown/],
    ['project name starting with dots', { file: '..x/MyFirstRundown' }, 404, /not found/],
  ];
  for (const [name, opts, status, message] of errors) {
    it(`answers ${status} for ${name}`, async () => {
      const res = await companionAction(spx.port, 'controlRundownItem', {
        file: FILE,
        id: MANUAL_ITEM,
        command: 'play',
        ...opts,
      });
      assert.equal(res.status, status);
      assert.equal(res.json.status, status);
      assert.match(res.json.message, message);
    });
  }

  // Regression: repeated parameters arrive as arrays, which made the
  // handler throw, so the request never got a response. (No test for a
  // repeated file: spx.strip turns a non-string into '', so it is refused
  // as an empty file whether or not the handler copes with arrays.)
  for (const [name, query, status, message] of [
    ['item', `file=${FILE}&item=${MANUAL_ITEM}&item=${MANUAL_ITEM}&command=play`, 404, /not found/],
    ['command', `file=${FILE}&item=${MANUAL_ITEM}&command=play&command=play`, 400, /play, continue or stop/],
  ]) {
    it(`answers ${status} for a repeated ${name} parameter`, async () => {
      const res = await fetch(`${spx.baseUrl}/api/v1/controlRundownItemByID?${query}`, { signal: AbortSignal.timeout(5000) });
      assert.equal(res.status, status);
      assert.match((await res.json()).message, message);
    });
  }
});

describe('controlRundownItemByID with the rundown open in a controller', () => {
  let spx;
  before(async () => {
    spx = await startServer();
    await spx.listener.identify('SPX_CONTROLLER');
    assert.equal((await fetch(`${spx.baseUrl}/gc/MyFirstProject/MyFirstRundown`)).status, 200);
  });
  after(async () => {
    await spx?.stop();
  });

  it('plays from the controller state and keeps memory and file in sync', async () => {
    // The open controller's in-memory copy is the current state, not the
    // file: a value changed only in the file must not play.
    editFile(spx, (t) => setF0(byID(t, MANUAL_ITEM), 'Edited in the file'));

    const render = spx.listener.next('SPXMessage2Client', isPlay);
    const ui = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'updateRundownItem');
    const res = await control(spx, 'play');
    assert.equal(res.status, 200);
    assert.deepEqual((await render).fields.find((f) => 'f0' in f), { f0: 'Headquarters' });
    assert.deepEqual(await ui, {
      spxcmd: 'updateRundownItem',
      itemID: MANUAL_ITEM,
      relpath: '/softpix/html/Template_Pack_1.4.0/INFO_LEFT.html',
      command: 'play',
    });
    assert.equal((await memoryItem(spx, MANUAL_ITEM)).onair, 'true');
    // The play saved the in-memory state to the file.
    assert.equal(onair(spx, MANUAL_ITEM), 'true');
    assert.equal(f0(byID(spx.readRundown('MyFirstProject', 'MyFirstRundown').templates, MANUAL_ITEM)), 'Headquarters');
    assert.equal(f0(await memoryItem(spx, MANUAL_ITEM)), 'Headquarters');

    // A later play from the controller (which uses memory) must not
    // overwrite the API's on-air state in the file.
    await fetch(`${spx.baseUrl}/gc/playout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ datafile: rundownFile(spx, 'MyFirstRundown'), epoch: '1773083297693', command: 'play' }),
    });
    assert.equal(onair(spx, MANUAL_ITEM), 'true');
  });

  it('continue sends nextTemplate and no UI toggle, also for the loaded rundown', async () => {
    // The controller treats an item update as a play/stop toggle.
    const rec = spx.listener.record('SPXMessage2Client');
    const render = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'nextTemplate');
    const res = await control(spx, 'continue', STEPS_ITEM);
    assert.equal(res.status, 200);
    assert.equal((await render).webplayout, '2');
    assert.deepEqual(uiUpdates(await rec.after(300)), []);
  });

  it('stops auto-out items itself too, in case the controller does not', async () => {
    // The controller runs the same timer, and whichever stops the item first
    // cancels the other. This stand-in controller never stops anything, like
    // a controller tab that was closed after the play.
    const uiPlay = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'updateRundownItem' && d.command === 'play');
    const stopped = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'stopTemplate', 6000);
    const uiStop = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'updateRundownItem' && d.command === 'stop', 6000);
    const res = await control(spx, 'play', AUTO_OUT_ITEM);
    assert.equal(res.status, 200);
    await uiPlay;
    // Whether the item is still on air when the time is up is read from
    // memory (the controller's state), so a file saying otherwise is ignored.
    editFile(spx, (t) => (byID(t, AUTO_OUT_ITEM).onair = 'false'));
    assert.equal((await stopped).webplayout, '5');
    assert.equal((await uiStop).itemID, AUTO_OUT_ITEM);
    assert.equal((await memoryItem(spx, AUTO_OUT_ITEM)).onair, 'false');
    // The stop is sent to renderers before it is saved to the file.
    await waitFor(() => onair(spx, AUTO_OUT_ITEM) === 'false', 'the auto-out saved to the file');
  });

  it('plays another rundown from its file without touching the open one', async () => {
    // A second rundown with the same items, not open anywhere.
    fs.copyFileSync(rundownFile(spx, 'MyFirstRundown'), rundownFile(spx, 'OtherRundown'));
    const rec = spx.listener.record('SPXMessage2Client');
    const res = await control(spx, 'play', '1773083297694', 'MyFirstProject/OtherRundown');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    // The open controller shows MyFirstRundown, which has an item with the
    // same ID: it must not be told to update it.
    assert.deepEqual(uiUpdates(await rec.after(300)), []);
    assert.equal(onair(spx, '1773083297694', 'OtherRundown'), 'true');
    assert.notEqual((await memoryItem(spx, '1773083297694')).onair, 'true');

    const open = await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json();
    assert.equal(open.rundown, 'MyFirstRundown');
  });
});

describe('controlRundownItemByID when the controller tab was closed', () => {
  it('falls back to the file and server-side auto-out', async () => {
    const spx = await startServer();
    try {
      // Opened once (memory now holds it), but no controller is connected,
      // so the file is the current state. Change it behind the server's back.
      assert.equal((await fetch(`${spx.baseUrl}/gc/MyFirstProject/MyFirstRundown`)).status, 200);
      editFile(spx, (t) => {
        setF0(byID(t, MANUAL_ITEM), 'Edited in the file');
        byID(t, AUTO_OUT_ITEM).out = '1000'; // memory: 3000
      });

      // Plays the file's value; memory now holds the file's state.
      const render = spx.listener.next('SPXMessage2Client', isPlay);
      assert.equal((await control(spx, 'play')).status, 200);
      assert.deepEqual((await render).fields.find((f) => 'f0' in f), { f0: 'Edited in the file' });
      assert.equal(f0(await memoryItem(spx, MANUAL_ITEM)), 'Edited in the file');

      // The server-side auto-out uses the file's out time.
      const stopped = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'stopTemplate' && d.webplayout === '5', 6000);
      const sent = Date.now();
      assert.equal((await control(spx, 'play', AUTO_OUT_ITEM)).status, 200);
      await stopped;
      const took = Date.now() - sent;
      assert.ok(took >= 950 && took < 2800, `stopped after ${took} ms, the file says 1000 ms`);
      await waitFor(() => onair(spx, AUTO_OUT_ITEM) === 'false', 'the auto-out saved to the file');

      // When the time is up, whether the item is still on air is read from
      // the file too: stopped there, there is nothing left to stop.
      assert.equal((await control(spx, 'play', AUTO_OUT_ITEM)).status, 200);
      editFile(spx, (t) => (byID(t, AUTO_OUT_ITEM).onair = 'false'));
      const rec = spx.listener.record('SPXMessage2Client');
      const stops = (await rec.after(2000)).filter((d) => d.spxcmd === 'stopTemplate');
      assert.deepEqual(stops, [], 'stopped an item that the file says is off air');
    } finally {
      await spx.stop();
    }
  });
});

describe('controlRundownItemByID with a CasparCG server', () => {
  let spx;
  before(async () => {
    spx = await startServer({ casparcg: true });
  });
  after(async () => {
    await spx?.stop();
  });

  it('play adds the template with its data on the CasparCG layer', async () => {
    const cmd = spx.casparcg.next((l) => l.startsWith('CG 1-4 ADD'));
    const res = await control(spx, 'play');
    assert.equal(res.status, 200);
    const line = await cmd;
    assert.match(line, /^CG 1-4 ADD 1 "[^"]*\/softpix\/html\/Template_Pack_1\.4\.0\/INFO_LEFT\.html" 1 "/);
    assert.match(line, /\\"f0\\":\\"Headquarters\\"/);
  });

  it('continue and stop send NEXT and STOP', async () => {
    const next = spx.casparcg.next((l) => l.startsWith('CG 1-2 NEXT'));
    assert.equal((await control(spx, 'continue', STEPS_ITEM)).status, 200);
    await next;
    const stop = spx.casparcg.next((l) => l.startsWith('CG 1-4 STOP'));
    assert.equal((await control(spx, 'stop')).status, 200);
    await stop;
  });
});
