'use strict';
const { readJson } = require('./inventory');
// Only known GET endpoints; discover field names, never infer capabilities from them.
const relevant = /ptz|preset|pan.?tilt|cruise|capabilit|ability/i;
const secret = /pass|token|nonce|secret|auth|credential|cookie|key|eseeid|devid|macaddr/i;
function inspect(raw) {
    const matches = [];
    let visited = 0;
    function walk(v, path, matched = false) {
        if (++visited > 20000 || matches.length >= 200 || path.length > 12) {
            return;
        }
        if (Array.isArray(v)) {
            for (let i = 0; i < Math.min(v.length, 100); i++) {
                walk(v[i], [...path, i], matched);
            }
            return;
        }
        if (v && typeof v === 'object') {
            for (const [k, value] of Object.entries(v)) {
                if (secret.test(k) || !/^\w{1,80}$/.test(k)) {
                    continue;
                }
                const next = [...path, k],
                    hit = matched || relevant.test(k);
                if (relevant.test(k) && value !== null && typeof value === 'object' && matches.length < 200) {
                    matches.push({
                        path: next.join('.'),
                        type: Array.isArray(value) ? 'array' : 'object',
                        ...(Array.isArray(value) ? { length: value.length } : {}),
                    });
                }
                walk(value, next, hit);
            }
            return;
        }
        if (matched && matches.length < 200) {
            const row = { path: path.join('.'), type: v === null ? 'null' : typeof v };
            if (
                typeof v === 'boolean' ||
                typeof v === 'number' ||
                [
                    'True',
                    'False',
                    'true',
                    'false',
                    'Yes',
                    'No',
                    'yes',
                    'no',
                    '0',
                    '1',
                    'Supported',
                    'Unsupported',
                    'supported',
                    'unsupported',
                ].includes(v)
            ) {
                row.value = v;
            }
            matches.push(row);
        }
    }
    walk(raw, []);
    return matches;
}
async function diagnose(config, known = {}, options = {}) {
    const out = { mode: 'read-only', assessment: 'unknown: no verified PTZ/preset capability schema', queries: {} };
    for (const kind of ['inventory', 'status', 'channel', 'stat']) {
        if (options.signal?.aborted) {
            break;
        }
        try {
            const raw =
                known[kind] === undefined
                    ? kind === 'channel' || kind === 'stat'
                        ? await readJson(config, kind, options)
                        : undefined
                    : known[kind];
            out.queries[kind] = raw === undefined ? { available: false } : { available: true, matches: inspect(raw) };
        } catch (e) {
            out.queries[kind] = {
                available: false,
                error: e?.message?.startsWith('NVR HTTP ') ? e.message : 'Abfrage fehlgeschlagen',
            };
        }
    }
    return out;
}
module.exports = { inspect, diagnose };
