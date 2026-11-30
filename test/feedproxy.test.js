// /api/v1/feedproxy: templates (e.g. TICKER_RSS) fetch feeds from other
// servers through SPX. Pinned here: what passes through, the error
// answers, and who may use it from a browser.
//
// It fetches any URL the SPX machine can reach and returns the answer, so a
// page on another site must not be able to use it through the operator's
// browser (it could read intranet or localhost services). It follows the
// normal cross-site rule: same-origin pages (templates served by SPX call it
// with a relative URL), non-browser clients, allowedOrigins, or a valid key.
// Same-origin pages and non-browser clients need no login or key (renderers
// have neither).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { startServer } = require('./helpers/spx-server');
const { scryptHash } = require('./helpers/auth');

const EVIL = 'http://evil.example';
const RSS = '<?xml version="1.0"?><rss version="2.0"><channel><title>auth feed</title></channel></rss>';

// A feed server that records what it gets.
function startFeedServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (req.url.startsWith('/feed.json')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ items: ['a', 'b'] }));
      }
      if (req.url === '/feed.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('plain text');
      }
      if (req.url === '/feed.xml') {
        res.writeHead(200, { 'Content-Type': 'text/xml' });
        return res.end(RSS);
      }
      if (req.url === '/echo' && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ got: JSON.parse(body) }));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not here' }));
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      })
    )
  );
}

// A port nothing listens on.
function closedPort() {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const timeout = () => AbortSignal.timeout(10000);
const getProxy = (spx, url, extra = '', headers = {}) =>
  fetch(`${spx.baseUrl}/api/v1/feedproxy?url=${encodeURIComponent(url)}${extra}`, { headers, signal: timeout() });
const postProxy = (spx, body, headers = {}) =>
  fetch(`${spx.baseUrl}/api/v1/feedproxy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: timeout(),
  });

describe('feedproxy', () => {
  let spx;
  let feed;
  before(async () => {
    feed = await startFeedServer();
    spx = await startServer({ general: { allowedOrigins: ['http://panel.example'] } });
  });
  after(async () => {
    await spx?.stop();
    await feed?.close();
  });

  it('GET passes the body through as JSON', async () => {
    const res = await getProxy(spx, `${feed.url}/feed.json?x=1`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.deepEqual(await res.json(), { items: ['a', 'b'] });
    assert.equal(feed.requests.at(-1).url, '/feed.json?x=1');
    // The answer is labelled JSON whatever type the feed server sends.
    const text = await getProxy(spx, `${feed.url}/feed.txt`);
    assert.match(text.headers.get('content-type'), /^application\/json/);
    assert.equal(await text.text(), 'plain text');
  });

  it('GET with format=xml answers as RSS', async () => {
    const res = await getProxy(spx, `${feed.url}/feed.xml`, '&format=xml');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^application\/rss\+xml/);
    assert.equal(await res.text(), RSS);
  });

  it('POST with postBody forwards a POST and passes the answer and status through', async () => {
    const res = await postProxy(spx, {
      url: `${feed.url}/echo`,
      headers: { 'Content-Type': 'application/json', 'X-Feed-Token': 't1' },
      postBody: JSON.stringify({ q: 'news' }),
    });
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { got: { q: 'news' } });
    const sent = feed.requests.at(-1);
    assert.equal(sent.method, 'POST');
    assert.equal(sent.headers['x-feed-token'], 't1');
  });

  it('POST without postBody forwards a GET with the given headers', async () => {
    const res = await postProxy(spx, { url: `${feed.url}/feed.json`, headers: { 'X-Feed-Token': 't2' } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { items: ['a', 'b'] });
    const sent = feed.requests.at(-1);
    assert.equal(sent.method, 'GET');
    assert.equal(sent.headers['x-feed-token'], 't2');
  });

  it('passes the feed server error status through', async () => {
    assert.equal((await postProxy(spx, { url: `${feed.url}/missing`, headers: {} })).status, 404);
    const post = await postProxy(spx, { url: `${feed.url}/missing`, headers: {}, postBody: '{}' });
    assert.equal(post.status, 404);
    assert.match((await post.json()).error, /404/);
  });

  it('answers 500 with JSON when the feed server cannot be reached', async () => {
    const url = `http://127.0.0.1:${await closedPort()}/feed.json`;
    for (const res of [
      await getProxy(spx, url),
      await postProxy(spx, { url, headers: {} }),
      await postProxy(spx, { url, headers: {}, postBody: '{}' }),
    ]) {
      assert.equal(res.status, 500);
      assert.match(res.headers.get('content-type'), /^application\/json/);
      assert.ok(await res.json());
    }
  });

  it('refuses pages of other sites, and does not let them read the answer', async () => {
    const before = feed.requests.length;
    const get = await getProxy(spx, `${feed.url}/feed.json`, '', { Origin: EVIL });
    assert.equal(get.status, 403);
    assert.equal(get.headers.get('access-control-allow-origin'), null);
    const bySecFetch = await getProxy(spx, `${feed.url}/feed.json`, '', { 'Sec-Fetch-Site': 'cross-site' });
    assert.equal(bySecFetch.status, 403);
    const post = await postProxy(spx, { url: `${feed.url}/feed.json`, headers: {} }, { Origin: EVIL });
    assert.equal(post.status, 403);
    assert.equal(feed.requests.length, before, 'nothing was fetched');
  });

  it('works for the SPX page itself and allowed origins', async () => {
    const same = await getProxy(spx, `${feed.url}/feed.json`, '', { Origin: spx.baseUrl });
    assert.equal(same.status, 200);
    const panel = await getProxy(spx, `${feed.url}/feed.json`, '', { Origin: 'http://panel.example' });
    assert.equal(panel.status, 200);
    assert.equal(panel.headers.get('access-control-allow-origin'), 'http://panel.example');
  });
});

// Templates in OBS or CasparCG call feedproxy without a login session or
// API key, so pages that SPX serves itself (same origin, or no Origin) may
// use it without them. Other sites follow the API rules: an allowed origin
// needs the key when one is set; any other origin is refused.
describe('feedproxy with login and an API key configured', () => {
  let feed;
  let spx;
  before(async () => {
    feed = await startFeedServer();
    spx = await startServer({
      general: { username: 'admin', password: scryptHash('pw'), apikey: 'secret', allowedOrigins: ['http://panel.example'] },
    });
  });
  after(async () => {
    await spx?.stop();
    await feed?.close();
  });

  it('works for templates in renderers, which have no session or key', async () => {
    const before = feed.requests.length;
    assert.equal((await getProxy(spx, `${feed.url}/feed.json`)).status, 200, 'OBS / CasparCG (no Origin)');
    const post = await postProxy(spx, { url: `${feed.url}/feed.json`, headers: {} }, { Origin: spx.baseUrl });
    assert.equal(post.status, 200, 'a page served by SPX');
    assert.equal(feed.requests.length, before + 2);
  });

  it('an allowed other site needs the key; other sites are refused', async () => {
    const before = feed.requests.length;
    const panel = { Origin: 'http://panel.example' };
    assert.equal((await getProxy(spx, `${feed.url}/feed.json`, '', panel)).status, 401);
    assert.equal((await getProxy(spx, `${feed.url}/feed.json`, '', { Origin: EVIL })).status, 403);
    assert.equal(feed.requests.length, before, 'nothing was fetched');
    assert.equal((await getProxy(spx, `${feed.url}/feed.json`, '&apikey=secret', panel)).status, 200);
  });
});
