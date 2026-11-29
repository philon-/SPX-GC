// With more than one rundown in use, each rundown's state stays its own.
//
// Before the rundown store, the server kept one in-memory rundown (the last
// one opened) and playout used it for whichever file it was asked about,
// then wrote it to that file. Duplicated rundowns share item IDs, so playing
// in one rundown silently overwrote it with the other one's data.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/spx-server');

const PROJECT = 'MyFirstProject';
const ITEM = '1773083297691'; // in MyFirstRundown, field f0 = "Headquarters"

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('Two rundowns with shared item IDs', () => {
  let spx;
  let fileA;
  let fileB;

  before(async () => {
    spx = await startServer();
    const data = path.join(spx.dir, 'DATAROOT', PROJECT, 'data');
    fileA = path.join(data, 'MyFirstRundown.json');
    fileB = path.join(data, 'MyFirstRundown copy.json');
    // B is a duplicate of A (same item IDs), then edited.
    assert.equal((await post(`${spx.baseUrl}/gc/duplicateRundown`, { foldname: PROJECT, filename: 'MyFirstRundown.json' })).status, 200);
    const saved = await post(`${spx.baseUrl}/gc/saveItemChanges`, {
      rundownfile: fileB,
      epoch: ITEM,
      DataFields: [{ field: 'f0', value: 'Only in B' }],
    });
    assert.equal(saved.status, 200);
  });
  after(async () => {
    await spx?.stop();
  });

  const f0 = (rundown) => rundown.templates.find((t) => t.itemID === ITEM).DataFields.find((f) => f.field === 'f0').value;
  const onair = (rundown) => rundown.templates.find((t) => t.itemID === ITEM).onair;

  it('playing in A (while B was opened last) plays and saves A, and leaves B alone', async () => {
    // Controller 1 opens A, controller 2 then opens B.
    assert.equal((await fetch(`${spx.baseUrl}/gc/${PROJECT}/MyFirstRundown`)).status, 200);
    assert.equal((await fetch(`${spx.baseUrl}/gc/${PROJECT}/${encodeURIComponent('MyFirstRundown copy')}`)).status, 200);

    // Controller 1 plays the item in A.
    const played = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'playTemplate' && d.playmode !== 'preview');
    assert.equal((await post(`${spx.baseUrl}/gc/playout`, { datafile: fileA, epoch: ITEM, command: 'play' })).status, 200);
    assert.deepEqual((await played).fields.find((f) => 'f0' in f), { f0: 'Headquarters' }, "A's data went on air");

    const a = spx.readRundown(PROJECT, 'MyFirstRundown');
    const b = spx.readRundown(PROJECT, 'MyFirstRundown copy');
    assert.equal(f0(a), 'Headquarters', "A's file still has A's data");
    assert.equal(a.rundown, 'MyFirstRundown');
    assert.equal(onair(a), 'true');
    assert.equal(f0(b), 'Only in B');
    assert.equal(onair(b), 'false', 'B was not marked on air');

    // The controller's current rundown is still B.
    const current = await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json();
    assert.equal(current.rundown, 'MyFirstRundown copy');
    assert.equal(onair(current), 'false');
  });

  it('an API play of an item in A does not change the open rundown B, in memory or in its controller', async () => {
    // A controller is connected (showing B, the rundown opened last): with
    // it, B counts as open, so a mix-up of A and B would play from B's
    // memory and update the item in B's controller.
    await spx.listener.identify('SPX_CONTROLLER');
    // Memory-only state in B (playonce is not saved).
    assert.equal((await post(`${spx.baseUrl}/gc/playout`, { datafile: fileB, epoch: ITEM, command: 'playonce' })).status, 200);
    // A's item is off air before the API play.
    assert.equal((await post(`${spx.baseUrl}/gc/playout`, { datafile: fileA, epoch: ITEM, command: 'stop' })).status, 200);
    assert.equal(onair(spx.readRundown(PROJECT, 'MyFirstRundown')), 'false');

    const rec = spx.listener.record('SPXMessage2Client');
    const res = await fetch(`${spx.baseUrl}/api/v1/controlRundownItemByID?file=${PROJECT}/MyFirstRundown&item=${ITEM}&command=play`);
    assert.equal(res.status, 200);
    const msgs = await rec.after(500);

    const plays = msgs.filter((m) => m.spxcmd === 'playTemplate' && m.playmode !== 'preview');
    assert.equal(plays.length, 1, 'played once');
    assert.deepEqual(plays[0].fields.find((f) => 'f0' in f), { f0: 'Headquarters' }, "A's data went on air");
    assert.deepEqual(
      msgs.filter((m) => m.spxcmd === 'updateRundownItem'),
      [],
      "B's controller is not told about the item (B has an item with the same ID)"
    );

    assert.equal(onair(spx.readRundown(PROJECT, 'MyFirstRundown')), 'true', 'A was played and saved');
    assert.equal(onair(spx.readRundown(PROJECT, 'MyFirstRundown copy')), 'false', "B's file is unchanged");
    const current = await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json();
    assert.equal(current.rundown, 'MyFirstRundown copy');
    assert.equal(f0(current), 'Only in B');
    assert.equal(onair(current), 'true', "B's in-memory on-air state survived the API call");
  });

  it('duplicating an item adds it to that rundown only, off air', async () => {
    assert.equal((await post(`${spx.baseUrl}/gc/playout`, { datafile: fileA, epoch: ITEM, command: 'play' })).status, 200);
    assert.equal(onair(spx.readRundown(PROJECT, 'MyFirstRundown')), 'true', 'the source is on air');
    const res = await post(`${spx.baseUrl}/gc/${PROJECT}/MyFirstRundown`, {
      command: 'duplicateRundownItem',
      datafile: fileA,
      sourceEpoch: ITEM,
      cloneEpoch: '999',
      listname: 'MyFirstRundown',
    });
    assert.equal(res.status, 200);
    const a = spx.readRundown(PROJECT, 'MyFirstRundown');
    const ids = a.templates.map((t) => t.itemID);
    assert.equal(ids[ids.indexOf(ITEM) + 1], '999', 'copy is right after the source');
    const copy = a.templates.find((t) => t.itemID === '999');
    assert.equal(copy.onair, 'false', 'the copy is not on air');
    assert.equal(onair(a), 'true', 'the source stays on air');
    const current = await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json();
    assert.ok(!current.templates.some((t) => t.itemID === '999'), 'not added to the open rundown B');
  });
});

describe('Concurrent changes to one rundown', () => {
  // Items of MyFirstRundown on different layers (manual out), so playing one
  // does not take another off air.
  const ITEMS = ['1773083297691', '1773083297693', '1773083297694', '1773083297695'];

  it('concurrent API plays on a rundown that is not open are all saved', async () => {
    // Not open in a controller, so each play re-reads the file, changes it
    // and writes it back: without the file's lock, the last write drops
    // the other plays.
    const spx = await startServer();
    try {
      const results = await Promise.all(
        ITEMS.map((id) => fetch(`${spx.baseUrl}/api/v1/controlRundownItemByID?file=${PROJECT}/MyFirstRundown&item=${id}&command=play`))
      );
      assert.deepEqual(results.map((r) => r.status), ITEMS.map(() => 200));
      const saved = spx.readRundown(PROJECT, 'MyFirstRundown'); // also: the file is valid JSON
      assert.deepEqual(
        ITEMS.map((id) => saved.templates.find((t) => t.itemID === id).onair),
        ITEMS.map(() => 'true'),
        'all four items are on air in the file'
      );
    } finally {
      await spx.stop();
    }
  });

  it('concurrent item edits on a rundown that is not in memory are all saved', async () => {
    // Each edit that finds the file not in memory yet reads it and writes it
    // back: without the lock, the last write drops the other edits. Whether
    // edits overlap depends on timing, so this catches a missing lock only
    // sometimes; the plays above and the rundown-store unit tests always do.
    const spx = await startServer();
    try {
      const file = path.join(spx.dir, 'DATAROOT', PROJECT, 'data', 'MyFirstRundown.json');
      const ids = ITEMS;
      const results = await Promise.all(
        ids.map((id, i) =>
          post(`${spx.baseUrl}/gc/saveItemChanges`, {
            rundownfile: file,
            epoch: id,
            DataFields: [{ field: 'f0', value: 'edit ' + i }],
          })
        )
      );
      assert.deepEqual(results.map((r) => r.status), ids.map(() => 200));
      const saved = spx.readRundown(PROJECT, 'MyFirstRundown'); // also: the file is valid JSON
      assert.deepEqual(
        ids.map((id) => saved.templates.find((t) => t.itemID === id).DataFields.find((f) => f.field === 'f0').value),
        ids.map((id, i) => 'edit ' + i)
      );
    } finally {
      await spx.stop();
    }
  });
});
