'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

function loadAdapter() {
    class Fake extends EventEmitter {
        constructor() {
            super();
            this.namespace = 'eseecloud-local.0';
            this.states = new Map();
            this.logs = [];
            this.log = {
                info: m => this.logs.push(['info', m]),
                warn: m => this.logs.push(['warn', m]),
                error: m => this.logs.push(['error', m]),
            };
        }
        async setStateAsync(id, v) {
            this.states.set(id, v);
        }
        setState(id, v) {
            this.states.set(id, v);
        }
        setTimeout(cb, ms) {
            return globalThis.setTimeout(cb, ms);
        }
        clearTimeout(t) {
            globalThis.clearTimeout(t);
        }
        setInterval(cb, ms) {
            return globalThis.setInterval(cb, ms);
        }
        clearInterval(t) {
            globalThis.clearInterval(t);
        }
    }
    const original = Module._load;
    Module._load = function (name, ...args) {
        if (name === '@iobroker/adapter-core') {
            return { Adapter: Fake };
        }
        return original.call(this, name, ...args);
    };
    try {
        delete require.cache[require.resolve('../main')];
        return require('../main')();
    } finally {
        Module._load = original;
    }
}

test('missing NVR address: clear warning, no server, no crash, clean unload', async () => {
    const a = loadAdapter();
    a.config = { host: '' };
    await a.ready();
    assert.equal(a.server, undefined);
    assert.equal(a.states.get('info.connection'), false);
    assert.ok(a.logs.some(([level, m]) => level === 'warn' && /NVR address/.test(m)));
    await new Promise(resolve => a.emit('unload', resolve));
    assert.equal(a.stopping, true);
    assert.ok(!a.logs.some(([, m]) => /Beenden/.test(m)), 'unload must not fail');
});

test('invalid configuration is reported and the instance stays idle', async () => {
    const a = loadAdapter();
    a.config = { host: 'bad host!' };
    await assert.rejects(a.ready(), /Invalid NVR hostname/);
});
