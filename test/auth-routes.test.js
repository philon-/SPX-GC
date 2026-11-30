// Login and access checks on every protected route.
//
// The route lists are read from routes/*.js, so a route that is added with
// a check is covered without editing this file, and removing a check from
// any listed route fails a test.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/spx-server');
const { scryptHash, login, readConfig, routesWith, allRoutes, countInSource } = require('./helpers/auth');

const PROJECT = 'MyFirstProject';
const RUNDOWN = 'MyFirstRundown';

// Hash of every file under DATAROOT plus config.json: "did anything change?"
function snapshot(spx) {
  const out = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else out[path.relative(spx.dir, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(path.join(spx.dir, 'DATAROOT'));
  out['config.json'] = crypto.createHash('sha256').update(fs.readFileSync(path.join(spx.dir, 'config.json'))).digest('hex');
  return out;
}

function request(spx, method, url, { body, cookie, headers = {} } = {}) {
  return fetch(spx.baseUrl + url, {
    method,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body === undefined || method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
}

// Routes that are open on purpose. Every other route of the file is in the
// tables below, so a route added (or a check removed) without updating
// this list fails.
const PUBLIC_APP = new Set([
  'GET /templates/empty.html', // renderers and templates
  'GET /renderer/scalable',
  'GET /renderwindow/:type',
  'GET /login',
  'GET /logout',
  'POST /saveauthpolicy', // checks the first-run state itself
]); // GET /renderer is defined with an array of paths and not listed
const PUBLIC_API = new Set(['GET /', 'GET /logger/', 'POST /logger/', 'POST /readExcelData']); // template endpoints
// feedproxy: open to pages SPX serves (renderers have no session or key),
// see test/feedproxy.test.js.
const PUBLIC_API_V1 = new Set(['GET /', 'GET /version', 'GET /feedproxy', 'POST /feedproxy']);
const key = (r) => `${r.method} ${r.path}`;

describe('Routes behind spxAuth.CheckLogin', () => {
  const routes = allRoutes('routes-application.js').filter((r) => !PUBLIC_APP.has(key(r)));
  let spx;
  let rundownFile;
  let itemID;

  before(async () => {
    spx = await startServer({ general: { username: 'admin', password: scryptHash('pw'), apikey: 'secret' } });
    rundownFile = path.join(spx.dir, 'DATAROOT', PROJECT, 'data', RUNDOWN + '.json');
    itemID = spx.readRundown(PROJECT, RUNDOWN).templates[0].itemID;
    // The extra handlers need extras to work on.
    const profileFile = path.join(spx.dir, 'DATAROOT', PROJECT, 'profile.json');
    const profile = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
    profile.showExtras = {
      CustomControls: [
        { ftype: 'button', bgclass: 'bg_blue', text: 'A', fcall: 'a()', description: 'A' },
        { ftype: 'button', bgclass: 'bg_blue', text: 'B', fcall: 'b()', description: 'B' },
      ],
    };
    fs.writeFileSync(profileFile, JSON.stringify(profile, null, 2));
  });
  after(async () => {
    await spx?.stop();
  });

  // A request per route that changes something when it gets through (and,
  // when logged in, gets an answer). Bodies are functions: they read state
  // at request time. Routes not listed get the URL with the demo project and
  // rundown and an empty body.
  const REQUESTS = {
    'POST /config': () => {
      const config = readConfig(spx);
      config.general.greeting = 'changed by auth test';
      return { body: config };
    },
    'POST /show/:foldername/config/removeTemplate': () => ({ body: { showFolder: PROJECT, TemplIndex: 7 } }),
    'POST /show/:foldername/config/removeExtra': () => ({ body: { showFolder: PROJECT, ExtraIndex: 1 } }),
    'POST /show/:foldername/config/saveExtra': () => ({
      body: { showFolder: PROJECT, ExtraIndex: 0, extraData: { ftype: 'button', bgclass: 'bg_red', text: 'X', fcall: 'x()' } },
    }),
    'POST /show/:foldername/config/saveTemplate': () => {
      const profile = JSON.parse(fs.readFileSync(path.join(spx.dir, 'DATAROOT', PROJECT, 'profile.json'), 'utf8'));
      const template = profile.templates[0];
      return {
        body: {
          showFolder: PROJECT,
          TemplIndex: 0,
          templateData: { ...template, description: 'changed', DataFields: encodeURI(JSON.stringify(template.DataFields)) },
        },
      };
    },
    'POST /show/:foldername/config/saveGeneralSettings': () => ({ body: { showFolder: PROJECT, general: { background: 'x.png' } } }),
    'POST /show/:foldername/config': () => ({
      body: { command: 'addshowextra', showFolder: PROJECT, ftype: 'button' },
    }),
    'POST /shows/': () => ({ body: { foldername: 'AuthNewProject', format: 'spx' } }),
    'POST /show/:foldername': () => ({ body: { filebasename: 'AuthNewRundown' } }),
    'DELETE /show/:folder/:file': () => ({ url: `/show/${PROJECT}/AuthNewRundown` }),
    'DELETE /shows/:foldername': () => ({ url: '/shows/AuthNewProject' }),
    'POST /gc/:foldername/:filename/': () => ({
      body: { command: 'duplicateRundownItem', datafile: rundownFile, sourceEpoch: itemID, cloneEpoch: '42' },
    }),
    'POST /gc/playout': () => ({ body: { datafile: rundownFile, epoch: itemID, command: 'play' } }),
    'POST /gc/clearPlayouts': () => ({ body: { datafile: rundownFile } }),
    'POST /gc/sortTemplates': () => ({ body: { rundownfile: rundownFile, newTemplateOrderArr: [itemID] } }),
    'POST /gc/duplicateRundown': () => ({ body: { foldname: PROJECT, filename: 'MySecondRundown.json' } }),
    'POST /gc/renameRundown': () => ({ body: { foldnam: PROJECT, orgname: 'MySecondRundown.json', newname: 'AuthRenamed' } }),
    'POST /gc/saveConfigChanges': () => ({ body: { key: 'renderer', val: 'popup' } }),
    'POST /gc/saveItemChanges': () => ({
      body: { rundownfile: rundownFile, epoch: itemID, DataFields: [{ field: 'f0', value: 'changed by auth test' }] },
    }),
  };
  const requestFor = (route) => {
    const custom = REQUESTS[`${route.method} ${route.path}`]?.() || {};
    const url =
      custom.url ||
      route.path
        .replace(':foldername', PROJECT)
        .replace(':folder', PROJECT)
        .replace(':filename', RUNDOWN)
        .replace(':file', RUNDOWN)
        .replace('/:mode?', '');
    return { url, body: custom.body ?? {} };
  };

  it('every route of routes-application.js that is not public uses CheckLogin', () => {
    assert.deepEqual(routes.map(key), routesWith('routes-application.js', 'spxAuth.CheckLogin').map(key));
    assert.equal(routes.length, countInSource('routes-application.js', 'spxAuth.CheckLogin'));
    // A few that matter most, so a broken parser cannot pass with a short list.
    for (const key of ['POST /config', 'POST /gc/saveConfigChanges', 'DELETE /shows/:foldername', 'GET /gc/:foldername/:filename/:mode?']) {
      assert.ok(routes.some((r) => `${r.method} ${r.path}` === key), key);
    }
  });

  it('without a session, every one redirects to /login and changes nothing', async () => {
    const before = snapshot(spx);
    const toRenderers = spx.listener.record('SPXMessage2Client');
    const toControllers = spx.listener.record('SPXMessage2Controller');
    for (const route of routes) {
      const { url, body } = requestFor(route);
      const res = await request(spx, route.method, url, { body });
      assert.equal(res.status, 302, `${route.method} ${url}`);
      assert.equal(res.headers.get('location'), '/login', `${route.method} ${url}`);
    }
    // The GET /gc handler sends a message 500 ms after answering.
    await toRenderers.after(800);
    assert.deepEqual(snapshot(spx), before, 'no file changed');
    assert.deepEqual([...toRenderers.messages(), ...toControllers.messages()], [], 'nothing sent to socket clients');
  });

  it('with a logged-in session, none is refused', async () => {
    const { cookie } = await login(spx, 'admin', 'pw');
    assert.ok(cookie);
    for (const route of routes) {
      const { url, body } = requestFor(route);
      const res = await request(spx, route.method, url, { body, cookie });
      assert.notEqual(res.headers.get('location'), '/login', `${route.method} ${url} was refused`);
      assert.ok(![401, 403].includes(res.status), `${route.method} ${url}: ${res.status}`);
    }
    // And the requests did take effect (the session was not just ignored).
    assert.equal(readConfig(spx).general.greeting, 'changed by auth test');
    assert.equal(fs.existsSync(path.join(spx.dir, 'DATAROOT', 'AuthNewProject')), false, 'created, then deleted');
    assert.ok(fs.existsSync(path.join(spx.dir, 'DATAROOT', PROJECT, 'data', 'AuthRenamed.json')));
  });
});

describe('Routes behind requireUiAccess and requireApiAccess', () => {
  // /CCG is mounted behind requireUiAccess as a whole (server.js).
  const prefixed = (file, prefix, open) =>
    allRoutes(file)
      .filter((r) => !open.has(key(r)))
      .map((r) => ({ ...r, path: prefix + r.path }));
  const uiInV1 = new Set(routesWith('routes-api-v1.js', 'access.requireUiAccess').map((r) => '/api/v1' + r.path));
  const v1 = prefixed('routes-api-v1.js', '/api/v1', PUBLIC_API_V1);
  const ui = [...prefixed('routes-api.js', '/api', PUBLIC_API), ...v1.filter((r) => uiInV1.has(r.path))];
  const ccg = prefixed('routes-casparcg.js', '/CCG', new Set());
  const apiRoutes = v1.filter((r) => !uiInV1.has(r.path));
  const PARAMS = {
    ':id': '1773083297691',
    ':data': encodeURIComponent('{"command":"CHECKCONNECTIONS"}'),
    ':filebasename': 'authcheck',
    ':projectName': PROJECT,
    ':rundownName': 'AuthCheck',
  };
  const urlOf = (p) => p.replace(/:\w+/g, (m) => PARAMS[m] ?? 'x');

  it('every route that is not public has the check', () => {
    assert.deepEqual(apiRoutes.map((r) => r.path), routesWith('routes-api-v1.js', 'api').map((r) => '/api/v1' + r.path));
    assert.equal(uiInV1.size, countInSource('routes-api-v1.js', 'access.requireUiAccess,'));
    assert.deepEqual(
      ui.filter((r) => !uiInV1.has(r.path)).map((r) => r.path),
      routesWith('routes-api.js', 'ui').map((r) => '/api' + r.path)
    );
    assert.equal(ccg.length, countInSource('routes-casparcg.js', 'router.'));
    for (const p of ['/api/files', '/api/v1/changeItemID', '/CCG/system/:data', '/CCG/disable']) {
      assert.ok([...ui, ...ccg].some((r) => r.path === p), p);
    }
    for (const p of ['/api/v1/item/play', '/api/v1/panic', '/api/v1/rundown/load/']) {
      assert.ok(apiRoutes.some((r) => r.path === p), p);
    }
  });

  describe('with login and an API key configured', () => {
    let spx;
    before(async () => {
      spx = await startServer({
        general: { username: 'admin', password: scryptHash('pw'), apikey: 'secret', disableOpenFolderCommand: true },
      });
    });
    after(async () => {
      await spx?.stop();
    });

    it('answers 401 without a login or key, and does nothing', async () => {
      const before = snapshot(spx);
      const toRenderers = spx.listener.record('SPXMessage2Client');
      const toControllers = spx.listener.record('SPXMessage2Controller');
      for (const route of [...ui, ...ccg, ...apiRoutes]) {
        const url = urlOf(route.path);
        const res = await request(spx, route.method, url, { body: {} });
        assert.equal(res.status, 401, `${route.method} ${url}`);
      }
      await toRenderers.after(300);
      assert.deepEqual([...toRenderers.messages(), ...toControllers.messages()], [], 'nothing sent to socket clients');
      assert.deepEqual(snapshot(spx), before, 'no file changed');
    });

    it('lets the same requests through with the API key', async () => {
      for (const route of [...ui, ...ccg, ...apiRoutes]) {
        const url = urlOf(route.path);
        const res = await request(spx, route.method, url, { body: {}, headers: { 'X-API-Key': 'secret' } });
        assert.notEqual(res.status, 401, `${route.method} ${url}`);
      }
    });
  });

  it('with a username but no API key, the API refuses even a request without any key', async () => {
    const spx = await startServer({ general: { username: 'admin', password: scryptHash('pw'), apikey: '' } });
    try {
      const toControllers = spx.listener.record('SPXMessage2Controller');
      for (const route of [...apiRoutes, ...ui, ...ccg]) {
        const url = urlOf(route.path);
        const res = await request(spx, route.method, url, { body: {} });
        assert.equal(res.status, 401, `${route.method} ${url}`);
        if (apiRoutes.includes(route)) assert.match((await res.json()).error, /apikey is required/, url);
      }
      assert.deepEqual(await toControllers.after(300), [], 'nothing reached the controller');
    } finally {
      await spx.stop();
    }
  });
});

describe('Login session', () => {
  it('first run (username but no password) shows the auth policy page instead of any CheckLogin page', async () => {
    const spx = await startServer({ general: { username: 'admin', password: '' } });
    try {
      const page = await request(spx, 'GET', '/config');
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.match(html, /action="\/saveauthpolicy"/);
      assert.doesNotMatch(html, /<form name="config"/);

      const before = readConfig(spx);
      const config = readConfig(spx);
      config.general.username = '';
      const save = await request(spx, 'POST', '/config', { body: config });
      assert.match(await save.text(), /action="\/saveauthpolicy"/);
      assert.deepEqual(readConfig(spx), before, 'config unchanged');
    } finally {
      await spx.stop();
    }
  });

  it('gives a new session id on login, and the old id stays logged out', async () => {
    // Without login, SPX puts a "default" user in the session, so the
    // browser already has a session id before login is switched on.
    const spx = await startServer();
    try {
      const home = await request(spx, 'GET', '/');
      assert.equal(home.status, 200);
      const before = (home.headers.get('set-cookie') || '').split(';')[0];
      assert.ok(before, 'session cookie before login');

      const config = readConfig(spx);
      config.general.username = 'admin';
      config.general.password = scryptHash('pw');
      assert.equal((await request(spx, 'POST', '/config', { body: config, cookie: before })).status, 200);
      const refused = await request(spx, 'GET', '/config', { cookie: before });
      assert.equal(refused.headers.get('location'), '/login', 'login is on now');

      const { res, cookie: after } = await login(spx, 'admin', 'pw', before);
      assert.equal(res.headers.get('location'), '/');
      assert.ok(after, 'login sets a cookie');
      const sid = (cookie) => decodeURIComponent(cookie.split('=')[1]).split('.')[0];
      assert.notEqual(sid(after), sid(before), 'new session id');
      assert.equal((await request(spx, 'GET', '/config', { cookie: after })).status, 200);
      assert.equal((await request(spx, 'GET', '/config', { cookie: before })).headers.get('location'), '/login');
    } finally {
      await spx.stop();
    }
  });

  describe('with login on', () => {
    let spx;
    before(async () => {
      spx = await startServer({ general: { username: 'admin', password: scryptHash('pw'), apikey: 'secret' } });
    });
    after(async () => {
      await spx?.stop();
    });

    it('logout ends the session', async () => {
      const { cookie } = await login(spx, 'admin', 'pw');
      assert.equal((await request(spx, 'GET', '/config', { cookie })).status, 200);
      const out = await request(spx, 'GET', '/logout', { cookie });
      assert.equal(out.status, 302);
      assert.equal((await request(spx, 'GET', '/config', { cookie })).headers.get('location'), '/login');
      assert.equal((await request(spx, 'GET', '/api/files', { cookie })).status, 401);
    });

    it('a session stops working when its user is no longer the configured user', async () => {
      const { cookie } = await login(spx, 'admin', 'pw');
      const config = readConfig(spx);
      config.general.username = 'other';
      assert.equal((await request(spx, 'POST', '/config', { body: config, cookie })).status, 200);
      try {
        assert.equal((await request(spx, 'GET', '/config', { cookie })).headers.get('location'), '/login');
        assert.equal((await request(spx, 'GET', '/api/files', { cookie })).status, 401);
      } finally {
        // back to admin for the other tests
        const { cookie: other } = await login(spx, 'other', 'pw');
        config.general.username = 'admin';
        assert.equal((await request(spx, 'POST', '/config', { body: config, cookie: other })).status, 200);
      }
    });
  });
});

describe('Browser requests from another port of the same host', () => {
  let spx;
  before(async () => {
    spx = await startServer();
  });
  after(async () => {
    await spx?.stop();
  });

  it('are refused (Sec-Fetch-Site: same-site, or an Origin with another port)', async () => {
    const toControllers = spx.listener.record('SPXMessage2Controller');
    const bySecFetch = await request(spx, 'GET', '/api/v1/item/play', { headers: { 'Sec-Fetch-Site': 'same-site' } });
    assert.equal(bySecFetch.status, 403);
    const otherPort = `http://127.0.0.1:${spx.port === 65535 ? 1 : spx.port + 1}`;
    const byOrigin = await request(spx, 'GET', '/api/v1/item/play', { headers: { Origin: otherPort } });
    assert.equal(byOrigin.status, 403);
    assert.deepEqual(await toControllers.after(300), [], 'nothing reached the controller');
    // The same request from the SPX page itself works.
    const same = await request(spx, 'GET', '/api/v1/item/play', { headers: { 'Sec-Fetch-Site': 'same-origin' } });
    assert.equal(same.status, 200);
  });
});
