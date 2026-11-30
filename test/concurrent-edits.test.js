// Changes to the same profile or config file that arrive at the same time
// are all kept. Each one reads the file, changes it and writes it back;
// without the file lock (utils/file_lock.js) two of them read the same old
// contents and the later write drops the other's change.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/spx-server');
const { readConfig } = require('./helpers/auth');

const PROJECT = 'MyFirstProject';

describe('Changes at the same time', () => {
  let spx;
  let profileFile;
  before(async () => {
    spx = await startServer();
    profileFile = path.join(spx.dir, 'DATAROOT', PROJECT, 'profile.json');
  });
  after(async () => {
    await spx?.stop();
  });

  const postForm = (url, fields) =>
    fetch(url, { method: 'POST', redirect: 'manual', body: new URLSearchParams(fields), signal: AbortSignal.timeout(10000) });
  const postJson = (url, body) =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });

  it('to one project profile are all saved', async () => {
    const extras = () => (JSON.parse(fs.readFileSync(profileFile, 'utf8')).showExtras || {}).CustomControls || [];
    const before = extras().length;
    const N = 12;
    const answers = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        postForm(`${spx.baseUrl}/show/${PROJECT}/config`, {
          showFolder: PROJECT,
          command: 'addshowextra',
          ftype: ['button', 'togglebutton', 'selectbutton'][i % 3],
        }),
      ),
    );
    for (const res of answers) assert.equal(res.status, 302);
    assert.equal(extras().length, before + N);
  });

  it('to config.json are all saved, and the running config is the saved one', async () => {
    // Each setting changed from what it is now, so a lost change shows.
    const now = readConfig(spx).general;
    const changes = [
      ['autoplayLocalRenderer', !(now.autoplayLocalRenderer === true || now.autoplayLocalRenderer === 'true')],
      ['disableLocalRenderer', !(now.disableLocalRenderer === true || now.disableLocalRenderer === 'true')],
      ['renderer', now.renderer === 'popup' ? 'normal' : 'popup'],
    ];
    // Opening a rundown saves it as a recent one (config.general.recents),
    // also at the same time.
    const opened = ['MyFirstRundown', 'MySecondRundown'].filter((r) => fs.existsSync(path.join(spx.dir, 'DATAROOT', PROJECT, 'data', r + '.json')));
    assert.ok(opened.length >= 1, 'fixture rundowns');
    const answers = await Promise.all([
      ...changes.map(([key, val]) => postJson(`${spx.baseUrl}/gc/saveConfigChanges`, { key, val })),
      ...opened.map((r) => fetch(`${spx.baseUrl}/gc/${PROJECT}/${r}`, { signal: AbortSignal.timeout(10000) })),
    ]);
    for (const res of answers) assert.equal(res.status, 200);

    // Recents are saved after the controller page is answered.
    const deadline = Date.now() + 5000;
    while (opened.some((r) => !(readConfig(spx).general.recents || []).includes(`${PROJECT}/${r}`)) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const saved = readConfig(spx).general;
    for (const [key, val] of changes) assert.deepEqual(saved[key], val, key);
    for (const r of opened) assert.ok(saved.recents.includes(`${PROJECT}/${r}`), 'recent ' + r);

    // The controller page is made from the running config.
    const html = await (await fetch(`${spx.baseUrl}/gc/${PROJECT}/${opened[0]}`)).text();
    const autoplay = html.split('\n').find((l) => l.includes('let AutoPlayEnabled')).trim();
    assert.equal(autoplay, `let AutoPlayEnabled = ${changes[0][1]};`);
  });
});
