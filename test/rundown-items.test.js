// Adding and removing rundown items from the controller page, and the CSV
// export/import round trip.
//
// The page posts these to POST /gc/<project>/<rundown>/ (add: a form post,
// remove: AJAX). Each change must reach the rundown file and SPX's
// in-memory copy, which is what playout and /api/v1/rundown/get use.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/spx-server');
const { request, post, postForm } = require('./helpers/http');
const { itemById } = require('./helpers/rundown');

const PROJECT = 'MyFirstProject';

// What an item is apart from its ID.
const withoutID = ({ itemID, ...rest }) => rest;

describe('Rundown items', () => {
  let spx;
  let dataDir;
  let profile;
  before(async () => {
    spx = await startServer();
    dataDir = spx.dataFolder(PROJECT);
    profile = spx.readProfile(PROJECT);
  });
  after(async () => {
    await spx?.stop();
  });

  const fileOf = (name) => spx.rundownFile(PROJECT, name);
  const read = (name) => spx.readRundown(PROJECT, name);
  const ids = (rundown) => (rundown.templates || []).map((t) => t.itemID);
  // A new rundown, opened in the controller (so SPX holds it in memory).
  const openNew = async (name, content) => {
    fs.writeFileSync(fileOf(name), content === undefined ? fs.readFileSync(fileOf('MyFirstRundown')) : JSON.stringify(content));
    assert.equal((await fetch(`${spx.baseUrl}/gc/${PROJECT}/${name}`)).status, 200);
  };
  const current = () => spx.openRundown();

  const addItem = (name, templateindex) =>
    postForm(`${spx.baseUrl}/gc/${PROJECT}/${name}/`, {
      command: 'addItemToRundown', foldername: PROJECT, listname: name, datafile: fileOf(name), templateindex,
    });
  const removeItem = (name, epoch) =>
    post(`${spx.baseUrl}/gc/${PROJECT}/${name}/`, {
      command: 'removeItemFromRundown', foldername: PROJECT, listname: name, datafile: fileOf(name), epoch,
    }, { redirect: 'manual' });

  it('adding a template appends it, with a new ID, to the file and to memory', async () => {
    await openNew('AddOne');
    const before = ids(read('AddOne'));
    const res = await addItem('AddOne', '3');
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `/gc/${PROJECT}/AddOne`);

    const saved = read('AddOne');
    assert.deepEqual(ids(saved).slice(0, -1), before);
    const added = saved.templates.at(-1);
    assert.deepEqual(withoutID(added), withoutID(profile.templates[3]));
    assert.ok(added.itemID && !before.includes(added.itemID), 'a new ID');
    assert.deepEqual((await current()).templates.at(-1), added, 'in memory too');
  });

  it('adding all templates appends every profile template, each with its own ID', async () => {
    await openNew('AddAll', {});
    const res = await postForm(`${spx.baseUrl}/gc/${PROJECT}/AddAll/`, {
      command: 'addAllItemsToRundown', foldername: PROJECT, listname: 'AddAll', datafile: fileOf('AddAll'),
    });
    assert.equal(res.status, 302);
    const saved = read('AddAll');
    assert.deepEqual(saved.templates.map(withoutID), profile.templates.map(withoutID));
    assert.equal(new Set(ids(saved)).size, profile.templates.length, 'distinct IDs');
    assert.deepEqual((await current()).templates, saved.templates, 'in memory too');
  });

  it('removing an item removes it from the file and from memory', async () => {
    await openNew('RemoveOne');
    const before = ids(read('RemoveOne'));
    const res = await removeItem('RemoveOne', before[2]);
    assert.equal(res.status, 200);
    const expected = before.filter((id) => id !== before[2]);
    assert.deepEqual(ids(read('RemoveOne')), expected);
    assert.deepEqual(ids(await current()), expected);
  });

  it('concurrent adds and removes are all kept, and added items get distinct IDs', async () => {
    // Not open in a controller: each change reads the file, so without the
    // file's lock they would overwrite each other.
    fs.copyFileSync(fileOf('MyFirstRundown'), fileOf('Busy'));
    const before = ids(read('Busy'));
    const results = await Promise.all([
      addItem('Busy', '0'),
      removeItem('Busy', before[0]),
      addItem('Busy', '1'),
      addItem('Busy', '2'),
      removeItem('Busy', before[1]),
      addItem('Busy', '3'),
    ]);
    assert.deepEqual(results.map((r) => r.status), [302, 200, 302, 302, 200, 302]);
    const saved = read('Busy');
    const kept = ids(saved).filter((id) => before.includes(id));
    assert.deepEqual(kept, before.slice(2), 'both removed, the rest kept');
    const added = saved.templates.filter((t) => !before.includes(t.itemID));
    assert.deepEqual(added.map((t) => t.relpath).sort(), profile.templates.slice(0, 4).map((t) => t.relpath).sort());
    assert.equal(new Set(ids(saved)).size, saved.templates.length, 'no two items share an ID');
  });

  it('a new item never gets the ID of an item already in the rundown', async () => {
    // IDs are epoch milliseconds, so adds within the same millisecond
    // (above) got the same ID. Here the rundown already has items with the
    // ID of every millisecond of the next 20 seconds.
    const now = Date.now();
    const taken = Array.from({ length: 20000 }, (_, i) => ({ itemID: String(now + i) }));
    fs.writeFileSync(fileOf('Crowded'), JSON.stringify({ templates: taken }));
    assert.equal((await addItem('Crowded', '0')).status, 302);
    const saved = ids(read('Crowded'));
    assert.equal(saved.length, taken.length + 1);
    assert.equal(new Set(saved).size, saved.length, 'no two items share an ID');
  });

  it('adding to or removing from a rundown that does not exist answers 404 and creates nothing', async () => {
    assert.equal((await addItem('NoSuchRundown', '0')).status, 404);
    assert.equal((await removeItem('NoSuchRundown', '1')).status, 404);
    assert.equal(fs.existsSync(fileOf('NoSuchRundown')), false);
  });

  it('every other change to a rundown that does not exist answers 404 with the reason', async () => {
    const missing = fileOf('NoSuchRundown');
    const gc = `${spx.baseUrl}/gc/${PROJECT}/NoSuchRundown/`;
    const query = (route, params) => request(`${spx.baseUrl}/api/v1/${route}?` + new URLSearchParams({ rundownfile: missing, ID: '1', ...params }));
    const answers = {
      changeItemID: await query('changeItemID', { newID: '2' }),
      changeItemData: await query('changeItemData', { key: 'out', newValue: 'manual' }),
      saveItemChanges: await post(`${spx.baseUrl}/gc/saveItemChanges`, { rundownfile: missing, epoch: '1', DataFields: [] }),
      addAllItemsToRundown: await postForm(gc, { command: 'addAllItemsToRundown', foldername: PROJECT, listname: 'NoSuchRundown', datafile: missing }),
      duplicateRundownItem: await post(gc, { command: 'duplicateRundownItem', datafile: missing, sourceEpoch: '1', cloneEpoch: '2', listname: 'NoSuchRundown' }, { redirect: 'manual' }),
    };
    for (const [what, res] of Object.entries(answers)) {
      assert.equal(res.status, 404, what);
      const text = await res.text();
      const reason = what.startsWith('change') ? JSON.parse(text).error : text;
      assert.match(reason, /^Rundown file not found: /, what);
    }
    assert.equal(fs.existsSync(missing), false);
  });
});

describe('CSV export and import', () => {
  let spx;
  let dataDir;
  before(async () => {
    spx = await startServer();
    dataDir = spx.dataFolder(PROJECT);
  });
  after(async () => {
    await spx?.stop();
  });

  const fileOf = (name) => spx.rundownFile(PROJECT, name);
  const read = (name) => spx.readRundown(PROJECT, name);

  // A rundown with one item (a copy of NAME_LEFT from MyFirstRundown,
  // changed by `edit`), exported to CSV and imported into a second rundown
  // that is open in the controller. Resolves with [exported, imported].
  async function roundTrip(name, edit) {
    const source = read('MyFirstRundown');
    const item = itemById(source, '1773083297693');
    edit(item);
    fs.writeFileSync(fileOf(name), JSON.stringify({ templates: [item] }));
    fs.writeFileSync(fileOf(name + 'Target'), JSON.stringify({ templates: [] }));
    assert.equal((await fetch(`${spx.baseUrl}/gc/${PROJECT}/${name}Target`)).status, 200);

    const exported = await post(`${spx.baseUrl}/api/exportCSVfile`, { foldername: PROJECT, datafile: name, itemID: item.itemID });
    assert.equal(exported.status, 200);
    const csvFile = (await exported.text()).replace('Generated file ', '');
    const imported = await post(`${spx.baseUrl}/gc/${PROJECT}/${name}Target/`, {
      command: 'importCSVdata', foldername: PROJECT, filebasename: name + 'Target', RundownFile: fileOf(name + 'Target'),
      curFolder: path.dirname(csvFile), importFile: path.basename(csvFile),
    }, { redirect: 'manual' });
    assert.equal(imported.status, 302);
    assert.doesNotMatch(imported.headers.get('location'), /invalidCSV/);
    const templates = read(name + 'Target').templates;
    assert.equal(templates.length, 1);
    const inMemory = await spx.openRundown();
    assert.deepEqual(inMemory.templates, templates, 'imported into memory too');
    return [item, templates[0]];
  }

  const PROPS = ['description', 'playserver', 'playchannel', 'playlayer', 'webplayout', 'out', 'uicolor', 'dataformat', 'relpath'];
  const pick = (item, keys) => Object.fromEntries(keys.map((k) => [k, item[k]]));
  // Fields with an ID, as the import makes them: every type except
  // textarea, button and checkbox becomes a textfield.
  const dataFields = (item) =>
    item.DataFields.filter((f) => f.field).map((f) => ({ field: f.field, title: f.title, value: f.value }));

  it('an exported item imports with the same settings, fields and values', async () => {
    const [exported, imported] = await roundTrip('Csv', (item) => {
      item.playlayer = '4'; // different from the template defaults
      item.webplayout = '2';
      item.out = '5000';
      item.onair = 'true';
      item.DataFields[1].value = 'Two\nlines'; // multi-line values survive
    });
    assert.deepEqual(pick(imported, PROPS), pick(exported, PROPS));
    assert.equal(imported.onair, 'false', 'imported off air');
    assert.notEqual(imported.itemID, exported.itemID);
    assert.deepEqual(dataFields(imported), dataFields(exported));
    assert.deepEqual(imported.DataFields.filter((f) => f.field).map((f) => f.ftype), ['textfield', 'textfield', 'textfield', 'textfield']);
  });

  it('an OGraf item keeps its OGraf properties', async () => {
    const [exported, imported] = await roundTrip('CsvOgraf', (item) => {
      item.relpath = '/softpix/ograf/Template_Pack_1.4.0/NAME_LEFT.ograf.json';
      item.ografProps = { graphicPath: '/softpix/ograf/Template_Pack_1.4.0/NAME_LEFT.mjs', version: '1', id: 'name-left-graphic' };
    });
    assert.deepEqual(imported.ografProps, exported.ografProps);
    assert.equal(imported.relpath, exported.relpath);
  });

  it(
    'an empty field stays empty and the next fields keep their values',
    async () => {
      const [exported, imported] = await roundTrip('CsvEmpty', (item) => {
        item.DataFields[2].value = ''; // f1
      });
      // The import leaves an empty value out; both mean an empty field.
      const emptyAsMissing = (fields) => fields.map((f) => ({ ...f, value: f.value || undefined }));
      assert.deepEqual(emptyAsMissing(dataFields(imported)), emptyAsMissing(dataFields(exported)));
    }
  );
});
