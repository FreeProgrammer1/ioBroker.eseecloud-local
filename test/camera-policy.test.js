'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const {
    activationMode,
    ptzPolicy,
    capability,
    resolvePtz,
    effectiveEnabled,
    onlineState,
    summary,
} = require('../lib/camera-policy');
const cfg = { autoActivate: true, scanChannels: 10, ptzEnabled: true };
test('legacy settings migrate: false meant automatic, true manual, old off was default; new explicit off wins', () => {
    assert.equal(activationMode({ enabled: false }), 'auto');
    assert.equal(activationMode({ enabled: true }), 'on');
    assert.equal(activationMode({ enabled: true, activationMode: 'off' }), 'off');
    assert.equal(ptzPolicy({ ptzMode: 'off' }), 'auto');
    assert.equal(ptzPolicy({ ptzMode: 'confirmed' }), 'auto');
    assert.equal(ptzPolicy({ ptzMode: 'confirmed', ptzPolicy: 'off' }), 'off');
});
test('no PTZ inference from model, firmware, or channel; explicit manual setting is distinct', () => {
    for (const id of [1, 2, 3, 4, 10]) {
        const cam = {
            id,
            enabled: true,
            ptzMode: 'auto',
            ptzEvidence: capability({ configured: true, model: '5523-3W-Q', firmware: '4.3.44.573110' }),
        };
        assert.deepEqual(resolvePtz(cam, cfg), { capability: 'unknown', allowed: false });
        assert.equal(resolvePtz({ ...cam, ptzMode: 'manual' }, cfg).allowed, true);
        assert.equal(resolvePtz({ ...cam, ptzMode: 'off' }, cfg).allowed, false);
        assert.equal(resolvePtz({ ...cam, ptzMode: 'manual' }, { ...cfg, ptzEnabled: false }).allowed, false);
    }
});
test('explicit camera off and scan limits override automatic detection', () => {
    const cam = { id: 4, activationMode: 'auto' };
    assert.equal(effectiveEnabled(cam, cfg, true), true);
    assert.equal(effectiveEnabled({ ...cam, activationMode: 'off' }, cfg, true), false);
    assert.equal(effectiveEnabled({ ...cam, activationMode: 'on' }, cfg, false), true);
    assert.equal(effectiveEnabled(cam, { ...cfg, autoActivate: false }, true), false);
    assert.equal(effectiveEnabled(cam, { ...cfg, scanChannels: 3 }, true), false);
    assert.equal(effectiveEnabled(cam, cfg, false), false);
});
test('online state uses NVR independently of viewing; stream fallback if unknown', () => {
    assert.equal(
        onlineState({ data: { nvrStatusKnown: true, nvrOnline: true, configured: true, inventoryKnown: true } }, false),
        true,
    );
    assert.equal(onlineState({ data: { nvrStatusKnown: true, nvrOnline: false } }, true), false);
    assert.equal(onlineState({ data: { nvrStatusKnown: false } }, true), true);
    assert.equal(
        onlineState({ data: { nvrStatusKnown: true, nvrOnline: true, configured: false, inventoryKnown: true } }, true),
        false,
    );
});
test('admin summary escapes arbitrary camera names and never includes URL credentials', () => {
    const html = summary(
        new Map([
            [
                4,
                {
                    id: 4,
                    name: '<script>bad</script>',
                    enabled: true,
                    ptzAllowed: true,
                    data: {
                        model: '5523-3W-Q',
                        inventoryKnown: true,
                        configured: true,
                        nvrStatusKnown: true,
                        nvrOnline: true,
                        ptzCapability: 'unknown',
                        playerUrl: 'private-secret',
                    },
                },
            ],
        ]),
    );
    assert.match(html, /✓ Active/);
    assert.match(html, /Unknown/);
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /<script>|private-secret/);
});
test('adapter HTTP inventory refresh updates real states, PTZ URLs and actual admin summary', async () => {
    class Fake extends EventEmitter {
        constructor() {
            super();
            this.log = { info() {}, warn() {}, error() {} };
            this.states = {};
        }
        async setStateAsync(id, val) {
            this.states[id] = val;
        }
        sendTo(from, cmd, value, _callback) {
            this.reply = value;
        }
    }
    const original = Module._load;
    Module._load = function (name, ...args) {
        if (name === '@iobroker/adapter-core') {
            return { Adapter: Fake };
        }
        return original.call(this, name, ...args);
    };
    let create;
    try {
        create = require('../main');
    } finally {
        Module._load = original;
    }
    const a = create();
    const requests = [];
    let removed = false;
    const server = http.createServer((req, res) => {
        requests.push(req.method);
        res.end(
            JSON.stringify(
                Array.from({ length: 10 }, (_, ID) =>
                    req.url.endsWith('IPCamInfo')
                        ? {
                              ID,
                              Enable: ID < 8 && !(removed && ID === 3) ? 'True' : 'False',
                              Modelname: ID < 4 ? '5523-3W-Q' : 'IPCAM',
                              Password: 'test-secret',
                          }
                        : {
                              ID,
                              Status: [2, 3, 6, 7].includes(ID) ? 'Connect success' : 'Connect Failed',
                              StatusOnline: [2, 3, 6, 7].includes(ID) ? 1 : 2,
                          },
                ),
            ),
        );
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
        a.config = { ...cfg, host: '127.0.0.1', nvrHttpPort: server.address().port };
        a.publicHost = '127.0.0.1';
        a.webPort = 8095;
        a.key = 'read';
        a.controlKey = 'control';
        for (let id = 1; id <= 10; id++) {
            a.cameras.set(id, {
                id,
                name: `Kamera ${id}`,
                enabled: false,
                activationMode: 'auto',
                ptzMode: 'auto',
                ptzAllowed: false,
                data: {},
                quality: 'sd',
            });
        }
        await a.refreshInventory(true);
        assert.equal(a.states['info.configuredCount'], 8);
        assert.equal(a.states['info.onlineCount'], 4);
        for (let id = 1; id <= 10; id++) {
            assert.equal(a.states[`camera.${id}.enabled`], id <= 8);
            assert.equal(a.states[`camera.${id}.ptz.allowed`], false);
            assert.equal(Boolean(a.states[`camera.${id}.ptzPlayerUrl`]), false);
            assert.equal(a.states[`camera.${id}.online`], [3, 4, 7, 8].includes(id));
            assert.equal(a.states[`camera.${id}.unreachable`], ![3, 4, 7, 8].includes(id));
        }
        a.emit('message', { command: 'cameraSummary', callback: {}, from: 'admin.0' });
        assert.match(a.reply, /Kamera 4/);
        assert.match(a.reply, /Channel/);
        assert.doesNotMatch(a.reply, /test-secret|\/k\/control/);
        a.aggregate(a.cameras.get(4));
        assert.equal(a.states['camera.4.online'], true);
        assert.equal(a.states['camera.4.streamOnline'], false);
        a.cameras.get(4).activationMode = 'off';
        await a.refreshInventory(false);
        assert.equal(a.states['camera.4.enabled'], false);
        assert.equal(a.states['camera.4.ptzPlayerUrl'], '');
        a.cameras.get(4).activationMode = 'auto';
        removed = true;
        await a.refreshInventory(false);
        assert.equal(a.states['camera.4.enabled'], false);
        assert.equal(a.states['camera.4.online'], false);
        assert.ok(requests.every(x => x === 'GET'));
    } finally {
        server.closeAllConnections();
        server.close();
    }
});
