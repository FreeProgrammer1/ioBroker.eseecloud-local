'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeStream, normalizeEncode, resolveName } = require('../lib/stream-info');
const { resolvePtz } = require('../lib/camera-policy');
const ptz = (id, active = false) => ({
    ID: id,
    Protocal: 'Network',
    speed: 6,
    Tourstart: 'False',
    PtzProtocal: {
        nTourPointCnt: 0,
        astTourPount: Array.from({ length: 32 }, () => ({ ID: '', u8Preset: 0, u8Hour: 0, u8Min: 0, u8Sec: 0 })),
        PresetPoint: Array.from({ length: 6 }, (_, ID) => ({ ID, Enable: active && ID === 2 ? 'True' : 'False' })),
    },
});
test('all ten identical PTZ configurations do not grant hardware support, and all sixty slots are inactive', () => {
    const { ptz: map } = normalizeStream({ Ptz: Array.from({ length: 10 }, (_, i) => ptz(i)) });
    assert.equal(map.size, 10);
    for (const [id, p] of map) {
        assert.equal(p.slots.length, 6);
        assert.equal(p.presets.length, 0);
        assert.equal(p.nvrSpeed, 6);
        assert.deepEqual(resolvePtz({ id, enabled: true, ptzMode: 'auto', ptzEvidence: 'unknown' }, {}), {
            capability: 'unknown',
            allowed: false,
        });
    }
});
test('only enabled presets are exposed, raw IDs preserved, invalid data is unknown', () => {
    const x = normalizeStream({
        Title: [{ ID: 2, Text: 'Pool' }],
        Ptz: [ptz(2, true), { ID: 3, PtzProtocal: { PresetPoint: [{ ID: 0, Enable: 'invalid' }] } }],
    });
    assert.equal(x.names.get(3), 'Pool');
    assert.deepEqual(x.ptz.get(3).presets, [{ id: 2 }]);
    assert.equal(x.ptz.has(4), false);
    assert.equal(resolveName(3, 'Kamera 3', 'Pool'), 'Pool');
    assert.equal(resolveName(3, 'Eigener Name', 'Pool'), 'Eigener Name');
    assert.throws(() => normalizeStream({ StatusCode: 'error' }));
});
test('encode values assigned by raw ID, zero stream count never exposes placeholder resolution', () => {
    const stream = [
        { ID: 0, Format: '2880x1620', Framerate: '15fps', CodingFmt: 'H.265+', BitrateValue: '5Mbps' },
        { ID: 1, Format: '800x448', Framerate: '15 fps', CodingFmt: 'H.265+', BitrateValue: '1Mbps' },
    ];
    const map = normalizeEncode([
        { ID: 2, StreamCnt: 2, Stream: stream },
        { ID: 0, StreamCnt: 0, Stream: stream },
    ]);
    assert.equal(map.get(3).hd.width, 2880);
    assert.equal(map.get(3).sd.fps, 15);
    assert.equal(map.get(3).sd.codec, 'H.265+');
    assert.equal(map.get(1).hd.resolution, '');
    assert.equal(map.get(1).streamCount, 0);
});
test('adapter refresh reads metadata by GET; does not activate PTZ; preserves custom name; invalidates missing metadata', async () => {
    const http = require('node:http'),
        Module = require('node:module'),
        { EventEmitter } = require('node:events');
    class Fake extends EventEmitter {
        constructor() {
            super();
            this.log = { info() {}, warn() {}, error() {} };
            this.states = {};
        }
        async setStateAsync(id, val) {
            this.states[id] = val;
        }
        async extendObjectAsync() {}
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
    let bad = false;
    const requests = [];
    const server = http.createServer((req, res) => {
        requests.push([req.method, req.url]);
        if (req.url === '/netsdk/Stream') {
            return res.end(
                JSON.stringify(
                    bad
                        ? { StatusCode: 'error' }
                        : {
                              Title: [
                                  { ID: 2, Text: 'Pool' },
                                  { ID: 3, Text: 'Einfahrt' },
                              ],
                              Ptz: [ptz(2, true), ptz(3), ptz(8)],
                          },
                ),
            );
        }
        if (req.url === '/netsdk/Stream/Encode') {
            return res.end(
                JSON.stringify(
                    bad
                        ? {}
                        : [
                              {
                                  ID: 2,
                                  StreamCnt: 2,
                                  Stream: [{ ID: 0, Format: '2880x1620', Framerate: '15fps', CodingFmt: 'H.265+' }],
                              },
                          ],
                ),
            );
        }
        if (req.url.endsWith('IPCamInfo')) {
            return res.end(
                JSON.stringify([
                    { ID: 2, Enable: 'True' },
                    { ID: 3, Enable: 'True' },
                    { ID: 8, Enable: 'False' },
                ]),
            );
        }
        return res.end(
            JSON.stringify([
                { ID: 2, Status: 'Connect success', StatusOnline: 1 },
                { ID: 3, Status: 'Connect success', StatusOnline: 1 },
                { ID: 8, Status: 'Updating', StatusOnline: 0 },
            ]),
        );
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
        a.config = {
            host: '127.0.0.1',
            nvrHttpPort: server.address().port,
            autoActivate: true,
            scanChannels: 10,
            ptzEnabled: true,
        };
        a.publicHost = '127.0.0.1';
        a.webPort = 8095;
        a.key = 'read';
        a.controlKey = 'control';
        for (const id of [3, 4, 9]) {
            a.cameras.set(id, {
                id,
                name: `Kamera ${id}`,
                manualName: id === 4 ? 'Eigener Name' : '',
                enabled: false,
                activationMode: 'auto',
                ptzMode: 'auto',
                ptzAllowed: false,
                data: {},
                quality: 'sd',
            });
        }
        await a.refreshInventory(false);
        assert.equal(a.states['camera.3.name'], 'Pool');
        assert.equal(a.states['camera.4.name'], 'Eigener Name');
        assert.equal(a.states['camera.4.nvrName'], 'Einfahrt');
        assert.equal(a.states['camera.3.hdResolution'], '2880x1620');
        assert.equal(a.states['camera.3.ptz.presetCount'], 1);
        assert.equal(a.states['camera.3.ptz.allowed'], false);
        assert.equal(a.states['camera.3.ptz.presetsAvailable'], false);
        assert.equal(a.states['camera.9.ptz.configurationKnown'], false);
        assert.equal(a.states['camera.9.enabled'], false);
        bad = true;
        await a.refreshInventory(false);
        assert.equal(a.states['camera.3.ptz.configurationKnown'], false);
        assert.equal(a.states['camera.3.streamConfigKnown'], false);
        assert.equal(a.states['camera.3.name'], 'Pool');
        assert.ok(requests.every(([m]) => m === 'GET'));
    } finally {
        server.closeAllConnections();
        server.close();
    }
});
