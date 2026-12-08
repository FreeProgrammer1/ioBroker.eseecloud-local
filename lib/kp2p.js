'use strict';
const { timers } = require('./timers');
// Read-only live-video implementation adapted from dooxlait/hiseeu-kp2p (MIT).
// No PTZ, settings writes, cloud calls or recording operations. See LICENSE.
const { createCipheriv, randomInt } = require('node:crypto');
const HEX = s => Buffer.from(s, 'hex');
const OPEN = HEX('d9ffcc028c38eed2d199ac6026947fae');
const OPEN_ACK = HEX('96d5390d12fcbe8f4790d932ccd849f3');
const PREFIX = HEX('cefaeffe'),
    IOT = HEX('abbccdde');
const API = 0x4b503250,
    MARF = 0x4652414d,
    NARF = 0x4652414e;
const MAX_FRAME = 16 * 1024 * 1024;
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
        this.key = false;
        this.fragment = null;
        this.lastFrame = Date.now();
        this.started = this.lastFrame;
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
        this.watch = timers.setInterval(() => {
            if (!this.key && Date.now() - this.started > 22000) {
                this.fail('Kein Schlüsselbild innerhalb von 22 s');
            } else if (this.key && Date.now() - this.lastFrame > 10000) {
                this.fail('Keine Videodaten seit 10 s');
            }
        }, 1000);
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
        const api = buf.length >= 24 && buf.readUInt32LE(0) === API && buf.readUInt32LE(20) === buf.length - 24;
        if (this.fragment && !api) {
            const f = this.fragment;
            f.parts.push(buf);
            f.got += buf.length;
            if (f.got >= f.size) {
                this.fragment = null;
                this.emitFrame(Buffer.concat(f.parts, f.got).subarray(0, f.size), f.type, f.meta);
            }
            return;
        }
        if (buf.length < 4) {
            return;
        }
        if (api) {
            const cmd = buf.readUInt32LE(12),
                result = buf.readInt32LE(16);
            if (cmd === 11 && this.phase === 'auth') {
                if (result !== 0) {
                    return this.fail(`NVR Anmeldung abgelehnt (${result})`, true);
                }
                this.phase = 'video';
                this.h.status?.('authenticated');
                const b = Buffer.alloc(12);
                b.writeUInt32LE(this.c.channel, 0);
                b.writeUInt32LE(this.c.stream, 4);
                b.writeUInt32LE(2, 8);
                this.sendApi(30, b);
            } else if (cmd === 31 && result !== 0) {
                this.fail(`NVR Stream abgelehnt/besetzt (${result})`);
            }
            return;
        }
        if (this.phase !== 'video') {
            return;
        }
        const magic = buf.readUInt32LE(0);
        if (magic === NARF) {
            buf = buf.subarray(40);
        } else if (magic !== MARF) {
            return;
        }
        if (buf.length < 64 || buf.readUInt32LE(8) !== 0) {
            return;
        }
        const size = buf.readUInt32LE(12),
            type = buf.readUInt32LE(24),
            ch = buf.readUInt32LE(28);
        if (size > MAX_FRAME) {
            return this.fail('KP2P Frame zu groß');
        }
        const meta = {
            codec: buf.subarray(32, 40).toString('latin1').replace(/\0+$/, ''),
            fps: buf.readUInt32LE(40),
            width: buf.readUInt32LE(44),
            height: buf.readUInt32LE(48),
        };
        // Consume fragmented audio/other-channel frames too, but do not output them.
        const usable = ch === this.c.channel && (type === 1 || type === 2);
        if (usable && !meta.fps && !this.key) {
            return this.fail('NVR Platzhalterbild / Stream besetzt (0 FPS)');
        }
        if (usable && !['H264', 'H265'].includes(meta.codec)) {
            return this.fail(`Nicht unterstützter Videocodec: ${meta.codec}`);
        }
        const data = buf.subarray(64);
        if (data.length < size) {
            this.fragment = { size, got: data.length, parts: [data], type: usable ? type : -1, meta };
        } else {
            this.emitFrame(data.subarray(0, size), usable ? type : -1, meta);
        }
    }
    emitFrame(data, type, meta) {
        if (type !== 1 && type !== 2) {
            return;
        }
        if (!this.key && type !== 1) {
            return;
        }
        if (!this.key) {
            this.key = true;
            this.h.meta?.(meta);
        }
        this.lastFrame = Date.now();
        this.h.frame?.(data);
    }
    fail(msg, fatal = false) {
        if (this.closed) {
            return;
        }
        this.close();
        this.h.error?.(msg, fatal);
    }
    close() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        timers.clearInterval(this.watch);
        timers.clearInterval(this.ping);
        this.fragment = null;
        if (this.ws) {
            try {
                this.ws.close();
            } catch {
                // The socket may already be closed.
            }
        }
    }
}
module.exports = { KP2P };
