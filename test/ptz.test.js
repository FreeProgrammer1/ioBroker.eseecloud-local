'use strict';
const { test } = require('node:test'),
    assert = require('node:assert/strict'),
    http = require('node:http');
const { sendPtz, PtzController } = require('../lib/ptz');
const { makeHttp, playerPage } = require('../lib/http');
const start = async (handler) => {
    const s = http.createServer(handler);
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    return s;
};
const close = (s) => {
    s.closeAllConnections();
    s.close();
};
test('PTZ POST matches verified NVR request; rejects error response', async () => {
    const received = [];
    const s = await start(async (req, res) => {
        let b = '';
        for await (const c of req) {
            b += c;
        }
        received.push({ path: req.url, method: req.method, auth: req.headers.authorization, body: JSON.parse(b) });
        res.end(JSON.stringify({ StatusCode: received.length === 3 ? 'error' : 'ok' }));
    });
    try {
        const cfg = { host: '127.0.0.1', httpPort: s.address().port, user: 'admin', password: 'test' };
        await sendPtz(cfg, 3, 'left');
        await sendPtz(cfg, 3, 'stop');
        await assert.rejects(sendPtz(cfg, 3, 'right'), /nicht bestätigt/);
        assert.deepEqual(received[0], {
            path: '/netsdk/Channel/PTZ',
            method: 'POST',
            auth: 'Basic ' + Buffer.from('admin:test').toString('base64'),
            body: { DEV: 'XVR', VER: '1.0', API: 'S.PtzControl', Parameter: { Channel: 3, Cmd: 2, Speed: 1 } },
        });
        assert.equal(received[1].body.Parameter.Cmd, 15);
        await assert.rejects(sendPtz(cfg, 3, 'preset'));
        assert.equal(received.length, 3);
    } finally {
        close(s);
    }
});
test('PTZ pulse stops and prevents overlapping moves', async () => {
    const calls = [];
    const p = new PtzController(async (...x) => calls.push(x));
    const move = p.move(3, 'left', 1, 100);
    await assert.rejects(p.move(3, 'right', 1, 100), /beschäftigt/);
    await move;
    assert.deepEqual(calls, [
        [3, 'left', 1],
        [3, 'stop', 1],
    ]);
});
test('PTZ STOP follows failed move and is retried once', async () => {
    const calls = [];
    const p = new PtzController(async (ch, c) => {
        calls.push(c);
        if (c === 'left' || calls.length === 2) {
            throw Error('timeout');
        }
    });
    await assert.rejects(p.move(3, 'left', 1, 100), /timeout/);
    assert.deepEqual(calls, ['left', 'stop', 'stop']);
});
test('PTZ stop interrupts pulse; shutdown stops active motion', async () => {
    const calls = [];
    const p = new PtzController(async (ch, c) => calls.push(c));
    const a = p.move(3, 'up', 1, 1000);
    await p.move(3, 'stop');
    await a;
    const b = p.move(4, 'down', 1, 1000);
    await p.close();
    await b;
    assert.deepEqual(calls, ['up', 'stop', 'down', 'stop']);
    await assert.rejects(p.move(3, 'left'), /beendet/);
});
test('PTZ player and POST require separate key and channel permission', async () => {
    const cameras = new Map([
        [3, { id: 3, enabled: true, ptzAllowed: true, name: 'Kamera 3', quality: 'sd' }],
        [4, { id: 4, enabled: true, ptzAllowed: false, name: 'Kamera 4', quality: 'sd' }],
    ]);
    const calls = [];
    const s = await start(
        makeHttp({
            key: 'read123456789012',
            controlKey: 'write12345678901',
            cameras,
            acquire: () => null,
            ptz: async (cam, cmd) => calls.push([cam.id, cmd]),
        }),
    );
    const base = `http://127.0.0.1:${s.address().port}/k/`;
    const post = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Eseecloud-PTZ': '1' },
        body: '{"command":"left"}',
    };
    try {
        assert.equal((await fetch(base + 'read123456789012/camera/3/ptz', post)).status, 403);
        assert.equal((await fetch(base + 'write12345678901/camera/4/ptz', post)).status, 403);
        assert.equal((await fetch(base + 'write12345678901/camera/3/ptz')).status, 405);
        assert.equal(
            (
                await fetch(base + 'write12345678901/camera/3/ptz', {
                    ...post,
                    headers: { ...post.headers, Origin: 'http://evil.example' },
                })
            ).status,
            403,
        );
        assert.equal((await fetch(base + 'write12345678901/camera/3/ptz', post)).status, 200);
        assert.deepEqual(calls, [[3, 'left']]);
        assert.doesNotMatch(await (await fetch(base + 'read123456789012/camera/3/player')).text(), /data-ptz="left"/);
        assert.match(await (await fetch(base + 'write12345678901/camera/3/player')).text(), /data-ptz="left"/);
        assert.doesNotMatch(playerPage(cameras.get(4), false), /data-ptz="left"/);
    } finally {
        close(s);
    }
});
