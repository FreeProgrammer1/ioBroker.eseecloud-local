'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { normalizeInventory, normalizeStatus, readJson } = require('../lib/inventory');
const fixture = Array.from({ length: 10 }, (_, ID) => ({
    ID,
    Enable: ID < 8 ? 'True' : 'False',
    Modelname: ID < 4 ? '5523-3W-Q' : 'IPCAM',
    Protocolname: ID === 5 ? 'ONVIF' : 'N1',
    InterfaceType: ID === 5 ? 'Wired' : 'Wireless',
    SupportHumanDetect: ID < 4 ? 'True' : 'False',
    Password: 'test-secret',
    N1: { Nonce: 'test-nonce' },
}));
test('NVR inventory maps zero-based channels, retains offline cameras and excludes credentials', () => {
    const r = normalizeInventory(fixture);
    assert.equal(r.size, 10);
    assert.equal([...r.values()].filter((x) => x.configured).length, 8);
    assert.equal(r.get(6).protocol, 'ONVIF');
    assert.equal(r.get(9).configured, false);
    assert.equal(r.get(1).ptzCapability, 'unknown');
    assert.equal(r.get(1).humanDetection, true);
    assert.doesNotMatch(JSON.stringify([...r]), /test-secret|test-nonce|Password|Nonce/);
    assert.deepEqual(normalizeInventory({ IPCamInfo: fixture }), r);
});
test('NVR status separates online, unavailable, updating and failed', () => {
    const r = normalizeStatus([
        { ID: 2, Status: 'Connect success', StatusOnline: 1, WifiSignal: '32' },
        { ID: 5, Status: 'Updating', StatusOnline: 2, WifiSignal: '0' },
        { ID: 0, Status: 'Connect Failed', StatusOnline: 2, WifiSignal: '0' },
    ]);
    assert.equal(r.get(3).nvrOnline, true);
    assert.equal(r.get(3).wifiSignal, 32);
    assert.equal(r.get(6).nvrOnline, false);
    assert.equal(r.get(6).nvrStatus, 'Updating');
    assert.equal(r.get(1).nvrStatusKnown, true);
});
test('Invalid inventory is rejected rather than mistaken for no cameras', () => {
    for (const r of [
        [],
        {},
        [{ ID: 0 }],
        [
            { ID: 0, Enable: true },
            { ID: 0, Enable: false },
        ],
        [{ ID: 10, Enable: true }],
    ]) {
        assert.throws(() => normalizeInventory(r));
    }
});
test('HTTP inventory is read only with basic auth and rejects non-JSON, redirects and unknown paths', async () => {
    let mode = 'ok';
    const server = http.createServer((req, res) => {
        assert.equal(req.method, 'GET');
        assert.equal(req.url, '/netsdk/Channel/IPCamInfo');
        assert.equal(req.headers.authorization, 'Basic ' + Buffer.from('admin:test').toString('base64'));
        if (mode === 'redirect') {
            res.writeHead(302, { Location: 'http://example.invalid/' });
            return res.end();
        }
        res.end(mode === 'ok' ? JSON.stringify(fixture) : '<html>');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const cfg = { host: '127.0.0.1', httpPort: server.address().port, user: 'admin', password: 'test' };
    try {
        assert.equal((await readJson(cfg, 'inventory')).length, 10);
        mode = 'bad';
        await assert.rejects(readJson(cfg, 'inventory'), /JSON/);
        mode = 'redirect';
        await assert.rejects(readJson(cfg, 'inventory'), /302/);
        assert.throws(() => readJson(cfg, 'ptz'));
    } finally {
        await new Promise((r) => server.close(r));
    }
});
