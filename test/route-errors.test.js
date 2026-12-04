// Errors in route handlers get an answer: routers from createRouter() pass
// errors of async handlers to errorHandler, which Express 4 does not do on
// its own (the request would hang). Also requests the body parser refuses.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('./helpers/spx-server');

const ROOT = path.join(__dirname, '..');

describe('createRouter and errorHandler', () => {
  let server;
  let baseUrl;
  let logDir;
  before(async () => {
    // The logger reads its settings from the config when loaded.
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spx-route-errors-'));
    const { config, replaceConfig } = require('../utils/spx_config.js');
    if (!config.general) replaceConfig({ general: { loglevel: 'error', logfolder: logDir } });
    const express = require('express');
    const { createRouter, errorHandler } = require('../utils/spx_routes.js');

    const router = createRouter();
    const nested = createRouter();
    nested.get('/ok', (req, res) => res.send('nested ok'));
    router.use('/nested', nested);
    router.get('/async-throw', async () => {
      throw new Error('async boom');
    });
    router.get('/await-reject', async (req, res) => {
      await new Promise((resolve, reject) => setTimeout(() => reject(new Error('later boom')), 10));
      res.send('not reached');
    });
    router.get('/sync-throw', () => {
      throw new Error('sync boom');
    });
    router.get('/client-error', async () => {
      throw Object.assign(new Error('Bad thing.'), { status: 409, expose: true });
    });
    router.post('/after-answer', async (req, res) => {
      res.send('answered');
      throw new Error('too late');
    });
    router.get('/two-handlers', (req, res, next) => next(), async (req, res) => res.send('second ran'));
    router.get('/params/:name', async (req, res) => res.send('name ' + req.params.name));

    const app = express();
    app.use('/ui', router);
    app.use('/api/v1', router);
    app.use(errorHandler);
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = 'http://127.0.0.1:' + server.address().port;
  });
  after(() => {
    server?.close();
    fs.rmSync(logDir, { recursive: true, force: true });
  });

  const get = (p, opts = {}) => fetch(baseUrl + p, { signal: AbortSignal.timeout(3000), ...opts }); // a hang fails

  it('answers 500 with the error when an async handler throws', async () => {
    const res = await get('/ui/async-throw');
    assert.equal(res.status, 500);
    assert.match(res.headers.get('content-type'), /^text\/plain/);
    assert.equal(await res.text(), 'Server error in GET /ui/async-throw: async boom');
  });

  it('answers 500 when an awaited promise rejects later', async () => {
    const res = await get('/ui/await-reject');
    assert.equal(res.status, 500);
    assert.match(await res.text(), /later boom/);
  });

  it('answers 500 when a plain handler throws', async () => {
    const res = await get('/ui/sync-throw');
    assert.equal(res.status, 500);
    assert.match(await res.text(), /sync boom/);
  });

  it('answers JSON under /api/v1', async () => {
    const res = await get('/api/v1/async-throw');
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'Server error in GET /api/v1/async-throw: async boom' });
  });

  it('keeps the status and message of a client error', async () => {
    const ui = await get('/ui/client-error');
    assert.equal(ui.status, 409);
    assert.equal(await ui.text(), 'Bad thing.');
    const api = await get('/api/v1/client-error');
    assert.equal(api.status, 409);
    assert.deepEqual(await api.json(), { error: 'Bad thing.' });
  });

  it('leaves an answer that was already sent alone, and the server keeps serving', async () => {
    const res = await get('/ui/after-answer', { method: 'POST' });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'answered');
    assert.equal(await (await get('/ui/nested/ok')).text(), 'nested ok');
  });

  it('keeps nested routers, several handlers and route parameters working', async () => {
    assert.equal(await (await get('/ui/nested/ok')).text(), 'nested ok');
    assert.equal(await (await get('/ui/two-handlers')).text(), 'second ran');
    assert.equal(await (await get('/ui/params/abc')).text(), 'name abc');
  });
});

describe('Error answers of the SPX server', () => {
  let spx;
  before(async () => {
    spx = await startServer();
  });
  after(async () => {
    await spx?.stop();
  });

  const postRaw = (p, body) =>
    fetch(spx.baseUrl + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(4000),
    });

  it('answers invalid JSON with 400 and no stack trace: JSON on the API, text in the UI', async () => {
    const api = await postRaw('/api/v1/directplayout', '{"bad');
    assert.equal(api.status, 400);
    const body = await api.json();
    assert.match(body.error, /JSON/);
    assert.doesNotMatch(body.error, /node_modules|\n\s+at /);

    const ui = await postRaw('/gc/saveConfigChanges', '{"bad');
    assert.equal(ui.status, 400);
    assert.match(ui.headers.get('content-type'), /^text\/plain/);
    const text = await ui.text();
    assert.match(text, /JSON/);
    assert.doesNotMatch(text, /node_modules|\n\s+at |<html/i);
  });

  it('every route file makes its router with createRouter', () => {
    const files = fs.readdirSync(path.join(ROOT, 'routes')).filter((f) => f.endsWith('.js'));
    assert.ok(files.length >= 4);
    for (const file of files) {
      const src = fs.readFileSync(path.join(ROOT, 'routes', file), 'utf8');
      assert.doesNotMatch(src, /express\.Router\(/, file);
      assert.match(src, /createRouter\(\)/, file);
    }
  });

  it('the error handler is the last middleware of the app', () => {
    const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const uses = [...src.matchAll(/^app\.use\((.*)$/gm)].map((m) => m[1]);
    assert.match(uses[uses.length - 1], /errorHandler/);
  });
});
