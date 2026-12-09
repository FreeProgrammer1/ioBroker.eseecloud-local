'use strict';
// Read-only mapping of the observed NetSDK response. PTZ configuration is not a hardware capability.
const string = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const boolean = v => v === true || v === 'True' || v === 'true';
const validBool = v => [true, false, 'True', 'False', 'true', 'false'].includes(v);
function rows(raw) {
    if (!Array.isArray(raw)) {
        throw Error('Invalid NVR list');
    }
    const result = new Map();
    for (const r of raw) {
        if (!r || !Number.isInteger(r.ID) || r.ID < 0 || r.ID > 9 || result.has(r.ID + 1)) {
            throw Error('Invalid NVR channel ID');
        }
        result.set(r.ID + 1, r);
    }
    return result;
}
function normalizeStream(raw) {
    if (
        !raw ||
        typeof raw !== 'object' ||
        Array.isArray(raw) ||
        (!Array.isArray(raw.Title) && !Array.isArray(raw.Ptz))
    ) {
        throw Error('Unknown stream configuration format');
    }
    const names = new Map(),
        ptz = new Map();
    if (Array.isArray(raw.Title)) {
        for (const [id, r] of rows(raw.Title)) {
            if (typeof r.Text === 'string' && r.Text.trim()) {
                names.set(id, string(r.Text.trim(), 100));
            }
        }
    }
    if (Array.isArray(raw.Ptz)) {
        for (const [id, r] of rows(raw.Ptz)) {
            const p = r.PtzProtocal;
            if (!p || !Array.isArray(p.PresetPoint)) {
                continue;
            }
            const slots = [];
            const seen = new Set();
            let valid = true;
            for (const v of p.PresetPoint) {
                if (
                    !v ||
                    !Number.isInteger(v.ID) ||
                    v.ID < 0 ||
                    v.ID > 65535 ||
                    seen.has(v.ID) ||
                    !validBool(v.Enable)
                ) {
                    valid = false;
                    break;
                }
                seen.add(v.ID);
                slots.push({ id: v.ID, enabled: boolean(v.Enable) });
            }
            if (!valid) {
                continue;
            }
            ptz.set(id, {
                protocol: string(r.Protocal),
                nvrSpeed: Number.isInteger(r.speed) ? r.speed : 0,
                tourActive: boolean(r.Tourstart),
                tourCount: Number.isInteger(p.nTourPointCnt) && p.nTourPointCnt >= 0 ? p.nTourPointCnt : 0,
                slots,
                presets: slots.filter(s => s.enabled).map(s => ({ id: s.id })),
            });
        }
    }
    return { names, ptz };
}
function formatStream(r) {
    const resolution = /^(\d+)x(\d+)$/i.exec(string(r?.Format));
    const fps = /^(\d+(?:\.\d+)?)\s*fps$/i.exec(string(r?.Framerate));
    return {
        resolution: resolution ? `${resolution[1]}x${resolution[2]}` : '',
        width: resolution ? Number(resolution[1]) : 0,
        height: resolution ? Number(resolution[2]) : 0,
        fps: fps ? Number(fps[1]) : 0,
        codec: string(r?.CodingFmt),
        bitrate: string(r?.BitrateValue),
    };
}
const emptyStream = () => ({ resolution: '', width: 0, height: 0, fps: 0, codec: '', bitrate: '' });
function normalizeEncode(raw) {
    const result = new Map();
    for (const [id, r] of rows(raw)) {
        if (!Number.isInteger(r.StreamCnt) || r.StreamCnt < 0 || !Array.isArray(r.Stream)) {
            continue;
        }
        const values = { streamCount: r.StreamCnt, hd: emptyStream(), sd: emptyStream() };
        if (r.StreamCnt > 0) {
            for (const [slot, q] of [
                [0, 'hd'],
                [1, 'sd'],
            ]) {
                const m = r.Stream.filter(s => s?.ID === slot);
                if (m.length === 1) {
                    values[q] = formatStream(m[0]);
                }
            }
        }
        result.set(id, values);
    }
    return result;
}
/**
 * Default camera name. Older versions used the German default "Kamera <n>", which is still stored
 * in existing instance configurations and is therefore also treated as a default name.
 *
 * @param {number} id channel number
 * @param {string} name name to check
 */
function isDefaultName(id, name) {
    return name === `Camera ${id}` || name === `Kamera ${id}`;
}
function resolveName(id, manual, nvr) {
    const value = typeof manual === 'string' ? manual.trim() : '';
    return (value && !isDefaultName(id, value) ? value : nvr || `Camera ${id}`).slice(0, 100);
}
module.exports = { normalizeStream, normalizeEncode, resolveName, isDefaultName, emptyStream };
