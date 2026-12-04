'use strict';
const { test } = require('node:test'),
    assert = require('node:assert/strict');
const { probeChannel, discoverChannel } = require('../lib/discovery');
const meta = { codec: 'H265', fps: 15, width: 800, height: 448 };
function clientFor(fn) {
    const calls = [],
        closed = [];
    class Client {
        constructor(c, h) {
            this.c = c;
            this.h = h;
            calls.push(c.stream);
        }
        start() {
            fn(this.c, this.h);
        }
        close() {
            closed.push(this.c.stream);
        }
    }
    return { Client, calls, closed };
}
const opts = (x) => ({ Client: x.Client, timeoutMs: 30, retryDelayMs: 0 });
function frames(h, m = meta) {
    h.status('authenticated');
    h.meta(m);
    h.frame(Buffer.from([1]));
    h.frame(Buffer.from([2]));
}
test('SD detection requires two video frames; closes probe', async () => {
    const x = clientFor((c, h) => frames(h));
    const r = await discoverChannel({ channel: 2 }, opts(x));
    assert.equal(r.kind, 'found');
    assert.equal(r.quality, 'sd');
    assert.deepEqual(x.calls, [1]);
    assert.deepEqual(x.closed, [1]);
});
test('HD fallback for unconfirmed SD', async () => {
    const x = clientFor((c, h) => {
        if (c.stream === 1) {
            h.status('authenticated');
            h.error('no SD');
        } else {
            frames(h, { ...meta, width: 2880, height: 1620 });
        }
    });
    const r = await discoverChannel({ channel: 2 }, opts(x));
    assert.equal(r.kind, 'found');
    assert.equal(r.quality, 'hd');
    assert.equal(r.meta.width, 2880);
    assert.deepEqual(x.closed, [1, 0]);
});
test('No retry after bad credentials', async () => {
    const x = clientFor((c, h) => h.error('bad password', true));
    const r = await discoverChannel({ channel: 2 }, opts(x));
    assert.equal(r.kind, 'authError');
    assert.deepEqual(x.calls, [1]);
});
test('No retry after network error before authentication', async () => {
    const x = clientFor((c, h) => h.error('network'));
    const r = await discoverChannel({ channel: 2 }, opts(x));
    assert.equal(r.kind, 'unreachable');
    assert.deepEqual(x.calls, [1]);
});
test('Reject 0 FPS and do not infer missing camera from timeout', async () => {
    const x = clientFor((c, h) => frames(h, { ...meta, fps: 0 }));
    const r = await discoverChannel({ channel: 2 }, opts(x));
    assert.equal(r.kind, 'unconfirmed');
    assert.deepEqual(x.calls, [1, 0]);
});
test('Abort closes in-flight discovery', async () => {
    const x = clientFor((c, h) => h.status('authenticated'));
    const controller = new AbortController();
    const p = probeChannel({ stream: 1 }, { ...opts(x), signal: controller.signal });
    controller.abort();
    assert.equal((await p).kind, 'cancelled');
    assert.deepEqual(x.closed, [1]);
});
test('A keyframe alone is not sufficient', async () => {
    const x = clientFor((c, h) => {
        h.status('authenticated');
        h.meta(meta);
        h.frame(Buffer.from([1]));
    });
    const r = await probeChannel({ stream: 1 }, opts(x));
    assert.equal(r.kind, 'unconfirmed');
});
