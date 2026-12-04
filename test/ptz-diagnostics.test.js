'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { inspect, diagnose } = require('../lib/ptz-diagnostics');
test('diagnostic exposes only PTZ-related paths and safe values, never credentials or model assumptions', () => {
    const result = inspect({
        IPCamInfo: [
            {
                ID: 0,
                Modelname: '5523-3W-Q',
                Password: 'secretvalue',
                SupportHumanDetect: 'True',
                N1: { Nonce: 'secretvalue' },
            },
            { ID: 1, Capabilities: { PTZ: true, Presets: [{ Id: 2, Name: 'private-name', Password: 'secretvalue' }] } },
        ],
    });
    const data = JSON.stringify(result);
    assert.match(data, /IPCamInfo.1.Capabilities.PTZ/);
    assert.match(data, /"value":true/);
    assert.match(data, /Presets/);
    assert.doesNotMatch(data, /secretvalue|private-name|5523|HumanDetect|Password|Nonce/);
    assert.deepEqual(inspect({ Modelname: '5523-3W-Q', SupportHumanDetect: true }), []);
});
test('only documented read endpoints are called; unknown result stays unknown even if candidate fields exist', async () => {
    const requests = [];
    const s = http.createServer((req, res) => {
        requests.push([req.method, req.url]);
        res.end(JSON.stringify({ PTZ: true, Preset: [1, 2], Password: 'dummy-secret' }));
    });
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    try {
        const r = await diagnose(
            { host: '127.0.0.1', httpPort: s.address().port },
            { inventory: [{ ID: 0 }], status: [{ ID: 0 }] },
        );
        assert.deepEqual(requests, [
            ['GET', '/netsdk/Channel'],
            ['GET', '/netsdk/Stat'],
        ]);
        assert.match(r.assessment, /unknown/);
        assert.doesNotMatch(JSON.stringify(r), /dummy-secret/);
        assert.equal(r.queries.channel.available, true);
    } finally {
        s.closeAllConnections();
        s.close();
    }
});
