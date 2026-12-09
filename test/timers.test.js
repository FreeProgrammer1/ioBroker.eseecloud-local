'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { timers, useAdapter } = require('../lib/timers');

test('timers use the adapter timer functions when an adapter is registered', () => {
    const calls = [];
    const fake = {
        setTimeout: (cb, ms) => (calls.push(['setTimeout', ms]), 'T'),
        clearTimeout: t => calls.push(['clearTimeout', t]),
        setInterval: (cb, ms) => (calls.push(['setInterval', ms]), 'I'),
        clearInterval: t => calls.push(['clearInterval', t]),
    };
    useAdapter(fake);
    try {
        assert.equal(
            timers.setTimeout(() => {}, 5),
            'T',
        );
        timers.clearTimeout('T');
        assert.equal(
            timers.setInterval(() => {}, 7),
            'I',
        );
        timers.clearInterval('I');
        timers.clearTimeout(undefined);
        assert.deepEqual(calls, [
            ['setTimeout', 5],
            ['clearTimeout', 'T'],
            ['setInterval', 7],
            ['clearInterval', 'I'],
        ]);
    } finally {
        useAdapter(null);
    }
});

test('timers fall back to Node.js timers without adapter', async () => {
    useAdapter(null);
    let fired = false;
    timers.setTimeout(() => (fired = true), 1);
    await new Promise(r => globalThis.setTimeout(r, 20));
    assert.equal(fired, true);
    const i = timers.setInterval(() => {}, 1000);
    timers.clearInterval(i);
});
