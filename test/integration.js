'use strict';
const path = require('node:path');
const { tests } = require('@iobroker/testing');

// Starts the adapter in a temporary js-controller installation with the default configuration
// (no NVR address). The adapter must start, log a warning and keep running without crashing.
tests.integration(path.join(__dirname, '..'));
