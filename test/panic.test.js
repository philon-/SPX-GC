// Panic and "clear all layers": GET /api/v1/panic (API, Companion) and
// POST /gc/clearPlayouts (controller menu, all servers or one server).
// Both clear the web renderers, turn the controllers' on-air lights off and
// send CLEAR to CasparCG channels 1-8 (of every server that is not switched
// off in SPX, or of the one named server).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { startServer, waitFor } = require('./helpers/spx-server');

const PROJECT = 'MyFirstProject';
const RUNDOWN = 'MyFirstRundown';
const ITEMS = ['1773083297691', '1773083297693']; // INFO_LEFT 1-4, NAME_LEFT 1-3
const CHANNELS = ['CLEAR 1', 'CLEAR 2', 'CLEAR 3', 'CLEAR 4', 'CLEAR 5', 'CLEAR 6', 'CLEAR 7', 'CLEAR 8'];

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// Resolves with the CasparCG command lines received from now until `last`
// arrives.
const ccgCommandsUntil = (spx, last) => {
  const start = spx.casparcg.commands.length;
  return spx.casparcg.next((l) => l === last).then(() => spx.casparcg.commands.slice(start));
};

// A GET with a JSON body (fetch cannot send one).
const getWithBody = (url, body) =>
  new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(url, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      timeout: 3000,
    });
    req.on('timeout', () => req.destroy(new Error('no answer')));
    req.on('error', reject);
    req.on('response', (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.end(payload);
  });

// The CasparCG lines received during `ms` from now.
const ccgCommandsDuring = async (spx, ms) => {
  const start = spx.casparcg.commands.length;
  await new Promise((r) => setTimeout(r, ms));
  return spx.casparcg.commands.slice(start);
};

const setDisabled = async (spx, disabled) => {
  const res = await post(`${spx.baseUrl}/CCG/disable`, { server: 'OVERLAY', disabled });
  assert.equal(res.status, 200);
};

describe('GET /api/v1/panic', () => {
  let spx;
  before(async () => {
    spx = await startServer({ casparcg: true });
  });
  after(async () => {
    await spx?.stop();
  });

  it('clears the renderers, stops the controllers and CLEARs CasparCG channels 1-8', async () => {
    const client = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'clearAllLayers');
    const controller = spx.listener.next('SPXMessage2Controller', (d) => d.APIcmd === 'RundownAllStatesToStopped');
    const ccg = ccgCommandsUntil(spx, 'CLEAR 8');
    const res = await fetch(`${spx.baseUrl}/api/v1/panic`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).message, 'OK');
    await client;
    await controller;
    assert.deepEqual(await ccg, CHANNELS);
  });

  it('clears every server even when the request names an unknown one', async () => {
    // Panic takes no parameters: a server in a (GET) body used to reach
    // clearChannelsFromGCServer, which threw for an unknown name, and the
    // request never got an answer.
    const ccg = ccgCommandsUntil(spx, 'CLEAR 8');
    const res = await getWithBody(`${spx.baseUrl}/api/v1/panic`, { server: 'NOPE' });
    assert.equal(res.status, 200);
    assert.deepEqual(await ccg, CHANNELS);
  });

  it('works while the config lists a server SPX has no connection to yet', async () => {
    // Servers added to the config are connected at the next start, but
    // /CCG/disable reloads the config into memory right away.
    const configFile = path.join(spx.dir, 'config.json');
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    config.casparcg.servers.push({ name: 'ADDED', host: '127.0.0.1', port: 1 });
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
    assert.equal((await post(`${spx.baseUrl}/CCG/disable`, { server: 'OVERLAY', disabled: false })).status, 200);

    const ccg = ccgCommandsUntil(spx, 'CLEAR 8');
    const res = await fetch(`${spx.baseUrl}/api/v1/panic`, { signal: AbortSignal.timeout(3000) });
    assert.equal(res.status, 200);
    assert.deepEqual(await ccg, CHANNELS);
  });

  it('skips CasparCG servers that are switched off in SPX', async () => {
    // A disabled server is outside SPX's control: panic must not wipe
    // what is on air there. The web renderers are still cleared.
    await setDisabled(spx, true);
    try {
      const client = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'clearAllLayers');
      const during = ccgCommandsDuring(spx, 500);
      assert.equal((await fetch(`${spx.baseUrl}/api/v1/panic`)).status, 200);
      await client;
      assert.deepEqual(await during, []);
    } finally {
      await setDisabled(spx, false);
    }
    const ccg = ccgCommandsUntil(spx, 'CLEAR 8');
    assert.equal((await fetch(`${spx.baseUrl}/api/v1/panic`)).status, 200);
    assert.deepEqual(await ccg, CHANNELS, 'cleared again once enabled');
  });
});

describe('POST /gc/clearPlayouts', () => {
  let spx;
  let file;
  before(async () => {
    spx = await startServer({ casparcg: true });
    file = path.join(spx.dir, 'DATAROOT', PROJECT, 'data', RUNDOWN + '.json');
    // Open in a controller, so the rundown is in memory and "open".
    assert.equal((await fetch(`${spx.baseUrl}/gc/${PROJECT}/${RUNDOWN}`)).status, 200);
  });
  after(async () => {
    await spx?.stop();
  });

  const memoryOnair = async () => {
    const rundown = await (await fetch(`${spx.baseUrl}/api/v1/rundown/get`)).json();
    return rundown.templates.filter((t) => t.onair === 'true').map((t) => t.itemID);
  };
  const fileOnair = () =>
    spx.readRundown(PROJECT, RUNDOWN).templates.filter((t) => t.onair === 'true').map((t) => t.itemID);

  it('sets every item of the rundown off air, in memory and in the file', async () => {
    for (const epoch of ITEMS) {
      const res = await post(`${spx.baseUrl}/gc/playout`, { datafile: file, epoch, command: 'play' });
      assert.equal(res.status, 200);
    }
    assert.deepEqual((await memoryOnair()).sort(), ITEMS);
    assert.deepEqual(fileOnair().sort(), ITEMS);

    const client = spx.listener.next('SPXMessage2Client', (d) => d.spxcmd === 'clearAllLayers');
    const controller = spx.listener.next('SPXMessage2Controller', (d) => d.APIcmd === 'RundownAllStatesToStopped');
    const ccg = ccgCommandsUntil(spx, 'CLEAR 8');
    const res = await post(`${spx.baseUrl}/gc/clearPlayouts`, { server: '', datafile: file });
    assert.equal(res.status, 200);
    await client;
    await controller;
    assert.deepEqual(await ccg, CHANNELS);
    await waitFor(async () => (await memoryOnair()).length === 0, 'items off air in memory');
    await waitFor(() => fileOnair().length === 0, 'items off air in the file');
  });

  it('clears one named server (name matched case-insensitively)', async () => {
    const ccg = ccgCommandsUntil(spx, 'CLEAR 8');
    const res = await post(`${spx.baseUrl}/gc/clearPlayouts`, { server: 'overlay' });
    assert.equal(res.status, 200);
    assert.deepEqual(await ccg, CHANNELS);
  });

  it('clear all skips a switched-off server; naming it still clears it', async () => {
    await setDisabled(spx, true);
    try {
      const during = ccgCommandsDuring(spx, 500);
      assert.equal((await post(`${spx.baseUrl}/gc/clearPlayouts`, { server: '' })).status, 200);
      assert.deepEqual(await during, []);
      // Clearing that server by name is the operator's explicit choice.
      const ccg = ccgCommandsUntil(spx, 'CLEAR 8');
      assert.equal((await post(`${spx.baseUrl}/gc/clearPlayouts`, { server: 'OVERLAY' })).status, 200);
      assert.deepEqual(await ccg, CHANNELS);
    } finally {
      await setDisabled(spx, false);
    }
  });

  it('answers 404 for an unknown server, clears nothing, and keeps working', async () => {
    const sent = spx.listener.record('SPXMessage2Client');
    const before = spx.casparcg.commands.length;
    const res = await post(`${spx.baseUrl}/gc/clearPlayouts`, { server: 'NOPE' });
    assert.equal(res.status, 404);
    assert.match(await res.text(), /NOPE/);
    // Nothing is cleared for a request that cannot be done as asked.
    assert.deepEqual((await sent.after(300)).filter((m) => m.spxcmd === 'clearAllLayers'), []);
    assert.deepEqual(spx.casparcg.commands.slice(before), []);

    const ccg = ccgCommandsUntil(spx, 'CLEAR 8');
    assert.equal((await post(`${spx.baseUrl}/gc/clearPlayouts`, { server: 'OVERLAY' })).status, 200);
    assert.deepEqual(await ccg, CHANNELS);
  });
});
