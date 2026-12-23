'use strict';
// Tests for the findings of the ioBroker repository review (0.2.3)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { playerPage } = require('../lib/http');
const { summary } = require('../lib/camera-policy');
const { resolveName } = require('../lib/stream-info');

function loadAdapter() {
    class Fake extends EventEmitter {
        constructor() {
            super();
            this.namespace = 'eseecloud-local.0';
            this.objects = new Map();
            this.states = new Map();
            this.logs = [];
            this.log = {
                info: m => this.logs.push(['info', m]),
                warn: m => this.logs.push(['warn', m]),
                error: m => this.logs.push(['error', m]),
                debug: m => this.logs.push(['debug', m]),
            };
            this.config = { host: '192.168.1.10' };
        }
        async getObjectAsync(id) {
            return this.objects.get(id) || null;
        }
        async setObjectAsync(id, obj) {
            this.objects.set(id, structuredClone(obj));
        }
        async extendObjectAsync(id, obj) {
            const old = this.objects.get(id) || { common: {}, native: {} };
            this.objects.set(id, {
                ...old,
                ...obj,
                common: { ...old.common, ...obj.common },
                native: { ...old.native, ...obj.native },
            });
        }
        async getStateAsync(id) {
            return this.states.has(id) ? { val: this.states.get(id), ack: true } : null;
        }
        async setStateAsync(id, val) {
            this.states.set(id, val);
        }
        setState(id, val) {
            this.states.set(id, val);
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

test('channel name follows NVR/config name, but a name set by the user in the object tree is kept', async () => {
    const a = loadAdapter();
    const cam = { id: 2, name: 'Garage' };
    // Object from an older version: no autoName, name was always set by the adapter
    a.objects.set('camera.2', { type: 'channel', common: { name: 'Kamera 2' }, native: {} });
    await a.setChannelName(cam);
    assert.equal(a.objects.get('camera.2').common.name, 'Garage');
    assert.equal(a.objects.get('camera.2').native.autoName, 'Garage');
    // User renames the channel; a later NVR title must not overwrite it
    a.objects.get('camera.2').common.name = 'My garage camera';
    cam.name = 'Garage NVR';
    await a.setChannelName(cam);
    assert.equal(a.objects.get('camera.2').common.name, 'My garage camera');
});

test('quality written by the user survives a restart unless the configured default changed', async () => {
    const a = loadAdapter();
    a.objects.set('camera.1.quality', { type: 'state', common: {}, native: { configQuality: 'sd' } });
    a.states.set('camera.1.quality', 'hd');
    const cam = { id: 1, quality: 'sd' };
    await a.restoreQuality(cam, 'sd');
    assert.equal(cam.quality, 'hd');
    const changed = { id: 1, quality: 'hd' };
    a.states.set('camera.1.quality', 'sd');
    await a.restoreQuality(changed, 'hd');
    assert.equal(changed.quality, 'hd');
    assert.equal(a.objects.get('camera.1.quality').native.configQuality, 'hd');
});

test('ensureObject replaces technical or German default names, keeps names set by the user', async () => {
    const a = loadAdapter();
    a.objects.set('camera.1.hdFps', { type: 'state', common: { name: 'hdFps', role: 'value' }, native: {} });
    a.objects.set('camera.1.fps', { type: 'state', common: { name: 'Bilder pro Sekunde', role: 'value' }, native: {} });
    a.objects.set('camera', { type: 'channel', common: { name: 'Kameras' }, native: {} });
    const name = { en: 'X', de: 'Y' };
    await a.ensureObject('camera.1.hdFps', { type: 'state', common: { name, role: 'value' } });
    await a.ensureObject('camera.1.fps', { type: 'state', common: { name, role: 'value' } });
    await a.ensureObject('camera', { type: 'channel', common: { name } }, ['Kameras']);
    assert.deepEqual(a.objects.get('camera.1.hdFps').common.name, name);
    assert.equal(a.objects.get('camera.1.fps').common.name, 'Bilder pro Sekunde');
    assert.deepEqual(a.objects.get('camera').common.name, name);
});

test('info.connection needs a reachable port and an accepted login', () => {
    const a = loadAdapter();
    a.tcpOk = true;
    a.updateConnection();
    assert.equal(a.states.get('info.connection'), false);
    a.setAuth(true);
    assert.equal(a.states.get('info.connection'), true);
    a.setAuth(false);
    assert.equal(a.states.get('info.connection'), false);
    assert.ok(a.logs.some(([level, m]) => level === 'warn' && /rejected the login/.test(m)));
});

test('a channel search waits for a running HTTP refresh instead of starting the stream scan', async () => {
    const a = loadAdapter();
    let release;
    let calls = 0;
    a.readInventory = async () => {
        calls++;
        if (calls === 1) {
            await new Promise(r => (release = r));
            return true;
        }
        return true;
    };
    const periodic = a.refreshInventory(false);
    assert.equal(await a.refreshInventory(false), false, 'second periodic refresh is skipped');
    const scan = a.refreshInventory(true);
    release();
    assert.equal(await periodic, true);
    assert.equal(await scan, true, 'scan waited and read the list itself');
    assert.equal(calls, 2);
});

test('web player follows the system language and the admin table is translated', () => {
    const en = playerPage({ name: 'Cam', quality: 'sd' }, true, 'en');
    const de = playerPage({ name: 'Cam', quality: 'sd' }, true, 'de');
    assert.match(en, /<html lang="en">/);
    assert.match(en, />Fullscreen</);
    assert.match(de, /<html lang="de">/);
    assert.match(de, />Vollbild</);
    assert.doesNotMatch(en, /Vollbild|Gespeicherte|Anfahren/);
    const cams = new Map([[1, { id: 1, name: 'A', enabled: true, ptzAllowed: false, data: {} }]]);
    assert.match(summary(cams), /Channel/);
    assert.match(summary(cams, 'de'), /Kanal/);
});

test('old German default camera name is still treated as default', () => {
    assert.equal(resolveName(3, 'Kamera 3', 'Pool'), 'Pool');
    assert.equal(resolveName(3, 'Camera 3', ''), 'Camera 3');
    assert.equal(resolveName(3, 'Kamera 3', ''), 'Camera 3');
    assert.equal(resolveName(3, 'Garden', 'Pool'), 'Garden');
});

test('web player and admin table texts exist in all 11 ioBroker languages', () => {
    const { PLAYER, SUMMARY } = require('../lib/ui-text');
    const { LANGUAGES } = require('../lib/names');
    for (const table of [PLAYER, SUMMARY]) {
        for (const [key, list] of Object.entries(table)) {
            assert.equal(list.length, LANGUAGES.length, key);
            assert.ok(
                list.every(v => typeof v === 'string' && v.length && !v.includes('${')),
                key,
            );
        }
    }
    const cams = new Map([[1, { id: 1, name: 'A', enabled: true, ptzAllowed: true, data: {} }]]);
    for (const lang of LANGUAGES) {
        const html = playerPage({ name: 'Cam', quality: 'sd' }, true, lang);
        assert.match(html, new RegExp(`<html lang="${lang}">`));
        assert.doesNotMatch(html, /\$\{/, `placeholder left in ${lang}`);
        const script = html.split('<script>')[1].split('</script>')[0];
        assert.doesNotThrow(() => new Function(script), lang);
        assert.ok(summary(cams, lang).includes(SUMMARY.hChannel[LANGUAGES.indexOf(lang)]));
    }
    assert.match(playerPage({ name: 'Cam', quality: 'sd' }, true, 'de'), /Namen und Speicherstatus lokal in ioBroker/);
    assert.match(playerPage({ name: 'Cam', quality: 'sd' }, true, 'xx'), /<html lang="en">/);
});

test('adapter does not overwrite the js-controller property "connected"', () => {
    const a = loadAdapter();
    a.connected = 'db';
    a.tcpOk = true;
    a.setAuth(true);
    assert.equal(a.connected, 'db');
    assert.equal(a.nvrConnected, true);
});
