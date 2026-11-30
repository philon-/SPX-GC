// Test helper: login, password hashes, route enumeration and socket clients
// shared by the auth, socket and config tests.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { io } = require('socket.io-client');

const ROOT = path.resolve(__dirname, '..', '..');

// Password hash as stored in config.json (see spx.hash).
function scryptHash(password) {
  const salt = crypto.randomBytes(16);
  return 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync(password, salt, 32).toString('hex');
}

// Logs in through the login form, optionally sending an existing cookie.
// Returns the response and the session cookie it sets ('' when none).
async function login(spx, username, password, cookie) {
  const res = await fetch(`${spx.baseUrl}/`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookie ? { Cookie: cookie } : {}) },
    body: new URLSearchParams({ username, password }),
  });
  return { res, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}

const readConfig = (spx) => JSON.parse(fs.readFileSync(path.join(spx.dir, 'config.json'), 'utf8'));

// Routes defined in routes/<file> whose middleware list contains
// `middleware` (source text, e.g. "spxAuth.CheckLogin" or "api"), as
// [{ method, path }]. Read from the source so a new route is covered
// without editing the test.
function routesWith(file, middleware) {
  const src = fs.readFileSync(path.join(ROOT, 'routes', file), 'utf8');
  const mw = middleware.replace(/[.$]/g, '\\$&');
  const re = new RegExp(String.raw`router\.(get|post|put|delete|patch)\(\s*'([^']+)'\s*,\s*${mw}\s*,`, 'g');
  return [...src.matchAll(re)].map((m) => ({ method: m[1].toUpperCase(), path: m[2] }));
}

// All routes of a router file (any middleware).
function allRoutes(file) {
  const src = fs.readFileSync(path.join(ROOT, 'routes', file), 'utf8');
  return [...src.matchAll(/router\.(get|post|put|delete|patch)\(\s*'([^']+)'/g)].map((m) => ({
    method: m[1].toUpperCase(),
    path: m[2],
  }));
}

function countInSource(file, text) {
  return fs.readFileSync(path.join(ROOT, 'routes', file), 'utf8').split(text).length - 1;
}

// Opens a socket.io connection; resolves once connected.
function openSocket(baseUrl, headers = {}) {
  const socket = io(baseUrl, { transports: ['websocket'], reconnection: false, extraHeaders: headers });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

// Records what a socket receives.
function recordSocket(socket, events = ['SPXMessage2Client', 'SPXMessage2Controller']) {
  const received = [];
  for (const event of events) socket.on(event, (data) => received.push({ event, data }));
  return received;
}

module.exports = { ROOT, scryptHash, login, readConfig, routesWith, allRoutes, countInSource, openSocket, recordSocket };
