// A node:test reporter for CI: each failed test becomes a GitHub Actions
// error annotation (file, line, test name, the error). Annotations can be
// read on the run's page and through the API, without the job log.
// Used by `npm run test:ci` next to the usual spec reporter.

const path = require('node:path');
const util = require('node:util');

const MAX_MESSAGE = 4000;

// Workflow command escaping (see GitHub's toolkit: core/command.ts).
const escapeData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s) => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

module.exports = async function* annotations(source) {
  const names = []; // the running test's suites, by nesting level
  const failures = [];
  for await (const { type, data } of source) {
    if (type === 'test:start') names[data.nesting] = data.name;
    if (type !== 'test:fail') continue;
    const error = data.details?.error;
    // A suite fails when one of its tests did: that test is reported already.
    if (['subtestsFailed', 'cancelledByParent'].includes(error?.failureType)) continue;
    const cause = error?.cause ?? error;
    let message = typeof cause === 'string' ? cause : util.inspect(cause, { depth: 4 });
    if (message.length > MAX_MESSAGE) message = message.slice(0, MAX_MESSAGE) + '\n...';
    const title = [...names.slice(0, data.nesting), data.name].join(' > ');
    const file = data.file ? path.relative(process.cwd(), data.file).split(path.sep).join('/') : '';
    failures.push({ file, line: data.line, title, message });
  }
  // After the run, so the lines are not mixed into the spec reporter's.
  for (const f of failures) {
    const props = [f.file && `file=${escapeProperty(f.file)}`, f.line && `line=${f.line}`, `title=${escapeProperty(f.title)}`];
    yield `::error ${props.filter(Boolean).join(',')}::${escapeData(f.message)}\n`;
  }
  if (failures.length > 10) {
    yield `::error title=${escapeProperty(failures.length + ' failed tests')}::GitHub shows the first 10 annotations of a step; the others are in the log.\n`;
  }
};
