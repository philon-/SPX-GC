// POST /gc/controlvideo plays, stops and fades out a video on a CasparCG
// layer. Its request fields go into an AMCP command line, so none of them
// may turn it into two commands.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/spx-server');
const { amcpTokens } = require('./helpers/amcp');

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('POST /gc/controlvideo', () => {
  let spx;
  before(async () => {
    spx = await startServer({ casparcg: true });
  });
  after(async () => {
    await spx?.stop();
  });

  const video = (body) =>
    post(`${spx.baseUrl}/gc/controlvideo`, { playserver: 'OVERLAY', playchannel: '1', playlayer: '10', relpathCCG: 'AMB', ...body });

  // Resolves with the command lines the request sent: all received from
  // the first one starting with `prefix` until 300 ms later.
  const linesOf = async (body, prefix) => {
    const start = spx.casparcg.commands.length;
    const first = spx.casparcg.next((l) => l.startsWith(prefix));
    const res = await video(body);
    assert.equal(res.status, 200, await res.text());
    await first;
    await new Promise((r) => setTimeout(r, 300));
    return spx.casparcg.commands.slice(start);
  };

  // Answers `status` and sends nothing to CasparCG.
  const refused = async (body, status) => {
    const start = spx.casparcg.commands.length;
    const res = await video(body);
    assert.equal(res.status, status, await res.text());
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(spx.casparcg.commands.slice(start), []);
  };

  it('plays a file whose name has spaces, with the play options as parameters', async () => {
    const lines = await linesOf({ command: 'play', relpathCCG: 'clips/my clip', playoptions: 'LOOP MIX 25' }, 'PLAY 1-10');
    assert.equal(lines.length, 1);
    assert.deepEqual(amcpTokens(lines[0]), ['PLAY', '1-10', 'clips/my clip', 'LOOP', 'MIX', '25']);
  });

  it('plays without play options (no "undefined" parameter)', async () => {
    const lines = await linesOf({ command: 'play', playlayer: '11' }, 'PLAY 1-11');
    assert.deepEqual(lines.map(amcpTokens), [['PLAY', '1-11', 'AMB']]);
  });

  it('stops and fades out the layer', async () => {
    assert.deepEqual(await linesOf({ command: 'stop', playlayer: '12' }, 'STOP 1-12'), ['STOP 1-12']);
    assert.deepEqual(await linesOf({ command: 'fadeout', playlayer: '12' }, 'PLAY 1-12'), ['PLAY 1-12 EMPTY MIX 13']);
  });

  it('a quote and a line break in the file name stay inside the one command', async () => {
    const file = 'AMB" LOOP\nCLEAR 1';
    const lines = await linesOf({ command: 'play', playlayer: '13', relpathCCG: file }, 'PLAY 1-13');
    assert.equal(lines.length, 1, JSON.stringify(lines));
    assert.doesNotMatch(lines[0], /[\r\n]/);
    assert.deepEqual(amcpTokens(lines[0]), ['PLAY', '1-13', file]);
  });

  it('refuses play options, a channel or a layer with a line break', async () => {
    await refused({ command: 'play', playoptions: 'LOOP\r\nCLEAR 1' }, 400);
    await refused({ command: 'play', playchannel: '1\r\nCLEAR 1' }, 400);
    await refused({ command: 'stop', playlayer: '10\r\nCLEAR 1' }, 400);
  });

  it('answers 404 for an unknown server and 400 for an unknown command', async () => {
    await refused({ command: 'play', playserver: 'NOPE' }, 404);
    await refused({ command: 'rewind' }, 400);
  });
});
