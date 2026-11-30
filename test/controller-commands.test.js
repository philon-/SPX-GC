// API commands handled by a real, open controller page (jsdom): focus
// moves, continue, stop all, panic's "all stopped" and message sliders.
// The server only forwards these (SPXMessage2Controller), so what counts
// is what the page then does: its rows, what it sends to the renderer and
// what ends up in the rundown file.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, waitFor } = require('./helpers/spx-server');
const { openController } = require('./helpers/controller');
const { companionAction } = require('./helpers/companion');

const FIRST = '1773083297691'; // INFO_LEFT, webplayout 4, focused when the page opens
const SECOND = '1773083297692'; // INFO_RIGHT
const NAME_LEFT = '1773083297693'; // webplayout 3
const NAME_RIGHT = '1773083297694'; // webplayout 2
const STEPS = '1773083297697'; // TITLE_2_STEPS, webplayout 2, 2 steps

const isPlay = (d) => d.spxcmd === 'playTemplate' && d.playmode !== 'preview';

describe('API commands with an open controller', () => {
  let spx;
  let gc;
  before(async () => {
    spx = await startServer();
    gc = await openController(spx.baseUrl, 'MyFirstProject', 'MyFirstRundown');
  });
  after(async () => {
    try {
      await gc?.close();
    } finally {
      await spx?.stop();
    }
  });

  const fileOnair = (itemID) => {
    try {
      return spx.readRundown('MyFirstProject', 'MyFirstRundown').templates.find((t) => t.itemID === itemID).onair;
    } catch (e) {
      return undefined; // file being written, retry
    }
  };
  const focusedID = () => gc.window.document.querySelector('.itemrow.inFocus')?.getAttribute('data-spx-epoch');
  const get = (urlPath) => fetch(spx.baseUrl + urlPath);

  // Plays an item by ID through the controller and waits until it is on
  // air in the page and in the file.
  const playByID = async (itemID) => {
    assert.equal((await companionAction(spx.port, 'play_ID', { id: itemID })).status, 200);
    await gc.waitFor(() => gc.onair(itemID) === 'true');
    await waitFor(() => fileOnair(itemID) === 'true', `${itemID} on air in the file`);
  };
  const stopByID = async (itemID) => {
    assert.equal((await companionAction(spx.port, 'stop_ID', { id: itemID })).status, 200);
    await gc.waitFor(() => gc.onair(itemID) === 'false');
    await waitFor(() => fileOnair(itemID) === 'false', `${itemID} off air in the file`);
  };

  it('focusNext moves the focus to the next row', async () => {
    assert.equal(focusedID(), FIRST);
    assert.equal((await companionAction(spx.port, 'focusNext')).status, 200);
    await gc.waitFor(() => focusedID() === SECOND);
  });

  it('focusPrevious moves the focus to the previous row', async () => {
    assert.equal(focusedID(), SECOND);
    assert.equal((await companionAction(spx.port, 'focusPrevious')).status, 200);
    await gc.waitFor(() => focusedID() === FIRST);
  });

  it('continue_ID continues the given item, not the focused one', async () => {
    assert.equal(focusedID(), FIRST);
    await playByID(STEPS);
    const next = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'nextTemplate');
    assert.equal((await companionAction(spx.port, 'continue_ID', { id: STEPS })).status, 200);
    const msg = await next;
    assert.equal(msg.webplayout, '2');
    assert.equal(msg.relpath, '/softpix/html/Template_Pack_1.4.0/TITLE_2_STEPS.html');
    assert.equal(gc.onair(STEPS), 'true', 'one step left: still on air');
    assert.equal(gc.onair(FIRST), 'false');
    await stopByID(STEPS);
  });

  it('focusByID focuses the given row', async () => {
    assert.notEqual(focusedID(), STEPS);
    const res = await get(`/api/v1/rundown/focusByID/${STEPS}`);
    assert.equal(res.status, 200);
    await gc.waitFor(() => focusedID() === STEPS);
    assert.equal(gc.window.document.querySelectorAll('.itemrow.inFocus').length, 1);
  });

  it('focusByID with an unknown ID leaves the focus where it was', async () => {
    // Regression: the page cleared the focus of every row and then threw
    // (setMasterButtonStates of a missing row).
    assert.equal(focusedID(), STEPS);
    // Handled once the page logs something: a warning, or the error.
    const logged = gc.logs.length;
    const res = await get('/api/v1/rundown/focusByID/no-such-item');
    assert.equal(res.status, 200);
    await gc.waitFor(() => gc.logs.length > logged);
    assert.match(gc.logs.slice(logged).join('\n'), /no-such-item/);
    assert.equal(focusedID(), STEPS);
    assert.deepEqual(gc.pageErrors(), []);
  });

  it('play + continue continue the focused item', async () => {
    assert.equal(focusedID(), STEPS);
    const played = spx.listener.next('SPXMessage2Client', (d) => isPlay(d) && d.webplayout === '2');
    assert.equal((await companionAction(spx.port, 'play')).status, 200);
    assert.equal((await played).relpath, '/softpix/html/Template_Pack_1.4.0/TITLE_2_STEPS.html');
    await gc.waitFor(() => gc.onair(STEPS) === 'true');
    const next = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'nextTemplate');
    assert.equal((await companionAction(spx.port, 'continue')).status, 200);
    const msg = await next;
    assert.equal(msg.webplayout, '2');
    assert.equal(msg.relpath, '/softpix/html/Template_Pack_1.4.0/TITLE_2_STEPS.html');
    await stopByID(STEPS);
  });

  it('stopAllLayers stops every item on air, in the page, the renderer and the file', async () => {
    await playByID(FIRST);
    await playByID(NAME_LEFT);
    const rec = spx.listener.record('SPXMessage2Client');
    assert.equal((await companionAction(spx.port, 'stopAllLayers')).status, 200);
    await gc.waitFor(() => gc.onair(FIRST) === 'false' && gc.onair(NAME_LEFT) === 'false');
    await waitFor(() => fileOnair(FIRST) === 'false' && fileOnair(NAME_LEFT) === 'false', 'both off air in the file');
    // The page stops every row, one after another.
    const rows = gc.window.document.querySelectorAll('.itemrow').length;
    const stops = () => rec.messages().filter((d) => d.spxcmd === 'stopTemplate');
    await waitFor(() => stops().length === rows, `a stopTemplate for each of the ${rows} rows`);
    const layers = stops().map((d) => d.webplayout);
    assert.ok(layers.includes('4') && layers.includes('3'), `stopped layers: ${layers}`);
  });

  it('panic turns every row off air (RundownAllStatesToStopped)', async () => {
    await playByID(NAME_RIGHT);
    const icon = () => gc.row(NAME_RIGHT).querySelector('[data-spx-name="icon"]').classList;
    assert.ok(icon().contains('playTrue'));
    assert.equal((await get('/api/v1/panic')).status, 200);
    await gc.waitFor(() => gc.onair(NAME_RIGHT) === 'false');
    assert.ok(icon().contains('playFalse'));
    assert.ok(!icon().contains('playTrue'));
  });

  it('panic also saves the items as off air', { todo: '/api/v1/panic only turns the controller indicators off; memory and file stay on air' }, async () => {
    await playByID(NAME_LEFT);
    assert.equal((await get('/api/v1/panic')).status, 200);
    await gc.waitFor(() => gc.onair(NAME_LEFT) === 'false');
    await waitFor(() => fileOnair(NAME_LEFT) === 'false', 'off air in the file', 2000);
  });

  it('shows a message slider sent to the controller (showMessageSlider)', async () => {
    // The server sends one when a project file is not valid JSON.
    const broken = path.join(spx.dir, 'DATAROOT', 'BrokenProject');
    fs.mkdirSync(path.join(broken, 'data'), { recursive: true });
    fs.writeFileSync(path.join(broken, 'profile.json'), '{ not json');
    const slider = () => gc.window.document.getElementById('messageSlider');
    assert.doesNotMatch(slider().innerHTML, /Invalid rundown file/);
    await get('/show/BrokenProject');
    await gc.waitFor(() => /Invalid rundown file/.test(slider().innerHTML), 5000);
    assert.equal(slider().className, 'warnMsg');
  });
});
