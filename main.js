'use strict';
const utils = require('@iobroker/adapter-core');
const http = require('node:http'),
    net = require('node:net'),
    os = require('node:os'),
    fs = require('node:fs/promises'),
    path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createVideo } = require('./lib/video');
const { makeHttp } = require('./lib/http');
const { PtzController, sendPtz } = require('./lib/ptz');
const { sendPreset, normalizeName } = require('./lib/presets');
const { useAdapter } = require('./lib/timers');
const {
    activationMode,
    ptzPolicy,
    capability,
    resolvePtz,
    effectiveEnabled,
    onlineState,
    summary,
} = require('./lib/camera-policy');
const { discoverChannel } = require('./lib/discovery');
const { readJson, normalizeInventory, normalizeStatus } = require('./lib/inventory');
const { diagnose } = require('./lib/ptz-diagnostics');
const { normalizeStream, normalizeEncode, resolveName, emptyStream } = require('./lib/stream-info');
const { setTimeout: delay } = require('node:timers/promises');
const run = promisify(execFile);
const fields = {
    nvrName: ['string', 'text'],
    streamConfigKnown: ['boolean', 'indicator'],
    streamCount: ['number', 'value'],
    hdResolution: ['string', 'text'],
    hdWidth: ['number', 'value'],
    hdHeight: ['number', 'value'],
    hdFps: ['number', 'value'],
    hdCodec: ['string', 'text'],
    hdBitrate: ['string', 'text'],
    sdResolution: ['string', 'text'],
    sdWidth: ['number', 'value'],
    sdHeight: ['number', 'value'],
    sdFps: ['number', 'value'],
    sdCodec: ['string', 'text'],
    sdBitrate: ['string', 'text'],
    configured: ['boolean', 'indicator'],
    inventoryKnown: ['boolean', 'indicator'],
    model: ['string', 'text'],
    protocol: ['string', 'text'],
    interfaceType: ['string', 'text'],
    firmware: ['string', 'text'],
    humanDetection: ['boolean', 'indicator'],
    faceDetection: ['boolean', 'indicator'],
    ptzCapability: ['string', 'text'],
    nvrOnline: ['boolean', 'indicator.connected'],
    nvrStatusKnown: ['boolean', 'indicator'],
    nvrStatus: ['string', 'text'],
    wifiSignal: ['number', 'value'],
    detected: ['boolean', 'indicator'],
    scanStatus: ['string', 'text'],
    scanError: ['string', 'text'],
    detectedQuality: ['string', 'text'],
    lastScan: ['number', 'value.time'],
    name: ['string', 'text'],
    enabled: ['boolean', 'indicator'],
    quality: ['string', 'text', true],
    online: ['boolean', 'indicator.connected'],
    streamOnline: ['boolean', 'indicator.connected'],
    active: ['boolean', 'indicator'],
    clients: ['number', 'value'],
    codec: ['string', 'text'],
    width: ['number', 'value'],
    height: ['number', 'value'],
    fps: ['number', 'value'],
    lastError: ['string', 'text'],
    streamUrl: ['string', 'url'],
    snapshotUrl: ['string', 'url.cam'],
    playerUrl: ['string', 'url'],
    ptzPlayerUrl: ['string', 'url'],
};
function bounded(value, min, max, def) {
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : def;
}
function validHost(h) {
    return typeof h === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(h);
}
function guessHost(nvr) {
    const first = nvr.split('.').slice(0, 3).join('.');
    const ips = Object.values(os.networkInterfaces())
        .flat()
        .filter(a => a && a.family === 'IPv4' && !a.internal)
        .map(a => a.address);
    return ips.find(ip => ip.startsWith(`${first}.`)) || ips[0] || '127.0.0.1';
}
class EseecloudLocal extends utils.Adapter {
    constructor(options = {}) {
        super({ ...options, name: 'eseecloud-local' });
        // All timers of the lib modules are created via the adapter and cleared by js-controller on unload
        useAdapter(this);
        this.cameras = new Map();
        this.sessions = new Map();
        this.stopping = false;
        this.scanning = false;
        this.scanReserved = 0;
        this.presetAbort = new AbortController();
        this.presetBusy = false;
        this.on('ready', () =>
            this.ready().catch(async e => {
                this.log.error(`Start fehlgeschlagen: ${e.message}`);
                // Stay idle without a restart loop; the user has to fix the configuration first.
                await this.shutdown().catch(() => {});
                await this.setStateAsync('info.connection', false, true).catch(() => {});
            }),
        );
        this.on('stateChange', (id, state) => this.onState(id, state).catch(e => this.log.warn(e.message)));
        this.on('message', obj => {
            if (obj?.command === 'cameraSummary' && obj.callback) {
                this.sendTo(obj.from, obj.command, summary(this.cameras), obj.callback);
            }
        });
        this.on('unload', cb => {
            this.shutdown()
                .catch(e => this.log.warn(`Beenden: ${e.message}`))
                .finally(() => cb());
        });
    }
    /**
     * Creates an object or updates its definition (type, role, read/write, states, ...) on upgrades.
     * A name changed by the user is kept.
     *
     * @param {string} id object id relative to the namespace
     * @param {{type: string, common: Record<string, unknown>, native?: object}} obj object definition
     */
    async ensureObject(id, obj) {
        const existing = await this.getObjectAsync(id);
        if (!existing) {
            await this.setObjectAsync(id, { native: {}, ...obj });
            return;
        }
        const common = { ...obj.common };
        delete common.name;
        const changed =
            existing.type !== obj.type ||
            Object.entries(common).some(([k, v]) => JSON.stringify(existing.common?.[k]) !== JSON.stringify(v));
        if (changed) {
            await this.extendObjectAsync(id, { type: obj.type, common });
        }
    }
    async getKey(control = false) {
        if (!control && this.config.accessKey) {
            if (!/^[A-Za-z0-9_-]{16,128}$/.test(this.config.accessKey)) {
                throw Error('Zugriffsschlüssel: 16–128 Zeichen A–Z, a–z, 0–9, _ oder -');
            }
            return this.config.accessKey;
        }
        const dir = utils.getAbsoluteInstanceDataDir(this);
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        const file = path.join(dir, control ? 'ptz.key' : 'stream.key');
        try {
            return (await fs.readFile(file, 'utf8')).trim();
        } catch (e) {
            if (e.code !== 'ENOENT') {
                throw e;
            }
            const key = randomBytes(32).toString('hex');
            await fs.writeFile(file, key, { mode: 0o600, flag: 'wx' });
            return key;
        }
    }
    async ready() {
        const c = this.config;
        await this.setStateAsync('info.connection', false, true);
        if (!c.host) {
            this.log.warn('Keine NVR-Adresse konfiguriert. Bitte in den Instanzeinstellungen eintragen.');
            return;
        }
        if (!validHost(c.host)) {
            throw Error('NVR Hostname/IP ungültig (IPv4 oder DNS-Name)');
        }
        this.port = bounded(c.port, 1, 65535, 10000);
        this.webPort = bounded(c.webPort, 1024, 65535, 8095);
        this.max = bounded(c.maxSessions, 1, 10, 2);
        this.outputFps = bounded(c.outputFps, 1, 15, 5);
        this.idleSeconds = bounded(c.idleSeconds, 5, 120, 15);
        this.publicHost = c.publicHost || guessHost(c.host);
        if (!validHost(this.publicHost)) {
            throw Error('ioBroker-IP/Hostname für URLs ungültig');
        }
        if (!['0.0.0.0', '127.0.0.1'].includes(c.bind) && !net.isIPv4(c.bind)) {
            throw Error('Bind-Adresse muss IPv4 sein');
        }
        this.key = await this.getKey();
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(this.key)) {
            throw Error('Gespeicherter Zugriffsschlüssel ungültig');
        }
        this.controlKey = await this.getKey(true);
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(this.controlKey) || this.controlKey === this.key) {
            throw Error('Ungültiger PTZ Zugriffsschlüssel');
        }
        this.ptz = new PtzController((channel, command, speed) =>
            sendPtz(
                { host: c.host, httpPort: bounded(c.nvrHttpPort, 1, 65535, 80), user: c.user, password: c.password },
                channel,
                command,
                speed,
            ),
        );
        this.ffmpeg = require('ffmpeg-static');
        if (!this.ffmpeg) {
            throw Error('ffmpeg-static unterstützt diese Plattform nicht');
        }
        await run(this.ffmpeg, ['-version'], { timeout: 10000 });
        const table = Array.isArray(c.cameras) ? c.cameras : [];
        await this.ensureObject('camera', { type: 'channel', common: { name: 'Kameras' }, native: {} });
        for (let i = 1; i <= 10; i++) {
            const row = table.find(x => Number(x.channel) === i) || {};
            const cam = {
                id: i,
                activationMode: activationMode(row),
                enabled: activationMode(row) === 'on',
                manualName: String(row.name || ''),
                name: resolveName(i, row.name, ''),
                quality: row.quality === 'hd' ? 'hd' : 'sd',
                data: {},
                ptzMode: ptzPolicy(row),
                ptzEvidence: 'unknown',
                ptzSpeed: 1,
            };
            const initialPtz = resolvePtz(cam, c);
            cam.ptzAllowed = initialPtz.allowed;
            this.cameras.set(i, cam);
            await this.ensureObject(`camera.${i}`, {
                type: 'channel',
                common: { name: cam.name },
                native: {},
            });
            await this.extendObjectAsync(`camera.${i}`, { common: { name: cam.name } });
            for (const [field, [type, role, write]] of Object.entries(fields)) {
                await this.ensureObject(`camera.${i}.${field}`, {
                    type: 'state',
                    common: {
                        name: field,
                        type,
                        role,
                        read: true,
                        write: !!write,
                        ...(field === 'quality' ? { states: { sd: 'SD', hd: 'HD' } } : {}),
                    },
                    native: {},
                });
            }
            await this.update(cam, {
                nvrName: '',
                ...this.streamFields(null),
                configured: false,
                inventoryKnown: false,
                model: '',
                protocol: '',
                interfaceType: '',
                firmware: '',
                humanDetection: false,
                faceDetection: false,
                ptzCapability: initialPtz.capability,
                nvrOnline: false,
                nvrStatusKnown: false,
                nvrStatus: '',
                wifiSignal: 0,
                detected: false,
                scanStatus: 'unchecked',
                scanError: '',
                detectedQuality: '',
                lastScan: 0,
                name: cam.name,
                enabled: cam.enabled,
                quality: cam.quality,
                online: false,
                streamOnline: false,
                active: false,
                clients: 0,
                codec: '',
                width: 0,
                height: 0,
                fps: 0,
                lastError: '',
                ...this.urls(cam),
            });
            await this.initPtz(cam);
            await this.initPresets(cam);
        }
        this.subscribeStates('camera.*.quality');
        this.subscribeStates('camera.*.ptz.*');
        // Explicit creation also covers upgrades of an existing instance.
        for (const obj of require('./io-package.json').instanceObjects.filter(x => x._id.startsWith('info.'))) {
            const { _id, ...definition } = obj;
            await this.ensureObject(_id, definition);
        }
        this.subscribeStates('info.scan');
        await this.setStateAsync('info.scan', false, true);
        await this.setStateAsync('info.scanning', false, true);
        await this.setStateAsync('info.scanProgress', 'Noch nicht geprüft', true);
        await this.setStateAsync('info.detectedCount', 0, true);
        await this.setStateAsync('info.ptzDiscovery', 'Noch nicht abgefragt', true);
        for (const [id, v] of Object.entries({
            inventoryAvailable: false,
            statusAvailable: false,
            configuredCount: 0,
            onlineCount: 0,
        })) {
            await this.setStateAsync(`info.${id}`, v, true);
        }
        this.server = http.createServer(
            makeHttp({
                key: this.key,
                controlKey: this.controlKey,
                cameras: this.cameras,
                acquire: (cam, q) => this.acquire(cam, q),
                ptz: (cam, cmd) => this.movePtz(cam, cmd),
                preset: (cam, action, slot, name) => this.doPreset(cam, action, slot, name),
            }),
        );
        this.server.on('error', e => {
            this.log.error(`HTTP-Server: ${e.message}`);
            this.shutdown();
        });
        this.server.requestTimeout = 30000;
        this.server.headersTimeout = 10000;
        this.server.maxConnections = 100;
        await new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(this.webPort, c.bind || '0.0.0.0', () => {
                this.server.removeListener('error', reject);
                resolve();
            });
        });
        this.log.info(
            `Lokaler Kamera-Webserver auf Port ${this.webPort}; ${[...this.cameras.values()].filter(x => x.enabled).length} Kameras aktiv. URLs unter camera.*.playerUrl.`,
        );
        this.probe();
        this.probeTimer = this.setInterval(() => this.probe(), 30000);
        if (c.autoScan !== false) {
            this.launchScan();
        }
        if (c.useInventory !== false) {
            this.inventoryTimer = this.setInterval(
                () => {
                    if (!this.scanning && !this.stopping) {
                        this.refreshInventory(false).catch(e => {
                            if (!this.stopping) {
                                this.log.warn(`HTTP-Status: ${e.message}`);
                            }
                        });
                    }
                },
                bounded(c.inventoryInterval, 10, 600, 30) * 1000,
            );
        }
    }
    urls(cam) {
        const base = `http://${this.publicHost}:${this.webPort}/k/${this.key}/camera/${cam.id}`;
        return cam.enabled
            ? {
                  streamUrl: `${base}/live.mjpeg`,
                  snapshotUrl: `${base}/snapshot.jpg`,
                  playerUrl: `${base}/player`,
                  ptzPlayerUrl: cam.ptzAllowed
                      ? `http://${this.publicHost}:${this.webPort}/k/${this.controlKey}/camera/${cam.id}/player`
                      : '',
              }
            : { streamUrl: '', snapshotUrl: '', playerUrl: '', ptzPlayerUrl: '' };
    }
    async update(cam, values) {
        const writes = [];
        for (const [k, v] of Object.entries(values)) {
            if (cam.data[k] === v) {
                continue;
            }
            cam.data[k] = v;
            writes.push(this.setStateAsync(`camera.${cam.id}.${k}`, v, true));
        }
        await Promise.all(writes);
    }
    aggregate(cam) {
        if (this.stopping) {
            return;
        }
        const ss = [...this.sessions.values()].filter(s => s.cam === cam);
        const display =
            ss.find(s => s.quality === cam.quality && s.status.online) ||
            ss.find(s => s.status.online) ||
            ss.find(s => s.quality === cam.quality) ||
            ss[0];
        const st = display?.status || {};
        this.update(cam, {
            active: ss.some(s => s.status.active),
            online: onlineState(
                cam,
                ss.some(s => s.status.online),
            ),
            streamOnline: ss.some(s => s.status.online),
            clients: ss.reduce((n, s) => n + (s.status.clients || 0), 0),
            ...(display
                ? {
                      codec: st.codec || '',
                      width: st.width || 0,
                      height: st.height || 0,
                      fps: st.fps || 0,
                      lastError: st.lastError || '',
                  }
                : {}),
        }).catch(e => this.log.warn(e.message));
    }
    acquire(cam, q) {
        if (this.stopping) {
            return null;
        }
        const id = `${cam.id}:${q}`;
        if (this.sessions.has(id)) {
            return this.sessions.get(id).video;
        }
        if (this.sessions.size + this.scanReserved >= this.max) {
            const idle = [...this.sessions.values()].find(s => !s.video.count());
            if (idle) {
                idle.video.stop();
            }
        }
        if (this.sessions.size + this.scanReserved >= this.max) {
            return null;
        }
        const session = { cam, quality: q, status: { active: true, online: false, clients: 0 } };
        const video = createVideo({
            config: {
                host: this.config.host,
                port: this.port,
                user: this.config.user || 'admin',
                password: this.config.password || '',
                channel: cam.id - 1,
                stream: q === 'hd' ? 0 : 1,
            },
            quality: q,
            ffmpeg: this.ffmpeg,
            outputFps: this.outputFps,
            idleSeconds: this.idleSeconds,
            onState: values => {
                Object.assign(session.status, values);
                this.aggregate(cam);
            },
            onStop: () => {
                this.sessions.delete(id);
                this.aggregate(cam);
            },
            log: msg => this.log.warn(`Kamera ${cam.id}: ${msg}`),
        });
        session.video = video;
        this.sessions.set(id, session);
        return video;
    }
    async onState(id, state) {
        if (!state || state.ack || this.stopping) {
            return;
        }
        if (id === `${this.namespace}.info.scan`) {
            await this.setStateAsync('info.scan', false, true);
            if (state.val === true) {
                this.launchScan();
            }
            return;
        }
        const preset = id.match(/\.camera\.(\d+)\.ptz\.preset\.(\d+)\.(name|goto|save|delete)$/);
        if (preset) {
            const cam = this.cameras.get(Number(preset[1])),
                slot = Number(preset[2]),
                action = preset[3];
            if (!cam || !cam.localPresets?.[slot - 1]) {
                return;
            }
            const base = `camera.${cam.id}.ptz.preset.${slot}`;
            if (action !== 'name') {
                await this.setStateAsync(`${base}.${action}`, false, true);
            }
            if (action === 'name' || state.val === true) {
                try {
                    await this.doPreset(
                        cam,
                        action === 'name' ? 'rename' : action,
                        slot,
                        action === 'name' ? state.val : undefined,
                    );
                } catch (e) {
                    if (action === 'name') {
                        await this.setStateAsync(`${base}.name`, cam.localPresets[slot - 1].name, true);
                    }
                    throw e;
                }
            }
            return;
        }
        const p = id.match(/\.camera\.(\d+)\.ptz\.(command|speed)$/);
        if (p) {
            const cam = this.cameras.get(Number(p[1]));
            if (!cam) {
                return;
            }
            if (p[2] === 'speed') {
                const n = Number(state.val);
                if (Number.isInteger(n) && n >= 1 && n <= 5) {
                    cam.ptzSpeed = n;
                }
                await this.setStateAsync(`camera.${cam.id}.ptz.speed`, cam.ptzSpeed, true);
            } else {
                await this.setStateAsync(`camera.${cam.id}.ptz.command`, '', true);
                if (state.val) {
                    await this.movePtz(cam, String(state.val));
                }
            }
            return;
        }
        const m = id.match(/\.camera\.(\d+)\.quality$/);
        if (!m) {
            return;
        }
        const cam = this.cameras.get(Number(m[1]));
        if (!cam) {
            return;
        }
        if (['sd', 'hd'].includes(state.val)) {
            cam.quality = state.val;
        }
        cam.data.quality = undefined;
        await this.update(cam, { quality: cam.quality });
        this.aggregate(cam);
    }
    async initPtz(cam) {
        const base = `camera.${cam.id}.ptz`;
        await this.ensureObject(base, { type: 'channel', common: { name: 'PTZ' }, native: {} });
        for (const [field, type, role, write, val, extra] of [
            ['allowed', 'boolean', 'indicator', false, cam.ptzAllowed, {}],
            [
                'command',
                'string',
                'text',
                true,
                '',
                { states: { '': '—', up: 'Oben', down: 'Unten', left: 'Links', right: 'Rechts', stop: 'Stopp' } },
            ],
            ['speed', 'number', 'level', true, 1, { min: 1, max: 5 }],
            ['lastError', 'string', 'text', false, '', {}],
            ['presetsAvailable', 'boolean', 'indicator', false, cam.ptzAllowed, {}],
            ['configurationKnown', 'boolean', 'indicator', false, false, {}],
            ['protocol', 'string', 'text', false, '', {}],
            ['nvrSpeed', 'number', 'value', false, 0, {}],
            ['tourActive', 'boolean', 'indicator', false, false, {}],
            ['tourCount', 'number', 'value', false, 0, {}],
            ['presetCount', 'number', 'value', false, 0, {}],
            ['presetSlots', 'string', 'json', false, '[]', {}],
            ['presets', 'string', 'json', false, '[]', {}],
        ]) {
            await this.ensureObject(`${base}.${field}`, {
                type: 'state',
                common: { name: field, type, role, read: true, write, ...extra },
                native: {},
            });
            await this.setStateAsync(`${base}.${field}`, val, true);
        }
    }
    async initPresets(cam) {
        const root = `camera.${cam.id}.ptz.preset`;
        cam.localPresets = [];
        await this.ensureObject(root, {
            type: 'channel',
            common: { name: 'Lokale Positionen' },
            native: {},
        });
        for (let slot = 1; slot <= 6; slot++) {
            const base = `${root}.${slot}`;
            await this.ensureObject(base, {
                type: 'channel',
                common: { name: `Position ${slot}` },
                native: {},
            });
            for (const [field, type, role, write, def, read = true] of [
                ['name', 'string', 'text', true, `Position ${slot}`],
                ['status', 'string', 'text', false, 'unknown'],
                ['goto', 'boolean', 'button', true, false, false],
                ['save', 'boolean', 'button', true, false, false],
                ['delete', 'boolean', 'button', true, false, false],
            ]) {
                await this.ensureObject(`${base}.${field}`, {
                    type: 'state',
                    common: { name: field, type, role, read, write },
                    native: {},
                });
                const old =
                    field === 'name' || field === 'status' ? await this.getStateAsync(`${base}.${field}`) : null;
                const value =
                    field === 'name'
                        ? normalizeName(old?.val, slot)
                        : field === 'status' && ['unknown', 'saved', 'deleted'].includes(old?.val)
                          ? old.val
                          : def;
                await this.setStateAsync(`${base}.${field}`, value, true);
                if (field === 'name') {
                    cam.localPresets.push({ slot, name: value, status: 'unknown' });
                }
                if (field === 'status') {
                    cam.localPresets[slot - 1].status = value;
                }
            }
        }
    }
    async doPreset(cam, action, slot, name) {
        if (this.stopping || !cam.enabled || !cam.ptzAllowed) {
            throw Error('PTZ nicht freigegeben');
        }
        const entry = Number.isInteger(slot) && cam.localPresets?.[slot - 1];
        if (!entry || !['rename', 'goto', 'save', 'delete'].includes(action)) {
            throw Error('Ungültige Position');
        }
        const base = `camera.${cam.id}.ptz.preset.${slot}`;
        if (this.presetBusy || this.ptz.running.has(cam.id)) {
            throw Error('PTZ beschäftigt');
        }
        this.presetBusy = true;
        cam.presetBusy = true;
        try {
            if (action !== 'rename') {
                await sendPreset(
                    {
                        host: this.config.host,
                        port: this.port,
                        user: this.config.user || 'admin',
                        password: this.config.password || '',
                    },
                    cam.id,
                    slot,
                    action,
                    { signal: this.presetAbort.signal },
                );
                if (action === 'save' || action === 'delete') {
                    entry.status = action === 'save' ? 'saved' : 'deleted';
                    await this.setStateAsync(`${base}.status`, entry.status, true);
                }
            }
            if (action === 'rename' || (action === 'save' && typeof name === 'string')) {
                entry.name = normalizeName(name, slot);
                await this.setStateAsync(`${base}.name`, entry.name, true);
            }
            await this.setStateAsync(`camera.${cam.id}.ptz.lastError`, '', true);
            return cam.localPresets;
        } catch (e) {
            if (action === 'save' || action === 'delete') {
                entry.status = 'unknown';
                await this.setStateAsync(`${base}.status`, 'unknown', true);
            }
            await this.setStateAsync(`camera.${cam.id}.ptz.lastError`, e.message, true);
            throw e;
        } finally {
            this.presetBusy = false;
            cam.presetBusy = false;
        }
    }
    async movePtz(cam, cmd) {
        if (this.stopping || !cam.enabled || !cam.ptzAllowed) {
            throw Error('PTZ nicht freigegeben');
        }
        if (cam.presetBusy && cmd !== 'stop') {
            throw Error('Positionssteuerung beschäftigt');
        }
        try {
            await this.ptz.move(cam.id, cmd, cam.ptzSpeed, 500);
            if (!this.stopping) {
                await this.setStateAsync(`camera.${cam.id}.ptz.lastError`, '', true);
            }
        } catch (e) {
            if (!this.stopping) {
                await this.setStateAsync(`camera.${cam.id}.ptz.lastError`, e.message, true);
            }
            throw e;
        }
    }
    launchScan() {
        if (this.scanning || this.stopping) {
            return;
        }
        this.runScan().catch(e => {
            if (!this.stopping) {
                this.log.warn(`Kanalsuche: ${e.message}`);
            }
        });
    }
    async runScan() {
        if (this.config.useInventory !== false) {
            this.scanning = true;
            try {
                await this.setStateAsync('info.scanning', true, true);
                await this.setStateAsync('info.scanProgress', 'Lese NVR-Kameraliste', true);
                if (await this.refreshInventory(true)) {
                    return;
                }
            } finally {
                this.scanning = false;
                if (!this.stopping) {
                    await this.setStateAsync('info.scanning', false, true);
                }
            }
        }
        if (!this.stopping) {
            await this.scanCameras();
        }
    }
    streamFields(config) {
        const v = { streamConfigKnown: Boolean(config), streamCount: config?.streamCount || 0 };
        for (const q of ['hd', 'sd']) {
            for (const [key, value] of Object.entries(config?.[q] || emptyStream())) {
                v[q + key[0].toUpperCase() + key.slice(1)] = value;
            }
        }
        return v;
    }
    async refreshMetadata(config, signal, rows) {
        let details, encoded;
        const results = await Promise.allSettled([
            readJson(config, 'stream', { signal }),
            readJson(config, 'encode', { signal }),
        ]);
        if (this.stopping) {
            return;
        }
        try {
            if (results[0].status === 'fulfilled') {
                details = normalizeStream(results[0].value);
            }
        } catch (e) {
            this.log.warn(`NVR Stream-Konfiguration: ${e.message}`);
        }
        try {
            if (results[1].status === 'fulfilled') {
                encoded = normalizeEncode(results[1].value);
            }
        } catch (e) {
            this.log.warn(`NVR Encoder-Konfiguration: ${e.message}`);
        }
        for (const cam of this.cameras.values()) {
            if (this.stopping) {
                return;
            }
            const configured = rows?.get(cam.id)?.configured ?? cam.data.configured;
            const name = details?.names.get(cam.id);
            if (name !== undefined) {
                const next = resolveName(cam.id, cam.manualName ?? '', name);
                if (next !== cam.name) {
                    cam.name = next;
                    await this.extendObjectAsync?.(`camera.${cam.id}`, { common: { name: next } });
                }
                await this.update(cam, { nvrName: name, name: cam.name });
            }
            const enc = configured ? encoded?.get(cam.id) : null;
            await this.update(cam, this.streamFields(enc));
            // Never interpret the existence of PTZ configuration or preset slots as a hardware capability.
            const p = configured ? details?.ptz.get(cam.id) : null;
            const values = {
                configurationKnown: Boolean(p),
                protocol: p?.protocol || '',
                nvrSpeed: p?.nvrSpeed || 0,
                tourActive: p?.tourActive || false,
                tourCount: p?.tourCount || 0,
                presetCount: p?.presets.length || 0,
                presetSlots: JSON.stringify(p?.slots || []),
                presets: JSON.stringify(p?.presets || []),
            };
            cam.ptzConfig = p || null;
            for (const [k, v] of Object.entries(values)) {
                cam.ptzData ??= {};
                if (cam.ptzData[k] !== v) {
                    await this.setStateAsync(`camera.${cam.id}.ptz.${k}`, v, true);
                    cam.ptzData[k] = v;
                }
            }
        }
    }
    async refreshInventory(isScan) {
        if (this.stopping || this.inventoryBusy) {
            return false;
        }
        this.inventoryBusy = true;
        const controller = new AbortController();
        this.inventoryController = controller;
        const config = {
            host: this.config.host,
            httpPort: bounded(this.config.nvrHttpPort, 1, 65535, 80),
            user: this.config.user || 'admin',
            password: this.config.password || '',
        };
        try {
            let rows, stats, rawInventory, rawStatus;
            try {
                rawInventory = await readJson(config, 'inventory', { signal: controller.signal });
                rows = normalizeInventory(rawInventory);
            } catch (e) {
                if (!this.stopping && isScan) {
                    this.log.warn(`HTTP-Kameraliste nicht verfügbar; verwende Streamsuche: ${e.message}`);
                }
            }
            if (this.stopping) {
                return false;
            }
            try {
                rawStatus = await readJson(config, 'status', { signal: controller.signal });
                stats = normalizeStatus(rawStatus);
            } catch (e) {
                if (!this.stopping && isScan) {
                    this.log.warn(`HTTP-Kamerastatus nicht verfügbar: ${e.message}`);
                }
            }
            if (this.stopping) {
                return false;
            }
            let count = 0,
                onlineCount = 0;
            for (const cam of this.cameras.values()) {
                const row = rows?.get(cam.id),
                    st = stats?.get(cam.id);
                const allowed = cam.id <= bounded(this.config.scanChannels, 1, 10, 10);
                if (row?.configured) {
                    count++;
                    if (st?.nvrOnline) {
                        onlineCount++;
                    }
                }
                if (row) {
                    cam.enabled = effectiveEnabled(cam, this.config, row.configured);
                    cam.ptzEvidence = capability(row);
                    const ptz = resolvePtz(cam, this.config);
                    cam.ptzAllowed = ptz.allowed;
                    await this.update(cam, {
                        ...row,
                        ptzCapability: ptz.capability,
                        inventoryKnown: true,
                        detected: allowed && row.configured,
                        scanStatus: allowed ? (row.configured ? 'configured' : 'free') : 'unchecked',
                        scanError: '',
                        lastScan: Date.now(),
                        enabled: cam.enabled,
                        ...this.urls(cam),
                    });
                    await this.setStateAsync(`camera.${cam.id}.ptz.allowed`, cam.ptzAllowed, true);
                    await this.setStateAsync(`camera.${cam.id}.ptz.presetsAvailable`, cam.ptzAllowed, true);
                    if (!cam.enabled) {
                        for (const session of [...this.sessions.values()]) {
                            if (session.cam === cam) {
                                session.video.stop();
                            }
                        }
                    }
                } else {
                    await this.update(cam, { inventoryKnown: false });
                }
                await this.update(
                    cam,
                    st || { nvrStatusKnown: false, nvrOnline: false, nvrStatus: 'unavailable', wifiSignal: 0 },
                );
                await this.update(cam, { online: onlineState(cam, cam.data.streamOnline) });
            }
            await this.setStateAsync('info.inventoryAvailable', Boolean(rows), true);
            await this.setStateAsync('info.statusAvailable', Boolean(stats), true);
            await this.setStateAsync('info.configuredCount', count, true);
            await this.setStateAsync('info.onlineCount', onlineCount, true);
            if (rows) {
                const detected = [...rows].filter(
                    ([id, r]) => id <= bounded(this.config.scanChannels, 1, 10, 10) && r.configured,
                ).length;
                await this.setStateAsync('info.detectedCount', detected, true);
                const msg = `NVR: ${count} konfiguriert, ${stats ? onlineCount : '?'} online`;
                await this.setStateAsync('info.scanProgress', msg, true);
                if (isScan) {
                    this.log.info(msg);
                }
            }
            if (!this.stopping) {
                await this.refreshMetadata(config, controller.signal, rows);
            }
            if (isScan && !this.stopping) {
                const report = await diagnose(
                    config,
                    { inventory: rawInventory, status: rawStatus },
                    { signal: controller.signal },
                );
                if (!this.stopping) {
                    await this.setStateAsync('info.ptzDiscovery', JSON.stringify(report, null, 2), true);
                }
            }
            return Boolean(rows);
        } finally {
            this.inventoryBusy = false;
            this.inventoryController = null;
        }
    }
    async scanCameras() {
        this.scanning = true;
        const controller = new AbortController();
        this.scanController = controller;
        const maxChannel = bounded(this.config.scanChannels, 1, 10, 10),
            timeoutMs = bounded(this.config.scanTimeout, 5, 30, 10) * 1000;
        let count = 0,
            summary = '',
            aborted = false;
        try {
            await this.setStateAsync('info.scanning', true, true);
            await this.setStateAsync('info.detectedCount', 0, true);
            for (const cam of this.cameras.values()) {
                if (cam.id > maxChannel) {
                    await this.update(cam, {
                        detected: false,
                        scanStatus: 'unchecked',
                        scanError: 'Nicht im Suchbereich',
                        detectedQuality: '',
                        lastScan: 0,
                    });
                    continue;
                }
                await this.update(cam, {
                    detected: false,
                    scanStatus: 'pending',
                    scanError: '',
                    detectedQuality: '',
                    lastScan: 0,
                });
            }
            for (let id = 1; id <= maxChannel && !this.stopping; id++) {
                const cam = this.cameras.get(id);
                await this.setStateAsync('info.scanProgress', `Prüfe Kamera ${id}/${maxChannel}`, true);
                // Give existing viewers priority. An active stream is already sufficient evidence.
                let result;
                while (!this.stopping) {
                    const existing = [...this.sessions.values()].find(s => s.cam === cam && s.status.online);
                    if (existing) {
                        result = { kind: 'found', quality: existing.quality, meta: existing.status };
                        break;
                    }
                    if (this.sessions.size + this.scanReserved < this.max) {
                        break;
                    }
                    // Release an idle decoder rather than interrupt a viewer.
                    const idle = [...this.sessions.values()].find(s => !s.video.count());
                    if (idle) {
                        idle.video.stop();
                        continue;
                    }
                    await this.setStateAsync(
                        'info.scanProgress',
                        `Kamera ${id}/${maxChannel}: warte auf freien Streamplatz`,
                        true,
                    );
                    await delay(500, undefined, { signal: controller.signal });
                }
                if (this.stopping) {
                    break;
                }
                await this.update(cam, { scanStatus: 'scanning' });
                if (!result) {
                    // Recheck the slot after awaited state updates; no await between reservation and probe.
                    while (this.sessions.size + this.scanReserved >= this.max && !this.stopping) {
                        await delay(500, undefined, { signal: controller.signal });
                    }
                    if (this.stopping) {
                        break;
                    }
                    this.scanReserved = 1;
                    try {
                        result = await discoverChannel(
                            {
                                host: this.config.host,
                                port: this.port,
                                user: this.config.user || 'admin',
                                password: this.config.password || '',
                                channel: id - 1,
                            },
                            { timeoutMs, signal: controller.signal },
                        );
                    } finally {
                        this.scanReserved = 0;
                    }
                }
                if (this.stopping || result.kind === 'cancelled') {
                    break;
                }
                if (result.kind === 'found') {
                    count++;
                    const auto = this.config.autoActivate !== false;
                    if (auto && !cam.enabled && cam.activationMode !== 'off') {
                        cam.enabled = true;
                        cam.quality = result.quality;
                    }
                    const ptz = resolvePtz(cam, this.config);
                    cam.ptzAllowed = ptz.allowed;
                    await this.setStateAsync(`camera.${cam.id}.ptz.allowed`, cam.ptzAllowed, true);
                    await this.setStateAsync(`camera.${cam.id}.ptz.presetsAvailable`, cam.ptzAllowed, true);
                    const m = result.meta || {};
                    const idle = ![...this.sessions.values()].some(s => s.cam === cam);
                    await this.update(cam, {
                        detected: true,
                        scanStatus: 'found',
                        scanError: '',
                        detectedQuality: result.quality,
                        lastScan: Date.now(),
                        enabled: cam.enabled,
                        ptzCapability: ptz.capability,
                        quality: cam.quality,
                        ...(idle
                            ? { codec: m.codec || '', width: m.width || 0, height: m.height || 0, fps: m.fps || 0 }
                            : {}),
                        ...this.urls(cam),
                    });
                    await this.setStateAsync('info.detectedCount', count, true);
                    this.log.info(
                        `Kamera ${id} erkannt: ${result.quality.toUpperCase()}, ${m.codec || '?'} ${m.width || 0}x${m.height || 0}`,
                    );
                } else {
                    await this.update(cam, {
                        detected: false,
                        scanStatus: result.kind,
                        scanError: result.error || '',
                        lastScan: Date.now(),
                    });
                    if (result.kind === 'authError' || result.kind === 'unreachable') {
                        summary = `Suche abgebrochen bei Kamera ${id}: ${result.error}`;
                        aborted = true;
                        this.log.warn(summary);
                        break;
                    }
                    this.log.info(`Kamera ${id}: kein Videostream bestätigt (${result.error || 'unbekannt'})`);
                }
                // Allow the NVR to release the closed WebSocket session.
                await delay(350, undefined, { signal: controller.signal });
            }
            if (!this.stopping) {
                if (aborted) {
                    for (const cam of this.cameras.values()) {
                        if (cam.data.scanStatus === 'pending') {
                            await this.update(cam, { scanStatus: 'unchecked', scanError: 'Suche vorzeitig beendet' });
                        }
                    }
                }
                const msg = summary || `Suche beendet: ${count} von ${maxChannel} Kanälen bestätigt`;
                await this.setStateAsync('info.scanProgress', msg, true);
                this.log.info(msg);
            }
        } catch (e) {
            if (!this.stopping) {
                await this.setStateAsync('info.scanProgress', `Suche fehlgeschlagen: ${e.message}`, true);
                throw e;
            }
        } finally {
            this.scanReserved = 0;
            this.scanning = false;
            this.scanController = null;
            if (!this.stopping) {
                await this.setStateAsync('info.scanning', false, true);
            }
        }
    }
    probe() {
        if (this.stopping) {
            return;
        }
        const s = net.createConnection({ host: this.config.host, port: this.port });
        this.probeSocket = s;
        let done = false;
        const finish = ok => {
            if (done) {
                return;
            }
            done = true;
            s.destroy();
            if (!this.stopping) {
                this.setState('info.connection', ok, true);
            }
        };
        s.setTimeout(3000);
        s.on('connect', () => finish(true));
        s.on('error', () => finish(false));
        s.on('timeout', () => finish(false));
    }
    async shutdown() {
        if (this.stopping) {
            return;
        }
        this.stopping = true;
        this.presetAbort.abort();
        this.scanController?.abort();
        this.inventoryController?.abort();
        this.clearInterval(this.inventoryTimer);
        this.clearInterval(this.probeTimer);
        this.probeSocket?.destroy();
        for (const s of [...this.sessions.values()]) {
            s.video.stop();
        }
        this.server?.close();
        this.server?.closeAllConnections?.();
        this.setState('info.connection', false, true);
        await this.ptz?.close();
    }
}
if (require.main !== module) {
    module.exports = options => new EseecloudLocal(options);
} else {
    new EseecloudLocal();
}
