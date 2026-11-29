// Baseline: Companion actions backed by API endpoints that already exist.
// Each action must reach an open SPX controller as an SPXMessage2Controller
// socket message with the expected APIcmd.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/spx-server');
const { companionAction } = require('./helpers/companion');

describe('Companion actions using existing endpoints', () => {
  let spx;
  before(async () => {
    spx = await startServer();
  });
  after(async () => {
    await spx?.stop();
  });

  const cases = [
    ['play', 'ItemPlay'],
    ['continue', 'ItemContinue'],
    ['stop', 'ItemStop'],
    ['focusFirst', 'RundownFocusFirst'],
    ['focusNext', 'RundownFocusNext'],
    ['focusPrevious', 'RundownFocusPrevious'],
    ['focusLast', 'RundownFocusLast'],
    ['stopAllLayers', 'RundownStopAll'],
  ];

  for (const [action, APIcmd] of cases) {
    it(`${action} sends ${APIcmd} to the controller`, async () => {
      const msg = spx.listener.next('SPXMessage2Controller', (d) => d.APIcmd === APIcmd);
      const res = await companionAction(spx.port, action);
      assert.equal(res.status, 200);
      assert.equal((await msg).APIcmd, APIcmd);
    });
  }

  it('openRundown sends RundownLoad with the file', async () => {
    const msg = spx.listener.next('SPXMessage2Controller', (d) => d.APIcmd === 'RundownLoad');
    const res = await companionAction(spx.port, 'openRundown', { rundown: 'MyFirstProject/MyFirstRundown' });
    assert.equal(res.status, 200);
    assert.equal((await msg).file, 'MyFirstProject/MyFirstRundown');
  });

  it('openRundown answers 404 for a rundown that does not exist', async () => {
    const res = await companionAction(spx.port, 'openRundown', { rundown: 'MyFirstProject/NoSuchRundown' });
    assert.equal(res.status, 404);
  });
});

// Authentication as seen by Companion: without the module's API key setting
// calls are refused when SPX has a key (or a login, which requires a key);
// with it, they work.
describe('API authentication as seen by Companion', () => {
  it('rejects API calls when a username is set but no apikey is configured', async () => {
    const spx = await startServer({ general: { username: 'admin', password: 'x' } });
    try {
      // Recording starts before the request: a message sent before the
      // 401 answer would arrive before the response.
      const rec = spx.listener.record('SPXMessage2Controller');
      const res = await companionAction(spx.port, 'play');
      assert.equal(res.status, 401);
      assert.match(res.json?.error || '', /apikey is required/);
      assert.deepEqual(await rec.after(300), [], 'nothing reached the controller');
    } finally {
      await spx.stop();
    }
  });

  it('rejects API calls without the key when an apikey is configured', async () => {
    const spx = await startServer({ general: { apikey: 'secret' } });
    try {
      const res = await companionAction(spx.port, 'play');
      assert.match(res.json?.error || '', /apikey missing/);
    } finally {
      await spx.stop();
    }
  });

  it('accepts API calls with the module API key setting (login and key configured)', async () => {
    const spx = await startServer({ general: { username: 'admin', password: 'x', apikey: 'secret' } });
    try {
      const msg = spx.listener.next('SPXMessage2Controller', (d) => d.APIcmd === 'ItemPlay');
      const res = await companionAction(spx.port, 'play', {}, { apikey: 'secret' });
      assert.equal(res.status, 200);
      await msg;
      const denied = await companionAction(spx.port, 'play', {}, { apikey: 'wrong' });
      assert.equal(denied.status, 401);
    } finally {
      await spx.stop();
    }
  });
});
