'use strict';
const { test } = require('node:test'),
    assert = require('node:assert/strict'),
    http = require('node:http'),
    fs = require('node:fs');
const { KP2P } = require('../lib/kp2p'),
    { JpegParser, ffmpegArgs } = require('../lib/video'),
    { makeHttp } = require('../lib/http');
const { spawnSync } = require('node:child_process');
function iot(cmd, body = Buffer.alloc(0)) {
    const b = Buffer.alloc(32);
    Buffer.from('abbccdde', 'hex').copy(b);
    b.writeUInt32LE(cmd, 4);
    return Buffer.concat([b, body]);
}
function api(cmd, result = 0) {
    const b = Buffer.alloc(24);
    b.writeUInt32LE(0x4b503250);
    b.writeUInt32LE(cmd, 12);
    b.writeInt32LE(result, 16);
    return b;
}
function frame(ch, type, body, split = body.length) {
    const b = Buffer.alloc(64);
    b.writeUInt32LE(0x4652414d);
    b.writeUInt32LE(body.length, 12);
    b.writeUInt32LE(type, 24);
    b.writeUInt32LE(ch, 28);
    b.write('H265', 32);
    b.writeUInt32LE(15, 40);
    b.writeUInt32LE(2880, 44);
    b.writeUInt32LE(1620, 48);
    return [Buffer.concat([b, body.subarray(0, split)]), body.subarray(split)];
}
test('KP2P handshake, auth, stream request, fragment reconstruction', () => {
    class WS {
        constructor() {
            this.sent = [];
        }
        send(b) {
            this.sent.push(b);
        }
        close() {}
    }
    const frames = [],
        meta = [];
    const kp = new KP2P(
        { host: '127.0.0.1', port: 10000, user: 'admin', password: 'test', channel: 2, stream: 0 },
        { frame: (b) => frames.push(b), meta: (m) => meta.push(m), error: (m) => assert.fail(m) },
        WS,
    );
    kp.start();
    try {
        kp.ws.onopen();
        assert.equal(kp.ws.sent[0].length, 20);
        kp.receive(Buffer.from('96d5390d12fcbe8f4790d932ccd849f3', 'hex'));
        assert.equal(kp.ws.sent.at(-1)[4], 20);
        kp.receive(iot(21));
        assert.equal(kp.ws.sent.at(-1).readUInt32LE(44), 10);
        kp.receive(iot(19, api(11)));
        assert.equal(kp.ws.sent.at(-1).readUInt32LE(44), 30);
        assert.equal(kp.ws.sent.at(-1).readUInt32LE(56), 2);
        kp.receive(iot(19, api(31)));
        const f = frame(2, 1, Buffer.from('abcdef'), 3);
        kp.receive(iot(19, f[0]));
        kp.receive(iot(19, f[1]));
        assert.equal(frames[0].toString(), 'abcdef');
        assert.equal(meta[0].width, 2880);
        const other = frame(1, 1, Buffer.from('bad'));
        kp.receive(iot(19, other[0]));
        assert.equal(frames.length, 1);
    } finally {
        kp.close();
    }
});
test('JPEG parser handles fragmented and concatenated images', () => {
    const out = [];
    const p = new JpegParser((b) => out.push(b));
    p.push(Buffer.from([0, 255]));
    p.push(Buffer.from([216, 7, 255]));
    p.push(Buffer.from([217, 255, 216, 8, 255, 217]));
    assert.equal(out.length, 2);
    assert.equal(out[0][2], 7);
});
test('HTTP auth, disabled channel, player, live/snapshot routing', async () => {
    const cameras = new Map([[3, { id: 3, enabled: true, name: '<test>', quality: 'sd' }]]);
    const calls = [];
    const server = http.createServer(
        makeHttp({
            key: 'testkey1234567890',
            cameras,
            acquire: (cam, q) => {
                calls.push(q);
                return { stream: (r) => r.end('stream'), snapshot: (r) => r.end('snapshot') };
            },
        }),
    );
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/k/`;
    try {
        assert.equal((await fetch(base + 'wrong/camera/3/player')).status, 403);
        assert.equal((await fetch(base + 'testkey1234567890/camera/1/player')).status, 404);
        const prefix = base + 'testkey1234567890/camera/3/';
        assert.match(await (await fetch(prefix + 'player')).text(), /&lt;test&gt;/);
        assert.equal(await (await fetch(prefix + 'snapshot.jpg')).text(), 'snapshot');
        assert.equal(await (await fetch(prefix + 'live.mjpeg?quality=hd')).text(), 'stream');
        assert.deepEqual(calls, ['sd', 'hd']);
        assert.equal((await fetch(prefix + 'live.mjpeg?quality=x')).status, 400);
    } finally {
        server.closeAllConnections();
        server.close();
    }
});
test('FFmpeg decodes HEVC sample to JPEG', { skip: !process.env.HEVC_SAMPLE }, () => {
    const b = fs.readFileSync(process.env.HEVC_SAMPLE);
    const p = spawnSync(process.env.TEST_FFMPEG || 'ffmpeg', ffmpegArgs({ codec: 'H265' }, 5, 'hd'), {
        input: b,
        maxBuffer: 40 * 1024 * 1024,
        timeout: 30000,
    });
    assert.equal(p.status, 0, String(p.stderr));
    let n = 0;
    new JpegParser(() => n++).push(p.stdout);
    assert.ok(n > 0);
    console.log(`Decoded ${n} JPEG frames from HEVC sample`);
});
