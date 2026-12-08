'use strict';
const { timers } = require('./timers');
const http = require('node:http');
const paths = {
    inventory: '/netsdk/Channel/IPCamInfo',
    status: '/netsdk/Stat/IPC',
    channel: '/netsdk/Channel',
    stat: '/netsdk/Stat',
    stream: '/netsdk/Stream',
    encode: '/netsdk/Stream/Encode',
};
function readJson(config, kind, { signal } = {}) {
    const path = paths[kind];
    if (!path) {
        throw Error('Unbekannte Abfrage');
    }
    return new Promise((resolve, reject) => {
        const auth = Buffer.from(`${config.user || 'admin'}:${config.password || ''}`).toString('base64');
        const req = http.request(
            {
                hostname: config.host,
                port: config.httpPort || 80,
                path,
                method: 'GET',
                headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
                signal,
            },
            res => {
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(Error(`NVR HTTP ${res.statusCode}`));
                }
                let size = 0;
                const parts = [];
                res.on('data', b => {
                    size += b.length;
                    if (size > 512 * 1024) {
                        req.destroy(Error('NVR Antwort zu groß'));
                        return;
                    }
                    parts.push(b);
                });
                res.on('error', reject);
                res.on('aborted', () => reject(Error('NVR Antwort abgebrochen')));
                res.on('end', () => {
                    try {
                        resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));
                    } catch {
                        reject(Error('NVR lieferte kein gültiges JSON'));
                    }
                });
            },
        );
        req.on('error', reject);
        const timer = timers.setTimeout(() => req.destroy(Error('NVR HTTP Zeitlimit')), 5000);
        req.on('close', () => timers.clearTimeout(timer));
        req.end();
    });
}
const text = v => (typeof v === 'string' ? v.slice(0, 200) : '');
const flag = v => v === true || v === 'True' || v === 'true' || v === 1;
function indexRows(rows) {
    if (!Array.isArray(rows) || !rows.length) {
        throw Error('Unbekanntes NVR Kanallistenformat');
    }
    const map = new Map();
    for (const r of rows) {
        if (!r || !Number.isInteger(r.ID) || r.ID < 0 || r.ID > 9 || map.has(r.ID)) {
            throw Error('Ungültige NVR Kanal-ID');
        }
        map.set(r.ID, r);
    }
    return map;
}
function normalizeInventory(raw) {
    const rows = indexRows(Array.isArray(raw) ? raw : raw?.IPCamInfo);
    const result = new Map();
    for (const [id, r] of rows) {
        if (![true, false, 'True', 'False', 'true', 'false', 0, 1].includes(r.Enable)) {
            throw Error('NVR Kanal ohne gültiges Enable-Feld');
        }
        result.set(id + 1, {
            configured: flag(r.Enable),
            model: text(r.Modelname),
            protocol: text(r.Protocolname),
            interfaceType: text(r.InterfaceType),
            firmware: text(r.SWVersion),
            humanDetection: flag(r.SupportHumanDetect),
            faceDetection: flag(r.SupportFaceDetect),
            ptzCapability: 'unknown',
        });
    }
    return result;
}
function normalizeStatus(raw) {
    const rows = indexRows(raw),
        result = new Map();
    for (const [id, r] of rows) {
        const status = text(r.Status),
            code = Number(r.StatusOnline);
        const n = Number(r.WifiSignal);
        const known = [0, 1, 2].includes(code) && r.StatusOnline !== null && r.StatusOnline !== undefined;
        result.set(id + 1, {
            nvrStatus: status,
            nvrOnline: status === 'Connect success' && code === 1,
            nvrStatusKnown: known && Boolean(status),
            wifiSignal: Number.isFinite(n) && n >= 0 && n <= 100 ? n : 0,
        });
    }
    return result;
}
module.exports = { readJson, normalizeInventory, normalizeStatus };
