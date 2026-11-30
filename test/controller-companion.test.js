// Companion actions against a real, open controller page (jsdom): the API
// call must make the controller play/stop the right item, which then reaches
// the renderer and is saved to the rundown.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// jsdom internals, to see where the page navigates (see the openRundown test).
const jsdomImpl = require('jsdom/lib/jsdom/living/generated/utils.js');
const { serializeURL } = require(require.resolve('whatwg-url', { paths: [path.dirname(require.resolve('jsdom'))] }));
const { startServer } = require('./helpers/spx-server');
const { openController } = require('./helpers/controller');
const { companionAction } = require('./helpers/companion');

const MANUAL_ITEM = '1773083297691'; // INFO_LEFT, webplayout 4
const OTHER_ITEM = '1773083297693'; // NAME_LEFT, webplayout 3
const BY_ID_ITEM = '1773083297695'; // TICKER_EXCEL, webplayout 1, not the focused row

describe('Companion actions with an open controller', () => {
  let spx;
  let gc;
  before(async () => {
    spx = await startServer();
    gc = await openController(spx.baseUrl, 'MyFirstProject', 'MyFirstRundown');
  });
  after(async () => {
    try {
      await gc?.close(); // throws on page errors
    } finally {
      await spx?.stop();
    }
  });

  const template = (itemID) => {
    try {
      return spx.readRundown('MyFirstProject', 'MyFirstRundown').templates.find((t) => t.itemID === itemID);
    } catch (e) {
      return undefined; // file being written, retry
    }
  };
  const fileOnair = (itemID) => template(itemID)?.onair;

  // Rows: 691 (first, focused when the page opens), 692, 693, ... 690 (last).
  const focusedID = () => gc.window.document.querySelector('.itemrow.inFocus')?.getAttribute('data-spx-epoch');
  // Real playouts only: focusing a row sends a preview playTemplate.
  const isPlay = (d) => d.spxcmd === 'playTemplate' && d.playmode !== 'preview';

  it('play_ID plays the given item, not the focused one', async () => {
    assert.equal(focusedID(), MANUAL_ITEM, 'the first row has focus');
    const render = spx.listener.next('SPXMessage2Client', isPlay);
    assert.equal((await companionAction(spx.port, 'play_ID', { id: BY_ID_ITEM })).status, 200);
    assert.equal((await render).relpath, '/softpix/html/Template_Pack_1.4.0/TICKER_EXCEL.html');
    await gc.waitFor(() => gc.onair(BY_ID_ITEM) === 'true');
    await gc.waitFor(() => fileOnair(BY_ID_ITEM) === 'true');
    assert.equal(gc.onair(MANUAL_ITEM), 'false', 'the focused row stays off air');
    assert.equal(fileOnair(MANUAL_ITEM), 'false');
    assert.equal(focusedID(), MANUAL_ITEM, 'focus did not move');
  });

  it('stop_ID stops the given item, not the focused one', async () => {
    const render = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'stopTemplate');
    assert.equal((await companionAction(spx.port, 'stop_ID', { id: BY_ID_ITEM })).status, 200);
    assert.equal((await render).webplayout, '1');
    await gc.waitFor(() => gc.onair(BY_ID_ITEM) === 'false');
    await gc.waitFor(() => fileOnair(BY_ID_ITEM) === 'false');
  });

  it('focusFirst + play plays the first row', async () => {
    const rows = [...gc.window.document.querySelectorAll('.itemrow')];
    const firstID = rows[0].getAttribute('data-spx-epoch');
    const lastID = rows[rows.length - 1].getAttribute('data-spx-epoch');
    const expected = template(firstID).relpath; // read before anything is written
    // Move focus away first: the first row has focus when the page opens.
    assert.equal((await companionAction(spx.port, 'focusLast')).status, 200);
    await gc.waitFor(() => focusedID() === lastID);
    assert.equal((await companionAction(spx.port, 'focusFirst')).status, 200);
    await gc.waitFor(() => focusedID() === firstID);
    assert.ok(rows[0].classList.contains('inFocus'));
    const render = spx.listener.next('SPXMessage2Client', isPlay);
    assert.equal((await companionAction(spx.port, 'play')).status, 200);
    assert.equal((await render).relpath, expected);
    await gc.waitFor(() => gc.onair(firstID) === 'true');
  });

  it('controlRundownItem plays once and updates the indicator', async () => {
    const rec = spx.listener.record('SPXMessage2Client');
    const res = await companionAction(spx.port, 'controlRundownItem', {
      file: 'MyFirstProject/MyFirstRundown',
      id: OTHER_ITEM,
      command: 'play',
    });
    assert.equal(res.status, 200);
    await gc.waitFor(() => gc.onair(OTHER_ITEM) === 'true');
    const plays = (await rec.after(1000)).filter(isPlay);
    assert.equal(plays.length, 1, 'the controller must not play the item a second time');
  });

  it('is recognised as open, so controlRundownItem plays from its state', async () => {
    // Regression: the page could connect before registering its identify
    // handler, and then never told the server it is a controller. Then the
    // server re-reads the file instead of using the open rundown's state, so
    // the file is made to differ from memory here.
    const untouched = '1773083297694'; // NAME_RIGHT, not used by other tests
    const f0 = (t) => t.DataFields.find((f) => f.field === 'f0').value;
    const memory = await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json();
    const inMemory = f0(memory.templates.find((t) => t.itemID === untouched));
    const file = path.join(spx.dir, 'DATAROOT', 'MyFirstProject', 'data', 'MyFirstRundown.json');
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    onDisk.templates.find((t) => t.itemID === untouched).DataFields.find((f) => f.field === 'f0').value = 'Only on disk';
    fs.writeFileSync(file, JSON.stringify(onDisk, null, 2));

    const render = spx.listener.next('SPXMessage2Client', isPlay);
    const res = await companionAction(spx.port, 'controlRundownItem', {
      file: 'MyFirstProject/MyFirstRundown',
      id: untouched,
      command: 'play',
    });
    assert.equal(res.status, 200);
    assert.deepEqual((await render).fields.find((f) => 'f0' in f), { f0: inMemory }, 'played from the open rundown');
    const after = await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json();
    assert.equal(after.templates.find((t) => t.itemID === untouched).onair, 'true');
  });

  it('openRundown makes the controller navigate to the rundown', async () => {
    // jsdom does not navigate and does not report where to; record the
    // target URL from its Location implementation.
    const loc = jsdomImpl.implForWrapper(gc.window.location);
    const targets = [];
    const navigate = loc._locationObjectNavigate;
    assert.equal(typeof navigate, 'function', 'jsdom internals changed: update this test');
    loc._locationObjectNavigate = function (url, ...rest) {
      targets.push(serializeURL(url));
      return navigate.call(this, url, ...rest);
    };
    const before = gc.reloads();
    const res = await companionAction(spx.port, 'openRundown', { rundown: 'MyFirstProject/MySecondRundown' });
    assert.equal(res.status, 200);
    await gc.waitFor(() => gc.reloads() > before);
    assert.deepEqual(targets, [`${spx.baseUrl}/gc/MyFirstProject/MySecondRundown`]);
  });
});
