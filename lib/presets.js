/*
MIT License

Copyright (c) 2026 dooxlait
Copyright (c) 2026 FreeProgrammer1 <freeprogrammer1@mail.de>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/
'use strict';
const { timers } = require('./timers');
// Session transport adapted from dooxlait/hiseeu-kp2p (MIT).
// Local preset transport; no cloud.
const { createCipheriv, randomInt } = require('node:crypto');
const HEX = s => Buffer.from(s, 'hex');
const OPEN = HEX('d9ffcc028c38eed2d199ac6026947fae');
const OPEN_ACK = HEX('96d5390d12fcbe8f4790d932ccd849f3');
const PREFIX = HEX('cefaeffe'),
    IOT = HEX('abbccdde');
const API = 0x4b503250;
function credential(value) {
    const field = Buffer.alloc(32);
    field.write(String(value), 0, 31, 'utf8');
    const cipher = createCipheriv('aes-128-ecb', Buffer.from('~!JUAN*&Vision-=', 'latin1'), null);
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(field), cipher.final()]);
}
class KP2P {
    constructor(config, handlers, WS = globalThis.WebSocket) {
        this.c = config;
        this.h = handlers;
        this.WS = WS;
        this.sid = randomInt(1, 10000);
        this.seq = 0;
        this.phase = 'handshake';
        this.closed = false;
    }
    start() {
        if (typeof this.WS !== 'function') {
            throw Error('Node.js >=22 mit WebSocket erforderlich');
        }
        this.ws = new this.WS(`ws://${this.c.host}:${this.c.port}`);
        this.ws.binaryType = 'arraybuffer';
        this.ws.onopen = () =>
            this.guard(() => {
                const b = Buffer.alloc(20);
                OPEN.copy(b);
                b.writeUInt32LE(this.sid, 16);
                this.ws.send(b);
            });
        this.ws.onmessage = e => this.guard(() => this.receive(Buffer.from(e.data)));
        this.ws.onerror = () => this.fail('KP2P WebSocket-Verbindungsfehler');
        this.ws.onclose = () => this.fail('KP2P Verbindung geschlossen');
        this.h.status?.('connecting');
    }
    guard(fn) {
        if (!this.closed) {
            try {
                fn();
            } catch (e) {
                this.fail(e.message);
            }
        }
    }
    sendIot(cmd, body = Buffer.alloc(0)) {
        const h = Buffer.alloc(32);
        IOT.copy(h);
        h[4] = cmd;
        h[11] = 1;
        h.writeUInt32LE(this.sid, 16);
        h.writeUInt32LE(body.length, 28);
        const packet = Buffer.concat([h, body]);
        const prefix = Buffer.alloc(8);
        PREFIX.copy(prefix);
        prefix.writeUInt32LE(packet.length, 4);
        this.ws.send(prefix);
        this.ws.send(packet);
    }
    sendApi(cmd, body) {
        const h = Buffer.alloc(24);
        h.writeUInt32LE(API, 0);
        h.writeUInt32LE(1, 4);
        h.writeUInt32LE(++this.seq, 8);
        h.writeUInt32LE(cmd, 12);
        h.writeUInt32LE(body.length, 20);
        this.sendIot(19, Buffer.concat([h, body]));
    }
    receive(buf) {
        if (buf.subarray(0, 4).equals(PREFIX)) {
            return;
        }
        if (this.phase === 'handshake') {
            if (!buf.subarray(0, 16).equals(OPEN_ACK)) {
                return this.fail('KP2P Handshake abgelehnt');
            }
            this.phase = 'session';
            const b = Buffer.alloc(8);
            b.writeUInt16LE(this.sid, 0);
            this.sendIot(20, b);
            return;
        }
        if (buf.length < 32 || !buf.subarray(0, 4).equals(IOT)) {
            return;
        }
        const cmd = buf.readUInt32LE(4),
            result = buf.readInt32LE(24);
        if (cmd === 21 && this.phase === 'session') {
            if (result !== 0) {
                return this.fail(`KP2P Session abgelehnt (${result})`);
            }
            this.phase = 'auth';
            this.ping = timers.setInterval(() => this.guard(() => this.sendIot(17, Buffer.alloc(96))), 10000);
            this.sendApi(10, Buffer.concat([credential(this.c.user), credential(this.c.password)]));
        } else if (cmd === 19 || cmd === 43) {
            this.receiveData(buf.subarray(32));
        }
    }
    receiveData(buf) {
        if (buf.length < 24 || buf.readUInt32LE(0) !== API || buf.readUInt32LE(20) !== buf.length - 24) {
            return;
        }
        const cmd = buf.readUInt32LE(12),
            result = buf.readInt32LE(16);
        if (cmd === 11 && this.phase === 'auth') {
            if (result !== 0) {
                return this.fail(`NVR Anmeldung abgelehnt (${result})`);
            }
            this.phase = 'preset';
            // Hardware tests: recall 1 and 2, save 1, param1 fixed at 1. Other writes remain unverified.
            const b = Buffer.alloc(16);
            [this.c.channel, this.c.action ?? 14, this.c.param1, this.c.param2].forEach((v, i) =>
                b.writeUInt32LE(v, i * 4),
            );
            this.sendApi(20, b);
        } else if (cmd === 21 && this.phase === 'preset' && buf.readUInt32LE(8) === this.seq) {
            const reply = {
                headerResult: result,
                bodyResult: buf.length >= 28 ? buf.readInt32LE(24) : null,
                bodyLength: buf.length - 24,
            };
            this.close();
            this.h.reply(reply);
        }
    }
    fail(msg) {
        if (this.closed) {
            return;
        }
        this.close();
        this.h.error(msg);
    }
    close() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        timers.clearInterval(this.ping);
        if (this.ws) {
            try {
                this.ws.close();
            } catch {
                // The socket may already be closed.
            }
        }
    }
}
const actions = Object.freeze({ save: 13, goto: 14, delete: 15 });
function presetRequest(config, channel, slot, action) {
    if (
        !Number.isInteger(channel) ||
        channel < 1 ||
        channel > 10 ||
        !Number.isInteger(slot) ||
        slot < 1 ||
        slot > 6 ||
        !Object.hasOwn(actions, action)
    ) {
        throw Error('Ungültiger Positionsbefehl');
    }
    return { ...config, channel: channel - 1, action: actions[action], param1: 1, param2: slot };
}
function sendPreset(config, channel, slot, action, { signal, WS = globalThis.WebSocket, timeout = 10000 } = {}) {
    const request = presetRequest(config, channel, slot, action);
    return new Promise((resolve, reject) => {
        let kp = null,
            timer = null,
            finished = false;
        const abort = () => end(Error('Positionsbefehl abgebrochen; Ergebnis unbekannt'));
        function end(err, reply) {
            if (finished) {
                return;
            }
            finished = true;
            timers.clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            kp?.close();
            if (err) {
                reject(err);
            } else if (reply.headerResult !== 0 || reply.bodyResult !== 0) {
                reject(Error(`NVR Positionsbefehl nicht bestätigt (${reply.headerResult}/${reply.bodyResult})`));
            } else {
                resolve(reply);
            }
        }
        if (signal?.aborted) {
            return abort();
        }
        kp = new KP2P(request, { reply: r => end(null, r), error: e => end(Error(e)) }, WS);
        signal?.addEventListener('abort', abort, { once: true });
        timer = timers.setTimeout(
            () => end(Error('Positionsbefehl Zeitlimit – Ergebnis unbekannt, nicht automatisch wiederholt')),
            timeout,
        );
        try {
            kp.start();
        } catch (e) {
            end(e);
        }
    });
}
function normalizeName(v, slot) {
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : `Position ${slot}`;
}
module.exports = { KP2P, presetRequest, sendPreset, normalizeName };
