// Template data sent to CasparCG (CG ADD / CG UPDATE / CG INVOKE). Values
// reach playoutController unchanged from the controller's "update" (the
// operator's text, newlines included) and from other prepopulated
// /gc/playout calls, so each command must be one AMCP line that CasparCG
// reads back to exactly these values, in JSON and in XML data format.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { startServer } = require('./helpers/spx-server');

const TEMPLATE = '/softpix/html/Template_Pack_1.4.0/INFO_LEFT.html';

// Splits an AMCP command line into parameters as CasparCG does
// (AMCPProtocolStrategy tokenize): spaces separate parameters outside double
// quotes; a backslash escapes the next character: \\ -> \, \" -> ", \n ->
// newline, any other escaped character is dropped.
function amcpTokens(line) {
  const tokens = [];
  let current = '';
  let quoted = false;
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') {
      const next = line[++i];
      if (next === '\\' || next === '"') current += next;
      else if (next === 'n') current += '\n';
      started = true;
    } else if (c === '"') {
      quoted = !quoted;
      started = true;
    } else if (c === ' ' && !quoted) {
      if (started) tokens.push(current);
      current = '';
      started = false;
    } else {
      current += c;
      started = true;
    }
  }
  assert.equal(quoted, false, 'unterminated quoted parameter in ' + JSON.stringify(line));
  if (started) tokens.push(current);
  return tokens;
}

// Field values as CasparCG hands them to the template, from XML template data.
function xmlFields(xml) {
  const doc = new new JSDOM('').window.DOMParser().parseFromString(xml, 'text/xml');
  assert.equal(doc.getElementsByTagName('parsererror').length, 0, 'well-formed XML: ' + xml);
  assert.equal(doc.documentElement.tagName, 'templateData');
  const fields = {};
  for (const component of doc.getElementsByTagName('componentData')) {
    const data = component.getElementsByTagName('data')[0];
    assert.equal(data.getAttribute('id'), 'text');
    fields[component.getAttribute('id')] = data.getAttribute('value');
  }
  return fields;
}

const VALUES = {
  f0: 'He said "hi" & left <b>',
  f1: 'C:\\temp\\new folder\\',
  f2: 'line 1\nline 2\r\nline 3',
  f3: '100% sure, 50 %',
  f4: '',
};
const FIELDS = Object.entries(VALUES).map(([field, value]) => ({ field, value }));

describe('CasparCG template data', () => {
  let spx;
  before(async () => {
    spx = await startServer({ casparcg: true });
  });
  after(async () => {
    await spx?.stop();
  });

  const playout = (body) =>
    fetch(`${spx.baseUrl}/gc/playout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prepopulated: 'true', playserver: 'OVERLAY', playchannel: '1', webplayout: '-', relpath: TEMPLATE, ...body }),
    });

  // Sends the playout and resolves with the CasparCG command lines it
  // produced: everything received from the first line starting with
  // `prefix` until 300 ms later.
  const linesOf = async (body, prefix) => {
    const start = spx.casparcg.commands.length;
    const first = spx.casparcg.next((l) => l.startsWith(prefix));
    const res = await playout(body);
    assert.equal(res.status, 200, await res.text());
    await first;
    await new Promise((r) => setTimeout(r, 300));
    return spx.casparcg.commands.slice(start);
  };

  // The single command line, checked to be one whole AMCP line.
  const oneLine = (lines) => {
    assert.equal(lines.length, 1, 'exactly one AMCP command: ' + JSON.stringify(lines));
    assert.doesNotMatch(lines[0], /[\r\n]/, 'no line break inside the command');
    return lines[0];
  };

  it('JSON data: quotes, backslashes and line breaks survive as one command', async () => {
    const line = oneLine(await linesOf({ command: 'update', playlayer: '11', fields: FIELDS }, 'CG 1-11 UPDATE'));
    const tokens = amcpTokens(line);
    assert.deepEqual(tokens.slice(0, 4), ['CG', '1-11', 'UPDATE', '1']);
    assert.equal(tokens.length, 5);
    assert.deepEqual(JSON.parse(tokens[4]), VALUES);
  });

  it('JSON data on play (CG ADD) keeps the field order', async () => {
    const line = oneLine(await linesOf({ command: 'play', playlayer: '12', fields: FIELDS }, 'CG 1-12 ADD'));
    const tokens = amcpTokens(line);
    assert.deepEqual(tokens.slice(0, 4), ['CG', '1-12', 'ADD', '1']);
    assert.match(tokens[4], /\/softpix\/html\/Template_Pack_1\.4\.0\/INFO_LEFT\.html$/);
    assert.equal(tokens[5], '1');
    assert.equal(tokens.length, 7);
    assert.deepEqual(Object.keys(JSON.parse(tokens[6])), Object.keys(VALUES));
    assert.deepEqual(JSON.parse(tokens[6]), VALUES);
  });

  it('XML data on play: well-formed templateData with the original values', async () => {
    const line = oneLine(await linesOf({ command: 'play', playlayer: '13', dataformat: 'xml', fields: FIELDS }, 'CG 1-13 ADD'));
    const tokens = amcpTokens(line);
    assert.deepEqual(tokens.slice(0, 4), ['CG', '1-13', 'ADD', '1']);
    assert.equal(tokens.length, 7);
    assert.deepEqual(xmlFields(tokens[6]), VALUES);
  });

  it('XML data on update, with a missing value sent as empty', async () => {
    const fields = [{ field: 'f0', value: 'Tuomo' }, { field: 'f1' }];
    const line = oneLine(await linesOf({ command: 'update', playlayer: '14', dataformat: 'xml', fields }, 'CG 1-14 UPDATE'));
    const tokens = amcpTokens(line);
    assert.deepEqual(tokens.slice(0, 4), ['CG', '1-14', 'UPDATE', '1']);
    assert.deepEqual(xmlFields(tokens[4]), { f0: 'Tuomo', f1: '' });
  });

  it('INVOKE: a line break in the call stays inside the one command', async () => {
    const invoke = 'show("a\nb", "C:\\\\x")';
    const line = oneLine(await linesOf({ command: 'invoke', playlayer: '15', invoke }, 'CG 1-15 INVOKE'));
    assert.deepEqual(amcpTokens(line), ['CG', '1-15', 'INVOKE', '1', invoke]);
  });

  it('a channel or layer with a line break is refused, not sent as two commands', async () => {
    const start = spx.casparcg.commands.length;
    const res = await playout({ command: 'update', playlayer: '16\r\nCLEAR 1', fields: FIELDS });
    assert.equal(res.status, 200); // CasparCG is skipped, as for an unknown server
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(spx.casparcg.commands.slice(start), []);
    // Still playing out afterwards.
    oneLine(await linesOf({ command: 'update', playlayer: '16', fields: FIELDS }, 'CG 1-16 UPDATE'));
  });
});
