// Item edits from the controller's item details: the ID, out and web
// layer buttons ask for a value (prompt) and call /api/v1/changeItemID or
// /api/v1/changeItemData. The change must reach the file and the rundown
// in memory, which the open controller plays from.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, waitFor } = require('./helpers/spx-server');
const { openController } = require('./helpers/controller');
const { companionAction } = require('./helpers/companion');

const PROJECT = 'MyFirstProject';
const RUNDOWN = 'MyFirstRundown';
const RENAMED = '1773083297693'; // NAME_LEFT, webplayout 3
const NEW_ID = 'name-left-renamed';
const OTHER = '1773083297694'; // NAME_RIGHT, webplayout 2, out manual
const LAYERED = '1773083297691'; // INFO_LEFT, webplayout 4

const isPlay = (d) => d.spxcmd === 'playTemplate' && d.playmode !== 'preview';

// Clicks an item details button of the row, answering its prompt with `answer`.
async function clickWithPrompt(gc, itemID, name, answer) {
  const button = gc.row(itemID).querySelector(`[data-name="${name}"]`);
  const prompts = [];
  gc.window.prompt = (message) => {
    prompts.push(message);
    return answer;
  };
  button.click();
  assert.equal(prompts.length, 1, 'the button asks for the new value');
  return button;
}

describe('Item edits with an open controller', () => {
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

  const fileItem = (itemID) => spx.readRundown(PROJECT, RUNDOWN).templates.find((t) => t.itemID === itemID);
  const memoryItem = async (itemID) =>
    (await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json()).templates.find((t) => t.itemID === itemID);
  const changeItemID = (ID, newID) =>
    fetch(`${spx.baseUrl}/api/v1/changeItemID?` + new URLSearchParams({ rundownfile: datafile, ID, newID }));

  it('the ID button renames the item in the file, in memory and in the page; it plays by its new ID', async () => {
    await clickWithPrompt(gc, RENAMED, 'id', NEW_ID);
    await gc.waitFor(() => gc.row(NEW_ID));
    assert.equal(gc.row(RENAMED), undefined);
    assert.ok(fileItem(NEW_ID));
    assert.equal(fileItem(RENAMED), undefined);
    assert.ok(await memoryItem(NEW_ID));
    assert.equal(await memoryItem(RENAMED), undefined);

    // The controller plays the row by its new ID, from memory.
    const played = spx.listener.next('SPXMessage2Client', isPlay);
    assert.equal((await companionAction(spx.port, 'play_ID', { id: NEW_ID })).status, 200);
    assert.equal((await played).webplayout, '3');
    await gc.waitFor(() => gc.onair(NEW_ID) === 'true');
    await waitFor(() => fileItem(NEW_ID)?.onair === 'true', 'the renamed item on air in the file');
  });

  it('changeItemID answers 409 for an ID already in the rundown and changes nothing', async () => {
    const fileBefore = fs.readFileSync(datafile, 'utf8');
    const res = await changeItemID(OTHER, NEW_ID);
    assert.equal(res.status, 409);
    assert.equal(fs.readFileSync(datafile, 'utf8'), fileBefore);
    assert.ok(await memoryItem(OTHER), 'still under its old ID in memory');
    assert.equal(
      (await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json()).templates.filter((t) => t.itemID === NEW_ID).length,
      1,
      'no duplicate ID in memory'
    );
  });

  it('the ID button shows an error on a conflict and keeps the row ID', async () => {
    await clickWithPrompt(gc, OTHER, 'id', NEW_ID);
    const slider = () => gc.window.document.getElementById('messageSlider');
    await gc.waitFor(() => /Unable to rename/.test(slider().innerHTML));
    assert.ok(gc.row(OTHER));
  });

  it('the out button changes the out mode in the file, in memory and in the page', async () => {
    assert.equal(fileItem(OTHER).out, 'manual');
    const button = await clickWithPrompt(gc, OTHER, 'out', '4000');
    await gc.waitFor(() => button.textContent === '4000');
    assert.equal(gc.row(OTHER).querySelector('[name="RundownItem[out]"]').value, '4000');
    assert.equal(fileItem(OTHER).out, '4000');
    assert.equal((await memoryItem(OTHER)).out, '4000');
  });

  it('the web layer button changes the layer, and the item then plays on it', async () => {
    assert.equal(fileItem(LAYERED).webplayout, '4');
    const button = await clickWithPrompt(gc, LAYERED, 'web', '2');
    await gc.waitFor(() => button.textContent === '2');
    assert.equal(fileItem(LAYERED).webplayout, '2');
    assert.equal((await memoryItem(LAYERED)).webplayout, '2');

    const played = spx.listener.next('SPXMessage2Client', isPlay);
    assert.equal((await companionAction(spx.port, 'play_ID', { id: LAYERED })).status, 200);
    assert.equal((await played).webplayout, '2');
  });

  it('changeItemData sets other keys too', async () => {
    const set = (key, newValue) =>
      fetch(`${spx.baseUrl}/api/v1/changeItemData?` + new URLSearchParams({ rundownfile: datafile, ID: OTHER, key, newValue }));
    assert.equal((await set('description', 'Renamed strap')).status, 200);
    assert.equal((await set('playlayer', '12')).status, 200);
    assert.equal(fileItem(OTHER).description, 'Renamed strap');
    assert.equal(fileItem(OTHER).playlayer, '12');
    assert.equal((await memoryItem(OTHER)).playlayer, '12');
  });
});

describe('Item edits in a project whose name needs URL encoding', () => {
  const PROJECT2 = 'News & Weather #1';
  let spx;
  let gc;
  before(async () => {
    spx = await startServer();
    fs.cpSync(path.join(spx.dir, 'DATAROOT', PROJECT), path.join(spx.dir, 'DATAROOT', PROJECT2), { recursive: true });
    gc = await openController(spx.baseUrl, encodeURIComponent(PROJECT2), RUNDOWN);
  });
  after(async () => {
    try {
      await gc?.close();
    } finally {
      await spx?.stop();
    }
  });

  const fileItem = (itemID) => spx.readRundown(PROJECT2, RUNDOWN).templates.find((t) => t.itemID === itemID);

  it('the out button saves the change', async () => {
    // Regression: the query was built without encoding, so "&" and "#"
    // in the rundown path cut it short and the change failed.
    const button = await clickWithPrompt(gc, OTHER, 'out', '4000');
    await gc.waitFor(() => button.textContent === '4000');
    assert.equal(fileItem(OTHER).out, '4000');
  });

  it('the web layer button saves the change', async () => {
    const button = await clickWithPrompt(gc, LAYERED, 'web', '1');
    await gc.waitFor(() => button.textContent === '1');
    assert.equal(fileItem(LAYERED).webplayout, '1');
  });
});
