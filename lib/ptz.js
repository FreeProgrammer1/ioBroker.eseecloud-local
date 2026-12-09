'use strict';
const { timers } = require('./timers');
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const commands = Object.freeze({ up: 0, down: 1, left: 2, right: 3, stop: 15 });
function sendPtz(config, channel, command, speed = 1) {
    if (
        !Number.isInteger(channel) ||
        channel < 1 ||
        channel > 10 ||
        !Object.hasOwn(commands, command) ||
        !Number.isInteger(speed) ||
        speed < 1 ||
        speed > 5
    ) {
        return Promise.reject(Error('Invalid PTZ command'));
    }
    const body = JSON.stringify({
        DEV: 'XVR',
        VER: '1.0',
        API: 'S.PtzControl',
        Parameter: { Channel: channel, Cmd: commands[command], Speed: speed },
    });
    return new Promise((resolve, reject) => {
        const auth = Buffer.from(`${config.user || 'admin'}:${config.password || ''}`).toString('base64');
        const req = http.request(
            {
                hostname: config.host,
                port: config.httpPort || 80,
                path: '/netsdk/Channel/PTZ',
                method: 'POST',
                headers: {
                    Authorization: `Basic ${auth}`,
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(body),
                },
            },
            res => {
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(Error(`PTZ HTTP ${res.statusCode}`));
                }
                let size = 0;
                const chunks = [];
                res.on('data', b => {
                    size += b.length;
                    if (size > 65536) {
                        req.destroy(Error('PTZ response too large'));
                        return;
                    }
                    chunks.push(b);
                });
                res.on('error', reject);
                res.on('aborted', () => reject(Error('PTZ response aborted')));
                res.on('end', () => {
                    try {
                        const r = JSON.parse(Buffer.concat(chunks).toString());
                        if (r.StatusCode !== 'ok') {
                            throw Error('NVR did not confirm the PTZ command');
                        }
                        resolve();
                    } catch (e) {
                        reject(e instanceof SyntaxError ? Error('Invalid PTZ response') : e);
                    }
                });
            },
        );
        req.on('error', reject);
        const timer = timers.setTimeout(() => req.destroy(Error('PTZ HTTP timeout')), 3000);
        req.on('close', () => timers.clearTimeout(timer));
        req.end(body);
    });
}
class PtzController {
    constructor(send) {
        this.send = send;
        this.running = new Map();
        this.closed = false;
    }
    async stop(channel) {
        const p = this.running.get(channel);
        if (p) {
            p.cancel.abort();
            await p.done;
            if (p.stopError) {
                throw p.stopError;
            }
            return;
        }
        await this.send(channel, 'stop', 1);
    }
    async move(channel, command, speed = 1, duration = 500) {
        if (this.closed) {
            throw Error('PTZ is shutting down');
        }
        if (command === 'stop') {
            return this.stop(channel);
        }
        if (
            !Object.hasOwn(commands, command) ||
            !Number.isInteger(speed) ||
            speed < 1 ||
            speed > 5 ||
            !Number.isInteger(duration) ||
            duration < 100 ||
            duration > 1000
        ) {
            throw Error('Invalid PTZ parameters');
        }
        if (this.running.has(channel)) {
            throw Error('PTZ busy');
        }
        const cancel = new AbortController();
        let finish;
        const done = new Promise(r => (finish = r));
        const entry = { cancel, done };
        this.running.set(channel, entry);
        try {
            let moveError = null;
            try {
                await this.send(channel, command, speed);
                if (!cancel.signal.aborted) {
                    await delay(duration, undefined, { signal: cancel.signal }).catch(e => {
                        if (e.name !== 'AbortError') {
                            throw e;
                        }
                    });
                }
            } catch (e) {
                moveError = e;
            }
            // Always stop, retry once. A failed STOP is more important than a failed move.
            try {
                await this.send(channel, 'stop', 1);
            } catch {
                try {
                    await this.send(channel, 'stop', 1);
                } catch {
                    entry.stopError = Error('STOP not confirmed - stop the camera on the NVR!');
                }
            }
            if (entry.stopError) {
                throw entry.stopError;
            }
            if (moveError) {
                throw moveError;
            }
        } finally {
            this.running.delete(channel);
            finish();
        }
    }
    async close() {
        this.closed = true;
        const entries = [...this.running.values()];
        for (const p of entries) {
            p.cancel.abort();
        }
        await Promise.all(entries.map(p => p.done));
    }
}
module.exports = { sendPtz, PtzController, commands };
