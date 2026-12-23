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
const { supportedLanguage } = require('./lib/ui-text');
// Exit code for a start failure that the user has to fix (js-controller does not restart the instance)
const EXIT_START_FAILED = utils.EXIT_CODES?.ADAPTER_REQUESTED_TERMINATION ?? 11;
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
const { cameraStateNames, ptzStateNames, presetStateNames, channelNames, toI18n, nameOf } = require('./lib/names');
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
    nvrOnline: ['boolean', 'indicator'],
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
    online: ['boolean', 'indicator'],
    unreachable: ['boolean', 'indicator.maintenance.unreach'],
    streamOnline: ['boolean', 'indicator'],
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
        this.lang = 'en';
        this.tcpOk = false;
        // null = credentials not verified yet, true = login confirmed, false = login rejected
        this.authOk = null;
        this.on('ready', () =>
            this.ready().catch(async e => {
                this.log.error(`Start failed: ${e.message}`);
                await this.shutdown().catch(() => {});
                // Do not keep an instance running that does nothing; the configuration has to be fixed first.
                if (typeof this.terminate === 'function') {
                    this.terminate(`Start failed: ${e.message}`, EXIT_START_FAILED);
                }
            }),
        );
        this.on('stateChange', (id, state) => this.onState(id, state).catch(e => this.log.warn(e.message)));
        this.on('message', obj => {
            if (obj?.command === 'cameraSummary' && obj.callback) {
                this.sendTo(obj.from, obj.command, summary(this.cameras, this.lang), obj.callback);
            }
        });
        this.on('unload', cb => {
            // js-controller refuses new adapter timers during unload. The final PTZ STOP still needs its
            // timeout, so the lib modules use Node.js timers from now on (all of them are cleared in shutdown()).
            useAdapter(null);
            this.shutdown()
                .catch(e => this.log.warn(`Unload: ${e.message}`))
                .finally(() => cb());
        });
    }
    /**
     * Creates an object or updates its definition (type, role, read/write, states, ...) on upgrades.
     * A name changed by the user is kept. Names set by older versions (technical id or German text)
     * are replaced by the current translated name.
     *
     * @param {string} id object id relative to the namespace
     * @param {{type: string, common: Record<string, unknown>, native?: object}} obj object definition
     * @param {string[]} [legacyNames] names set by older versions
     */
    async ensureObject(id, obj, legacyNames = []) {
        const existing = await this.getObjectAsync(id);
        if (!existing) {
            await this.setObjectAsync(id, { native: {}, ...obj });
            return;
        }
        const common = { ...obj.common };
        const oldName = existing.common?.name;
        const ownName =
            oldName === undefined ||
            oldName === id.split('.').pop() ||
            legacyNames.includes(oldName) ||
            (typeof oldName === 'object' && oldName !== null);
        if (!ownName || JSON.stringify(oldName) === JSON.stringify(common.name)) {
            delete common.name;
        }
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
                throw Error('Access key: 16-128 characters A-Z, a-z, 0-9, _ or -');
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
        try {
            const system = await this.getForeignObjectAsync('system.config');
            this.lang = supportedLanguage(system?.common?.language);
        } catch {
            this.lang = 'en';
        }
        if (!c.host) {
            this.log.warn('No NVR address configured. Please enter it in the instance settings.');
            return;
        }
        if (!validHost(c.host)) {
            throw Error('Invalid NVR hostname/IP (IPv4 address or DNS name)');
        }
        this.port = bounded(c.port, 1, 65535, 10000);
        this.webPort = bounded(c.webPort, 1024, 65535, 8095);
        this.max = bounded(c.maxSessions, 1, 10, 2);
        this.outputFps = bounded(c.outputFps, 1, 15, 5);
        this.idleSeconds = bounded(c.idleSeconds, 5, 120, 15);
        this.publicHost = c.publicHost || guessHost(c.host);
        if (!validHost(this.publicHost)) {
            throw Error('Invalid ioBroker IP/hostname for URLs');
        }
        if (!['0.0.0.0', '127.0.0.1'].includes(c.bind) && !net.isIPv4(c.bind)) {
            throw Error('Bind address must be an IPv4 address');
        }
        this.key = await this.getKey();
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(this.key)) {
            throw Error('Stored access key is invalid');
        }
        this.controlKey = await this.getKey(true);
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(this.controlKey) || this.controlKey === this.key) {
            throw Error('Invalid PTZ access key');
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
            throw Error('ffmpeg-static does not support this platform');
        }
        await run(this.ffmpeg, ['-version'], { timeout: 10000 });
        const table = Array.isArray(c.cameras) ? c.cameras : [];
        await this.ensureObject(
            'camera',
            { type: 'channel', common: { name: toI18n(channelNames.cameras) }, native: {} },
            ['Kameras'],
        );
        for (let i = 1; i <= 10; i++) {
            const row = table.find(x => Number(x.channel) === i) || {};
            const configQuality = row.quality === 'hd' ? 'hd' : 'sd';
            const cam = {
                id: i,
                activationMode: activationMode(row),
                enabled: activationMode(row) === 'on',
                manualName: String(row.name || ''),
                name: resolveName(i, row.name, ''),
                quality: configQuality,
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
                native: { autoName: cam.name },
            });
            await this.setChannelName(cam);
            for (const [field, [type, role, write]] of Object.entries(fields)) {
                await this.ensureObject(`camera.${i}.${field}`, {
                    type: 'state',
                    common: {
                        name: nameOf(cameraStateNames, field),
                        type,
                        role,
                        read: true,
                        write: !!write,
                        ...(field === 'quality' ? { states: { sd: 'SD', hd: 'HD' } } : {}),
                    },
                    native: {},
                });
            }
            await this.restoreQuality(cam, configQuality);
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
        await this.setStateAsync('info.scanProgress', 'Not checked yet', true);
        await this.setStateAsync('info.detectedCount', 0, true);
        await this.setStateAsync('info.ptzDiscovery', 'Not queried yet', true);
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
                lang: () => this.lang,
            }),
        );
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
        // Errors after a successful start: stop everything and let js-controller restart the instance.
        this.server.on('error', e => {
            this.log.error(`HTTP server: ${e.message}`);
            this.shutdown()
                .catch(() => {})
                .finally(() => {
                    if (typeof this.restart === 'function') {
                        this.restart();
                    }
                });
        });
        await this.registerWebPort(c.bind);
        this.log.info(
            `Local camera web server on port ${this.webPort}; ${[...this.cameras.values()].filter(x => x.enabled).length} cameras active. URLs in camera.*.playerUrl.`,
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
                                this.log.warn(`HTTP status: ${e.message}`);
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
        if ('online' in values) {
            values = { ...values, unreachable: !values.online };
        }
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
        if (ss.some(s => s.status.online)) {
            this.setAuth(true);
        } else if (ss.some(s => /^NVR login rejected/.test(s.status.lastError || ''))) {
            this.setAuth(false);
        }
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
            log: msg => this.log.warn(`Camera ${cam.id}: ${msg}`),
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
        // Keep the speed chosen by the user across restarts
        const speed = await this.getStateAsync(`${base}.speed`);
        if (Number.isInteger(speed?.val) && speed.val >= 1 && speed.val <= 5) {
            cam.ptzSpeed = speed.val;
        }
        for (const [field, type, role, write, val, extra] of [
            ['allowed', 'boolean', 'indicator', false, cam.ptzAllowed, {}],
            [
                'command',
                'string',
                'text',
                true,
                '',
                { states: { '': '—', up: 'Up', down: 'Down', left: 'Left', right: 'Right', stop: 'Stop' } },
            ],
            ['speed', 'number', 'level', true, cam.ptzSpeed, { min: 1, max: 5 }],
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
                common: { name: nameOf(ptzStateNames, field), type, role, read: true, write, ...extra },
                native: {},
            });
            await this.setStateAsync(`${base}.${field}`, val, true);
        }
    }
    async initPresets(cam) {
        const root = `camera.${cam.id}.ptz.preset`;
        cam.localPresets = [];
        await this.ensureObject(
            root,
            {
                type: 'channel',
                common: { name: toI18n(channelNames.localPresets) },
                native: {},
            },
            ['Lokale Positionen', 'Local presets'],
        );
        for (let slot = 1; slot <= 6; slot++) {
            const base = `${root}.${slot}`;
            await this.ensureObject(
                base,
                {
                    type: 'channel',
                    common: { name: toI18n(channelNames.preset, ` ${slot}`) },
                    native: {},
                },
                [`Position ${slot}`, `Preset ${slot}`],
            );
            for (const [field, type, role, write, def, read = true] of [
                ['name', 'string', 'text', true, `Position ${slot}`],
                ['status', 'string', 'text', false, 'unknown'],
                ['goto', 'boolean', 'button', true, false, false],
                ['save', 'boolean', 'button', true, false, false],
                ['delete', 'boolean', 'button', true, false, false],
            ]) {
                await this.ensureObject(`${base}.${field}`, {
                    type: 'state',
                    common: { name: nameOf(presetStateNames, field), type, role, read, write },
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
            throw Error('PTZ not enabled');
        }
        const entry = Number.isInteger(slot) && cam.localPresets?.[slot - 1];
        if (!entry || !['rename', 'goto', 'save', 'delete'].includes(action)) {
            throw Error('Invalid preset');
        }
        const base = `camera.${cam.id}.ptz.preset.${slot}`;
        if (this.presetBusy || this.ptz.running.has(cam.id)) {
            throw Error('PTZ busy');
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
            throw Error('PTZ not enabled');
        }
        if (cam.presetBusy && cmd !== 'stop') {
            throw Error('Preset control busy');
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
                this.log.warn(`Channel search: ${e.message}`);
            }
        });
    }
    async runScan() {
        if (this.config.useInventory !== false) {
            this.scanning = true;
            try {
                await this.setStateAsync('info.scanning', true, true);
                await this.setStateAsync('info.scanProgress', 'Reading NVR camera list', true);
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
            this.log.warn(`NVR stream configuration: ${e.message}`);
        }
        try {
            if (results[1].status === 'fulfilled') {
                encoded = normalizeEncode(results[1].value);
            }
        } catch (e) {
            this.log.warn(`NVR encoder configuration: ${e.message}`);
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
                    await this.setChannelName(cam);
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
            for (const [k, v] of Object.entries(values)) {
                cam.ptzData ??= {};
                if (cam.ptzData[k] !== v) {
                    await this.setStateAsync(`camera.${cam.id}.ptz.${k}`, v, true);
                    cam.ptzData[k] = v;
                }
            }
        }
    }
    /**
     * Reads camera list, status and metadata from the NVR HTTP interface.
     * A periodic refresh is skipped while another refresh runs; a channel search waits for it
     * instead, so a running refresh is not mistaken for "HTTP list not available".
     *
     * @param {boolean} isScan called by the channel search
     * @returns {Promise<boolean>} true if the camera list was read
     */
    async refreshInventory(isScan) {
        if (this.stopping) {
            return false;
        }
        if (this.inventoryRun) {
            if (!isScan) {
                return false;
            }
            await this.inventoryRun.catch(() => {});
            if (this.stopping) {
                return false;
            }
        }
        this.inventoryRun = this.readInventory(isScan);
        try {
            return await this.inventoryRun;
        } finally {
            this.inventoryRun = null;
        }
    }
    async readInventory(isScan) {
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
            const authErrors = [];
            try {
                rawInventory = await readJson(config, 'inventory', { signal: controller.signal });
                rows = normalizeInventory(rawInventory);
            } catch (e) {
                authErrors.push(/^NVR HTTP 40[13]$/.test(e.message));
                if (!this.stopping && isScan) {
                    this.log.warn(`HTTP camera list not available, using stream search: ${e.message}`);
                }
            }
            if (this.stopping) {
                return false;
            }
            try {
                rawStatus = await readJson(config, 'status', { signal: controller.signal });
                stats = normalizeStatus(rawStatus);
            } catch (e) {
                authErrors.push(/^NVR HTTP 40[13]$/.test(e.message));
                if (!this.stopping && isScan) {
                    this.log.warn(`HTTP camera status not available: ${e.message}`);
                }
            }
            if (this.stopping) {
                return false;
            }
            if (rawInventory !== undefined || rawStatus !== undefined) {
                this.setAuth(true);
            } else if (authErrors.length && authErrors.every(Boolean)) {
                this.setAuth(false);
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
                const msg = `NVR: ${count} configured, ${stats ? onlineCount : '?'} online`;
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
                        scanError: 'Not in search range',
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
                await this.setStateAsync('info.scanProgress', `Checking camera ${id}/${maxChannel}`, true);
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
                        `Camera ${id}/${maxChannel}: waiting for a free stream slot`,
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
                    this.setAuth(true);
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
                        `Camera ${id} detected: ${result.quality.toUpperCase()}, ${m.codec || '?'} ${m.width || 0}x${m.height || 0}`,
                    );
                } else {
                    await this.update(cam, {
                        detected: false,
                        scanStatus: result.kind,
                        scanError: result.error || '',
                        lastScan: Date.now(),
                    });
                    if (result.kind === 'authError') {
                        this.setAuth(false);
                    }
                    if (result.kind === 'authError' || result.kind === 'unreachable') {
                        summary = `Search aborted at camera ${id}: ${result.error}`;
                        aborted = true;
                        this.log.warn(summary);
                        break;
                    }
                    this.log.info(`Camera ${id}: no video stream confirmed (${result.error || 'unknown'})`);
                }
                // Allow the NVR to release the closed WebSocket session.
                await delay(350, undefined, { signal: controller.signal });
            }
            if (!this.stopping) {
                if (aborted) {
                    for (const cam of this.cameras.values()) {
                        if (cam.data.scanStatus === 'pending') {
                            await this.update(cam, { scanStatus: 'unchecked', scanError: 'Search ended early' });
                        }
                    }
                }
                const msg = summary || `Search finished: ${count} of ${maxChannel} channels confirmed`;
                await this.setStateAsync('info.scanProgress', msg, true);
                this.log.info(msg);
            }
        } catch (e) {
            if (!this.stopping) {
                await this.setStateAsync('info.scanProgress', `Search failed: ${e.message}`, true);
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
    /**
     * Registers the port of the local web server in the used resources registry of js-controller.
     *
     * @param {string} [bind] bind address
     */
    async registerWebPort(bind) {
        if (typeof this.registerUsedResource !== 'function') {
            return;
        }
        try {
            if (this.supportsFeature && !this.supportsFeature('CONTROLLER_USED_RESOURCES')) {
                return;
            }
            await this.registerUsedResource('tcpPort', { port: this.webPort, ...(bind ? { bind } : {}) });
            this.webPortRegistered = true;
        } catch (e) {
            this.log.debug(`Used resources registry not available: ${e.message}`);
        }
    }
    /**
     * Keeps the channel name in sync with the configured / NVR name, unless the user renamed the channel
     * in the object tree. The name last set by the adapter is stored in native.autoName.
     *
     * @param {{id: number, name: string}} cam camera
     */
    async setChannelName(cam) {
        if (typeof this.getObjectAsync !== 'function') {
            return;
        }
        const id = `camera.${cam.id}`;
        const obj = await this.getObjectAsync(id);
        if (!obj) {
            return;
        }
        const auto = obj.native?.autoName;
        const current = obj.common?.name;
        // Without autoName the name was always set by an older version of the adapter.
        const renamedByUser = auto !== undefined && current !== auto;
        if (!renamedByUser && (current !== cam.name || auto !== cam.name)) {
            await this.extendObjectAsync(id, { common: { name: cam.name }, native: { autoName: cam.name } });
        }
    }
    /**
     * The quality state is writable. A value written by the user is kept across restarts, unless the
     * default quality in the instance configuration was changed since the last start.
     *
     * @param {{id: number, quality: string}} cam camera
     * @param {string} configQuality quality from the instance configuration
     */
    async restoreQuality(cam, configQuality) {
        const id = `camera.${cam.id}.quality`;
        const obj = await this.getObjectAsync(id);
        const state = await this.getStateAsync(id);
        if (obj?.native?.configQuality === configQuality && ['sd', 'hd'].includes(state?.val)) {
            cam.quality = state.val;
        }
        if (obj && obj.native?.configQuality !== configQuality) {
            await this.extendObjectAsync(id, { native: { configQuality } });
        }
    }
    /**
     * @param {boolean} ok whether the NVR accepted the credentials
     */
    setAuth(ok) {
        if (this.authOk !== ok) {
            this.authOk = ok;
            if (!ok && !this.stopping) {
                this.log.warn('The NVR rejected the login. Please check user and password.');
            }
        }
        this.updateConnection();
    }
    /**
     * info.connection is true when the NVR port is reachable and the NVR accepted the login.
     */
    updateConnection() {
        if (this.stopping) {
            return;
        }
        const connected = this.tcpOk && this.authOk === true;
        // Own property: "connected" belongs to the js-controller adapter class (database connection)
        if (connected !== this.nvrConnected) {
            this.nvrConnected = connected;
            this.setStateAsync('info.connection', connected, true).catch(e => this.log.debug(e.message));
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
            this.tcpOk = ok;
            this.updateConnection();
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
        if (this.webPortRegistered) {
            this.webPortRegistered = false;
            try {
                await this.freeUsedResource('tcpPort', { port: this.webPort });
            } catch {
                // registry not available or already cleared by js-controller
            }
        }
        await this.ptz?.close();
    }
}
if (require.main !== module) {
    module.exports = options => new EseecloudLocal(options);
} else {
    new EseecloudLocal();
}
