// CasparCG server management (routes/routes-casparcg.js): what SPX does
// with CasparCG's replies and socket errors, /CCG/disable, /CCG/system and
// /CCG/requestInfo.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, waitFor } = require('./helpers/spx-server');

const PROJECT = 'MyFirstProject';
const RUNDOWN = 'MyFirstRundown';
const ITEM = '1773083297691'; // INFO_LEFT on OVERLAY 1-4, web layer 4
const TEMPLATE = '/softpix/html/Template_Pack_1.4.0/INFO_LEFT.html';
const GREEN = '#00CC00';
const RED = '#CC0000';

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isStatus = (m) => m.spxcmd === 'updateStatusText';
const isIndicator = (m) => m.spxcmd === 'updateServerIndicator';

describe('CasparCG replies and connection errors', () => {
  let spx;
  before(async () => {
    spx = await startServer({ casparcg: true });
  });
  after(async () => {
    await spx?.stop();
  });

  const statuses = (messages) => messages.filter(isStatus).map((m) => m.status);

  it('an error reply to a playout command shows "Error in comms" in the controller', async () => {
    spx.casparcg.respond((line, socket) => {
      if (line.startsWith('CG 1-4 ADD')) socket.write('404 CG ADD FAILED\r\n');
    });
    try {
      const file = path.join(spx.dir, 'DATAROOT', PROJECT, 'data', RUNDOWN + '.json');
      const status = spx.listener.next('SPXMessage2Client', isStatus);
      const res = await post(`${spx.baseUrl}/gc/playout`, { datafile: file, epoch: ITEM, command: 'play' });
      assert.equal(res.status, 200);
      assert.equal((await status).status, 'Error in comms with OVERLAY.');
    } finally {
      spx.casparcg.respond(null);
    }
  });

  it('a 5xx reply shows "<server> failed."', async () => {
    const status = spx.listener.next('SPXMessage2Client', isStatus);
    spx.casparcg.send('501 CG FAILED\r\n');
    assert.equal((await status).status, 'OVERLAY failed.');
  });

  it('a 2xx reply sets the indicator green and shows no error', async () => {
    const sent = spx.listener.record('SPXMessage2Client');
    const indicator = spx.listener.next('SPXMessage2Client', isIndicator);
    spx.casparcg.send('202 PLAY OK\r\n');
    assert.deepEqual(await indicator, { spxcmd: 'updateServerIndicator', indicator: 'indicator0', color: GREEN });
    assert.deepEqual(statuses(await sent.after(300)), []);
  });

  it('reads a reply split across TCP chunks once, as a whole', async () => {
    const sent = spx.listener.record('SPXMessage2Client');
    spx.casparcg.send('40');
    await sleep(200); // separate reads in SPX
    spx.casparcg.send('4 CG ADD FAILED\r\n');
    await waitFor(() => statuses(sent.messages()).length > 0, 'a status message');
    assert.deepEqual(statuses(await sent.after(300)), ['Error in comms with OVERLAY.']);
  });

  it('reads every reply in a chunk', async () => {
    const sent = spx.listener.record('SPXMessage2Client');
    spx.casparcg.send('202 PLAY OK\r\n200 INFO OK\r\n1 720p5000 PLAYING\r\n\r\n404 CG FAILED\r\n501 PLAY FAILED\r\n');
    await waitFor(() => statuses(sent.messages()).length >= 2, 'two status messages');
    assert.deepEqual(statuses(await sent.after(300)), ['Error in comms with OVERLAY.', 'OVERLAY failed.']);
  });

  it('a socket error turns the indicator red and shows it; SPX then reconnects', async () => {
    const error = spx.listener.next('SPXMessage2Client', (m) => isStatus(m) && /error/.test(m.status));
    const red = spx.listener.next('SPXMessage2Client', (m) => isIndicator(m) && m.color === RED);
    const reconnected = spx.listener.next('SPXMessage2Client', (m) => isStatus(m) && /established/.test(m.status), 10000);
    await spx.casparcg.resetConnections();
    assert.equal((await error).status, 'Communication error with OVERLAY.');
    assert.equal((await red).indicator, 'indicator0');
    assert.equal((await reconnected).status, 'Communication established with OVERLAY.');
    await spx.casparcg.connected();
  });
});

describe('/CCG/system', () => {
  let spx;
  before(async () => {
    spx = await startServer({ casparcg: true });
  });
  after(async () => {
    await spx?.stop();
  });

  const system = (data) => fetch(`${spx.baseUrl}/CCG/system/${encodeURIComponent(JSON.stringify(data))}`);

  // The indicator message that follows CHECKCONNECTIONS' status message.
  const checkConnections = async () => {
    const sent = spx.listener.record('SPXMessage2Client');
    const res = await system({ command: 'CHECKCONNECTIONS' });
    assert.equal(res.status, 200);
    return waitFor(() => {
      const messages = sent.messages();
      const start = messages.findIndex((m) => isStatus(m) && m.status === 'Checking server connections...');
      return start >= 0 && messages.slice(start).find(isIndicator);
    }, 'the indicator after the connection check');
  };

  it('answers 400 for invalid JSON', async () => {
    const res = await fetch(`${spx.baseUrl}/CCG/system/${encodeURIComponent('{command:')}`);
    assert.equal(res.status, 400);
    assert.match(await res.text(), /Invalid JSON/);
  });

  it('CHECKCONNECTIONS sets the indicator of a connected server green', async () => {
    assert.deepEqual(await checkConnections(), { spxcmd: 'updateServerIndicator', indicator: 'indicator0', color: GREEN });
  });

  it('CHECKCONNECTIONS sets the indicator red while CasparCG is down', async () => {
    const closed = spx.listener.next('SPXMessage2Client', (m) => isStatus(m) && /closed/.test(m.status));
    await spx.casparcg.close(); // stops listening too (last test of this server)
    await closed;
    assert.deepEqual(await checkConnections(), { spxcmd: 'updateServerIndicator', indicator: 'indicator0', color: RED });
  });
});

describe('/CCG/system open-folder commands', () => {
  it('are refused when disableOpenFolderCommand is set', async () => {
    const spx = await startServer({ general: { disableOpenFolderCommand: true } });
    try {
      for (const command of ['DATAFOLDER', 'TEMPLATEFOLDER']) {
        const res = await fetch(`${spx.baseUrl}/CCG/system/${encodeURIComponent(JSON.stringify({ command }))}`);
        assert.equal(res.status, 200);
      }
      await waitFor(() => spx.output().match(/Open folder commands are disabled/g)?.length === 2, 'two refusals in the log');
      await sleep(300); // an opener that was started would log its failure (none installed) by now
      assert.doesNotMatch(spx.output(), /Could not open/);
    } finally {
      await spx.stop();
    }
  });
});

describe('/CCG/requestInfo', () => {
  let spx;
  before(async () => {
    spx = await startServer({ casparcg: true });
  });
  after(async () => {
    await spx?.stop();
  });
  const request = (command) =>
    fetch(`${spx.baseUrl}/CCG/requestInfo?server=overlay&command=${encodeURIComponent(command)}`, { signal: AbortSignal.timeout(8000) });

  it("answers with CasparCG's reply, sent on a separate connection", async () => {
    const reply = '201 VERSION OK\r\n2.3.3.0 Stable\r\n';
    let replied;
    spx.casparcg.respond((line, socket) => {
      if (line === 'VERSION') {
        replied = socket;
        socket.write(reply);
      }
    });
    const [playoutConnection] = spx.casparcg.sockets;
    try {
      const res = await request('VERSION');
      assert.equal(res.status, 200);
      assert.equal(await res.text(), reply);
      assert.notEqual(replied, playoutConnection, 'not sent on the playout connection');
      await waitFor(() => spx.casparcg.sockets.size === 1, 'the request connection to close');
      assert.ok(spx.casparcg.sockets.has(playoutConnection));
    } finally {
      spx.casparcg.respond(null);
    }
  });

  it('sends a command with line breaks as one line', async () => {
    const start = spx.casparcg.commands.length;
    spx.casparcg.respond((line, socket) => socket.write('400 ERROR\r\n'));
    try {
      const res = await request('INFO\r\nCLEAR 1');
      assert.equal(res.status, 200);
      assert.deepEqual(spx.casparcg.commands.slice(start), ['INFO  CLEAR 1']);
    } finally {
      spx.casparcg.respond(null);
    }
  });

  it('answers 502 when CasparCG resets the connection', async () => {
    spx.casparcg.respond((line, socket) => line === 'INFO' && socket.resetAndDestroy());
    try {
      const res = await request('INFO');
      assert.equal(res.status, 502);
      assert.match(await res.text(), /^CasparCG \[OVERLAY\] error: /);
    } finally {
      spx.casparcg.respond(null);
    }
  });

  it('answers 502 when CasparCG closes the connection without a reply', async () => {
    spx.casparcg.respond((line, socket) => line === 'INFO' && socket.end());
    try {
      const res = await request('INFO');
      assert.equal(res.status, 502);
    } finally {
      spx.casparcg.respond(null);
    }
  });

  it('answers 504 when CasparCG does not reply within 5 s', async () => {
    const res = await request('INFO');
    assert.equal(res.status, 504);
    assert.match(await res.text(), /No reply from CasparCG \[OVERLAY\]/);
  });
});

describe('/CCG/disable', () => {
  let spx;
  let file;
  before(async () => {
    spx = await startServer({ casparcg: true });
    file = path.join(spx.dir, 'DATAROOT', PROJECT, 'data', RUNDOWN + '.json');
  });
  after(async () => {
    await spx?.stop();
  });

  const configured = () => JSON.parse(fs.readFileSync(path.join(spx.dir, 'config.json'), 'utf8')).casparcg.servers[0];
  const disable = async (disabled) => {
    const res = await post(`${spx.baseUrl}/CCG/disable`, { server: 'OVERLAY', disabled });
    assert.equal(res.status, 200);
  };

  // Plays ITEM (web layer 4, OVERLAY 1-4) and resolves with the CasparCG
  // commands it sent (the web renderer message shows the playout ran).
  const playItem = async (body = { datafile: file, epoch: ITEM, command: 'play' }) => {
    const start = spx.casparcg.commands.length;
    const web = spx.listener.next('SPXMessage2Client', (m) => m.spxcmd === 'playTemplate' && m.webplayout === '4');
    const res = await post(`${spx.baseUrl}/gc/playout`, body);
    assert.equal(res.status, 200);
    await web;
    await sleep(300);
    return spx.casparcg.commands.slice(start);
  };

  it('saves the state to config.json; playout skips a disabled server and uses it again when enabled', async () => {
    assert.equal(configured().disabled, undefined);
    await disable(true);
    assert.equal(configured().disabled, true);
    assert.deepEqual(await playItem(), []);

    await disable(false);
    assert.equal(configured().disabled, false);
    const commands = await playItem();
    assert.equal(commands.length, 1);
    assert.match(commands[0], /^CG 1-4 ADD /);
  });

  it('skips a disabled server also when the playout names it in other case', async () => {
    await disable(true);
    try {
      const body = { prepopulated: 'true', command: 'play', relpath: TEMPLATE, playserver: 'overlay', playchannel: '1', playlayer: '4', webplayout: '4', fields: [] };
      assert.deepEqual(await playItem(body), []);
    } finally {
      await disable(false);
    }
  });
});
