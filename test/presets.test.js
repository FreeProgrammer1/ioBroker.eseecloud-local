'use strict';
/* global queueMicrotask */
const { test } = require('node:test'),
    assert = require('node:assert/strict'),
    http = require('node:http');
const { presetRequest, sendPreset, normalizeName } = require('../lib/presets');
const { makeHttp, playerPage } = require('../lib/http');
function iot(cmd, body = Buffer.alloc(0)) {
    const h = Buffer.alloc(32);
    Buffer.from('abbccdde', 'hex').copy(h);
    h.writeUInt32LE(cmd, 4);
    return Buffer.concat([h, body]);
}
function api(cmd, seq, result = 0, bodyResult = 0) {
    const h = Buffer.alloc(cmd === 21 ? 28 : 24);
    h.writeUInt32LE(0x4b503250);
    h.writeUInt32LE(seq, 8);
    h.writeUInt32LE(cmd, 12);
    h.writeInt32LE(result, 16);
    h.writeUInt32LE(h.length - 24, 20);
    if (cmd === 21) {
        h.writeInt32LE(bodyResult, 24);
    }
    return h;
}
class WS {
    constructor() {
        this.sent = [];
        WS.last = this;
        queueMicrotask(() => this.onopen());
    }
    send(b) {
        this.sent.push(b);
    }
    close() {
        this.closed = true;
    }
    emit(b) {
        this.onmessage({ data: b });
    }
}
const cfg = { host: '127.0.0.1', port: 10000, user: 'admin', password: '' };
async function handshake() {
    await Promise.resolve();
    const ws = WS.last;
    ws.emit(Buffer.from('96d5390d12fcbe8f4790d932ccd849f3', 'hex'));
    ws.emit(iot(21));
    ws.emit(iot(19, api(11, 1)));
    return ws;
}
test('preset transport uses tested channel/param1/param2 layout and distinct actions', async () => {
    for (const [action, cmd, slot] of [
        ['goto', 14, 2],
        ['save', 13, 1],
        ['delete', 15, 6],
    ]) {
        const promise = sendPreset(cfg, 3, slot, action, { WS });
        const ws = await handshake();
        const packet = ws.sent.at(-1);
        assert.equal(packet.readUInt32LE(44), 20);
        assert.deepEqual(
            [0, 4, 8, 12].map((i) => packet.readUInt32LE(56 + i)),
            [2, cmd, 1, slot],
        );
        ws.emit(iot(19, api(21, 2)));
        await promise;
        assert.equal(ws.closed, true);
    }
    assert.throws(() => presetRequest(cfg, 0, 1, 'goto'));
    assert.throws(() => presetRequest(cfg, 3, 7, 'goto'));
    assert.throws(() => presetRequest(cfg, 3, 1, 'stop'));
});
test('preset transport ignores unrelated sequence and rejects NVR failure', async () => {
    const p = sendPreset(cfg, 3, 2, 'goto', { WS });
    const ws = await handshake();
    ws.emit(iot(19, api(21, 1)));
    assert.equal(ws.closed, undefined);
    ws.emit(iot(19, api(21, 2, 0, -1)));
    await assert.rejects(p, /nicht bestätigt/);
    assert.equal(ws.closed, true);
});
test('preset abort and timeout do not retry writes', async () => {
    const ac = new AbortController();
    let p = sendPreset(cfg, 3, 1, 'save', { WS, signal: ac.signal });
    let ws = await handshake();
    let count = ws.sent.length;
    ac.abort();
    await assert.rejects(p, /abgebrochen/);
    assert.equal(ws.sent.length, count);
    p = sendPreset(cfg, 3, 1, 'save', { WS, timeout: 20 });
    ws = await handshake();
    count = ws.sent.length;
    await assert.rejects(p, /Zeitlimit/);
    assert.equal(ws.sent.length, count);
});
test('preset names normalized and browser script parses', () => {
    assert.equal(normalizeName('  Pool  ', 1), 'Pool');
    assert.equal(normalizeName('', 2), 'Position 2');
    assert.equal(normalizeName('x'.repeat(100), 2).length, 80);
    const html = playerPage({ name: '<test>', quality: 'sd' }, true);
    assert.match(html, /id="presetList"/);
    assert.doesNotThrow(() => new Function(html.split('<script>')[1].split('</script>')[0]));
    assert.doesNotMatch(playerPage({ name: 'test' }, false), /id="presetList"/);
});
test('presets endpoint requires control permission, explicit destructive confirmation and valid slot', async () => {
    const cameras = new Map([
        [3, { id: 3, enabled: true, ptzAllowed: true, localPresets: [{ slot: 1, name: 'Pool', status: 'unknown' }] }],
        [4, { id: 4, enabled: true, ptzAllowed: false }],
    ]);
    const calls = [];
    const s = http.createServer(
        makeHttp({
            key: 'read',
            controlKey: 'control',
            cameras,
            preset: async (cam, ...args) => calls.push([cam.id, ...args]),
        }),
    );
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${s.address().port}/k/`;
    const url = base + 'control/camera/3/presets';
    const post = (body, headers = {}) => ({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Eseecloud-PTZ': '1', ...headers },
        body: JSON.stringify(body),
    });
    try {
        assert.equal((await fetch(base + 'read/camera/3/presets')).status, 403);
        assert.equal((await fetch(base + 'control/camera/4/presets')).status, 403);
        assert.equal((await (await fetch(url)).json())[0].name, 'Pool');
        assert.equal((await fetch(url, post({ action: 'save', slot: 1 }))).status, 400);
        assert.equal((await fetch(url, post({ action: 'delete', slot: 1 }))).status, 400);
        assert.equal((await fetch(url, post({ action: 'goto', slot: 7 }))).status, 400);
        assert.equal(
            (await fetch(url, post({ action: 'goto', slot: 2 }, { Origin: 'http://evil.example' }))).status,
            403,
        );
        assert.equal((await fetch(url, post({ action: 'goto', slot: 2 }))).status, 200);
        assert.equal((await fetch(url, post({ action: 'save', slot: 1, confirm: true, name: 'Garten' }))).status, 200);
        assert.deepEqual(calls, [
            [3, 'goto', 2, undefined],
            [3, 'save', 1, 'Garten'],
        ]);
    } finally {
        s.closeAllConnections();
        s.close();
    }
});
test('adapter restores local names and status, resets buttons, rejects unapproved channels and updates name without network', async () => {
    const Module = require('node:module'),
        { EventEmitter } = require('node:events');
    class Fake extends EventEmitter {
        constructor() {
            super();
            this.namespace = 'eseecloud-local.0';
            this.states = new Map([
                ['camera.3.ptz.preset.1.name', 'Pool'],
                ['camera.3.ptz.preset.1.status', 'saved'],
                ['camera.3.ptz.preset.1.goto', true],
            ]);
            this.log = { info() {}, warn() {}, error() {} };
            // Existing object from an older version: button was readable.
            this.objects = new Map([
                [
                    'camera.3.ptz.preset.1.goto',
                    {
                        type: 'state',
                        common: { name: 'Eigener Name', type: 'boolean', role: 'button', read: true, write: true },
                    },
                ],
            ]);
        }
        async getObjectAsync(id) {
            return this.objects.get(id) || null;
        }
        async setObjectAsync(id, obj) {
            this.objects.set(id, obj);
        }
        async extendObjectAsync(id, obj) {
            const old = this.objects.get(id) || { common: {} };
            this.objects.set(id, { ...old, ...obj, common: { ...old.common, ...obj.common } });
        }
        async getStateAsync(id) {
            return { val: this.states.get(id) };
        }
        async setStateAsync(id, v) {
            this.states.set(id, v);
        }
    }
    const orig = Module._load;
    Module._load = function (name, ...args) {
        if (name === '@iobroker/adapter-core') {
            return { Adapter: Fake };
        }
        return orig.call(this, name, ...args);
    };
    let create;
    try {
        create = require('../main');
    } finally {
        Module._load = orig;
    }
    const a = create();
    const cam = { id: 3, enabled: true, ptzAllowed: true };
    a.cameras.set(3, cam);
    a.ptz = { running: new Map() };
    await a.initPresets(cam);
    assert.equal(cam.localPresets.length, 6);
    assert.deepEqual(cam.localPresets[0], { slot: 1, name: 'Pool', status: 'saved' });
    assert.equal(a.states.get('camera.3.ptz.preset.1.goto'), false);
    // Upgrade: definition corrected, user name kept
    assert.equal(a.objects.get('camera.3.ptz.preset.1.goto').common.read, false);
    assert.equal(a.objects.get('camera.3.ptz.preset.1.goto').common.name, 'Eigener Name');
    assert.equal(a.objects.get('camera.3.ptz.preset.2.save').common.read, false);
    await a.onState('eseecloud-local.0.camera.3.ptz.preset.1.name', { val: ' Terrasse ', ack: false });
    assert.equal(cam.localPresets[0].name, 'Terrasse');
    assert.equal(a.states.get('camera.3.ptz.preset.1.name'), 'Terrasse');
    cam.ptzAllowed = false;
    await assert.rejects(a.doPreset(cam, 'save', 1), /nicht freigegeben/);
    await assert.rejects(
        a.onState('eseecloud-local.0.camera.3.ptz.preset.1.name', { val: 'falsch', ack: false }),
        /nicht freigegeben/,
    );
    assert.equal(a.states.get('camera.3.ptz.preset.1.name'), 'Terrasse');
});
