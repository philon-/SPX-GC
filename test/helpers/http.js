// Test helper: requests to the test server. Each one gives up after
// `timeout` ms, so a request the server never answers fails its test
// instead of hanging the whole run.

const TIMEOUT = 10000;

// fetch() with a timeout; `options` are fetch options (an own `signal` wins).
function request(url, { timeout = TIMEOUT, ...options } = {}) {
  return fetch(url, { signal: AbortSignal.timeout(timeout), ...options });
}

// POSTs `body` as JSON. Extra `headers` are added to the JSON content type.
function post(url, body, { headers = {}, ...options } = {}) {
  return request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    ...options,
  });
}

// POSTs `fields` the way an HTML form does. Redirects are not followed, so
// the test sees the 302 and where it points.
function postForm(url, fields, options = {}) {
  return request(url, { method: 'POST', redirect: 'manual', body: new URLSearchParams(fields), ...options });
}

module.exports = { request, post, postForm, TIMEOUT };
