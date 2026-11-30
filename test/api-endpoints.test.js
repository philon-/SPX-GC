// Remaining API v1 details: invokeTemplateFunction without params,
// rundown/load input checks, and the endpoints that answer 501 in SPX Solo.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/spx-server');

describe('API v1 endpoint details', () => {
  let spx;
  before(async () => {
    spx = await startServer({ casparcg: true });
  });
  after(async () => {
    await spx?.stop();
  });

  it('invokeTemplateFunction without params calls the function with an empty string', async () => {
    const web = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'invokeFunction');
    const ccg = spx.casparcg.next((l) => l.startsWith('CG 1-9 INVOKE'));
    // No params at all (Companion always sends the parameter).
    const res = await fetch(`${spx.baseUrl}/api/v1/invokeTemplateFunction?playserver=OVERLAY&playchannel=1&playlayer=9&webplayout=3&function=reset`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).params, '');
    assert.equal((await web).params, '');
    assert.equal(await ccg, 'CG 1-9 INVOKE 1 "reset(\\"\\")"');
  });

  // rundown/load asks the controller to open a rundown: only for an
  // existing Project/Rundown. (".." cases: see the rundown/load tests.)
  const refused = [
    ['a project without a rundown', 'MyFirstProject'],
    ['a rundown that does not exist', 'MyFirstProject/NoSuchRundown'],
    ['three path parts that do not exist', 'a/b/c'],
    ['no file', ''],
  ];
  for (const [name, file] of refused) {
    it(`rundown/load refuses ${name} and asks no controller to load it`, async () => {
      const rec = spx.listener.record('SPXMessage2Controller');
      const res = await fetch(`${spx.baseUrl}/api/v1/rundown/load?` + new URLSearchParams({ file }));
      assert.ok(res.status >= 400 && res.status < 500, `status ${res.status}`);
      assert.deepEqual((await rec.after(300)).filter((d) => d.APIcmd === 'RundownLoad'), []);
    });
  }

  it('rundown/load refuses a path with extra parts after Project/Rundown', { todo: 'rundown/load (routes-api-v1.js) ignores parts after the second "/": MyFirstProject/MyFirstRundown/extra answers 200 and sends RundownLoad with that file' }, async () => {
    const rec = spx.listener.record('SPXMessage2Controller');
    const res = await fetch(`${spx.baseUrl}/api/v1/rundown/load?file=MyFirstProject/MyFirstRundown/extra`);
    assert.ok(res.status >= 400 && res.status < 500, `status ${res.status}`);
    assert.deepEqual((await rec.after(300)).filter((d) => d.APIcmd === 'RundownLoad'), []);
  });

  it('rundown/load asks the controller to load an existing rundown', async () => {
    const msg = spx.listener.next('SPXMessage2Controller', (d) => d.APIcmd === 'RundownLoad');
    const res = await fetch(`${spx.baseUrl}/api/v1/rundown/load?file=MyFirstProject/MySecondRundown`);
    assert.equal(res.status, 200);
    assert.equal((await msg).file, 'MyFirstProject/MySecondRundown');
  });

  const notInSolo = [
    ['GET', 'directplayout'],
    ['GET', 'invokeExtensionFunction'],
    ['GET', 'getprojects'],
    ['GET', 'allrundowns'],
    ['GET', 'getrundowns'],
    ['GET', 'gettemplates'],
    ['GET', 'getlayerstate'],
    ['GET', 'executeScript'],
    ['GET', 'getFileList'],
    ['POST', 'saveCustomJSON'],
    ['GET', 'rundown/json'],
    ['POST', 'rundown/json'],
  ];
  for (const [method, endpoint] of notInSolo) {
    it(`${method} /api/v1/${endpoint} answers 501 (not in SPX Solo)`, async () => {
      const res = await fetch(`${spx.baseUrl}/api/v1/${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(res.status, 501);
      const body = await res.json();
      assert.equal(body.status, 501);
      assert.match(body.info, /not available in SPX Solo/);
    });
  }
});
