'use strict';
// Starts the mocha version that comes with @iobroker/testing.
// mocha is not a direct devDependency (repository checker E0063), so npm creates no "mocha" command for it.
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Resolve via the main entry, because a package may not export its package.json
const testingDir = path.dirname(require.resolve('@iobroker/testing'));
const mochaMain = require.resolve('mocha', { paths: [testingDir] });
const mochaBin = path.join(path.dirname(mochaMain), 'bin', 'mocha.js');

const result = spawnSync(process.execPath, [mochaBin, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(result.status ?? 1);
