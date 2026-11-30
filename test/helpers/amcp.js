// How CasparCG reads an AMCP command line, for checking what SPX sends.

const assert = require('node:assert/strict');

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

module.exports = { amcpTokens };
