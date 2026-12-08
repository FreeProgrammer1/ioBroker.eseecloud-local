'use strict';
const { timers } = require('./timers');
const { KP2P } = require('./kp2p');
const { setTimeout: delay } = require('node:timers/promises');
// A read-only probe: no decoder, no configuration changes. Require keyframe
// and another nonempty video frame with plausible stream metadata.
function probeChannel(config, { Client = KP2P, timeoutMs = 10000, signal } = {}) {
    return new Promise(resolve => {
        let client = null,
            timer = null,
            done = false,
            authenticated = false,
            meta = null,
            frames = 0;
        const finish = result => {
            if (done) {
                return;
            }
            done = true;
            timers.clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
            try {
                client?.close();
            } catch {
                // The socket may already be closed.
            }
            resolve({ ...result, authenticated });
        };
        const cancel = () => finish({ kind: 'cancelled', error: 'Suche abgebrochen' });
        if (signal?.aborted) {
            return cancel();
        }
        signal?.addEventListener('abort', cancel, { once: true });
        timer = timers.setTimeout(
            () =>
                finish({
                    kind: authenticated ? 'unconfirmed' : 'unreachable',
                    error: 'Zeitlimit ohne bestätigten Videostream',
                }),
            timeoutMs,
        );
        try {
            client = new Client(config, {
                status: s => {
                    if (s === 'authenticated') {
                        authenticated = true;
                    }
                },
                meta: m => {
                    meta = m;
                },
                frame: b => {
                    if (
                        !meta ||
                        !['H264', 'H265'].includes(meta.codec) ||
                        !(meta.fps > 0 && meta.width > 0 && meta.height > 0) ||
                        !b?.length
                    ) {
                        return;
                    }
                    if (++frames >= 2) {
                        finish({ kind: 'found', meta });
                    }
                },
                error: (error, fatal) =>
                    finish({ kind: fatal ? 'authError' : authenticated ? 'unconfirmed' : 'unreachable', error }),
            });
            client.start();
        } catch (e) {
            finish({ kind: authenticated ? 'unconfirmed' : 'unreachable', error: e.message });
        }
    });
}
async function discoverChannel(config, options = {}) {
    const sd = await probeChannel({ ...config, stream: 1 }, options);
    if (sd.kind !== 'unconfirmed') {
        return { ...sd, quality: sd.kind === 'found' ? 'sd' : '' };
    }
    try {
        await delay(options.retryDelayMs ?? 350, undefined, { signal: options.signal });
    } catch {
        return { kind: 'cancelled', quality: '', error: 'Suche abgebrochen' };
    }
    const hd = await probeChannel({ ...config, stream: 0 }, options);
    if (hd.kind === 'found') {
        return { ...hd, quality: 'hd' };
    }
    return { ...hd, quality: '', error: [`SD: ${sd.error}`, `HD: ${hd.error}`].join('; ') };
}
module.exports = { probeChannel, discoverChannel };
