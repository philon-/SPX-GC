// isValid() in the controller script checks the names typed into the new
// project, new rundown and rename prompts, before they are sent to the
// server. Names Windows cannot use as files must be refused there.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const SCRIPT = path.join(__dirname, '..', 'static', 'js', 'spx_gc.js');

describe('isValid (project and rundown names in the browser)', () => {
  let window;
  before(() => {
    const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
    window = dom.window;
    window.io = () => ({ on() {}, emit() {} }); // the page's socket, not used here
    window.eval(fs.readFileSync(SCRIPT, 'utf8'));
  });
  after(() => window?.close());

  it('accepts ordinary names, including ones that only start like a reserved name', () => {
    for (const name of ['MyShow', 'Evening news 2', 'console', 'common', 'nulls', 'com', 'lpt', 'auxiliary', 'a.b']) {
      assert.equal(window.isValid(name), true, name);
    }
  });

  it('refuses names reserved by Windows, in any case and with an extension', () => {
    for (const name of ['con', 'CON', 'nul', 'Nul.json', 'prn', 'aux', 'AUX.txt', 'com1', 'COM9', 'lpt1', 'lpt9.json']) {
      assert.equal(window.isValid(name), false, name);
    }
  });

  it('refuses separators, other forbidden characters, a leading dot or underscore, and empty names', () => {
    for (const name of ['a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', '.hidden', '_draft', '']) {
      assert.equal(window.isValid(name), false, JSON.stringify(name));
    }
  });
});
