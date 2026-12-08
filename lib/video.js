'use strict';
const { timers } = require('./timers');
const { spawn } = require('node:child_process');
const { KP2P } = require('./kp2p');
const SOI = Buffer.from([255, 216]),
    EOI = Buffer.from([255, 217]);
class JpegParser {
    constructor(cb) {
        this.cb = cb;
        this.buf = Buffer.alloc(0);
    }
    push(chunk) {
        this.buf = Buffer.concat([this.buf, chunk]);
        for (;;) {
            const s = this.buf.indexOf(SOI);
            if (s < 0) {
                this.buf = this.buf.subarray(Math.max(0, this.buf.length - 1));
                return;
            }
            if (s > 0) {
                this.buf = this.buf.subarray(s);
            }
            const e = this.buf.indexOf(EOI, 2);
            if (e < 0) {
                if (this.buf.length > 16 * 1024 * 1024) {
                    this.buf = Buffer.alloc(0);
                }
                return;
            }
            const jpg = this.buf.subarray(0, e + 2);
            this.buf = this.buf.subarray(e + 2);
            this.cb(jpg);
        }
    }
}
function ffmpegArgs(meta, fps, quality) {
    return [
        '-hide_banner',
        '-loglevel',
        'error',
        '-fflags',
        '+genpts+discardcorrupt',
        '-probesize',
        '32768',
        '-analyzeduration',
        '1000000',
        '-threads',
        '2',
        '-f',
        meta.codec === 'H265' ? 'hevc' : 'h264',
        '-i',
        'pipe:0',
        '-an',
        '-sn',
        '-vf',
        `fps=${fps},scale='min(${quality === 'hd' ? 1920 : 800},iw)':-2`,
        '-threads',
        '2',
        '-c:v',
        'mjpeg',
        '-q:v',
        '5',
        '-f',
        'image2pipe',
        'pipe:1',
    ];
}
class Video {
    constructor(options) {
        Object.assign(this, options);
        this.clients = new Set();
        this.waiters = new Set();
        this.last = null;
        this.lastAt = 0;
        this.closed = false;
        this.retry = 0;
        this.generation = 0;
    }
    count() {
        return this.clients.size + this.waiters.size;
    }
    report(data) {
        this.onState?.(data);
    }
    touch() {
        timers.clearTimeout(this.idle);
        this.idle = null;
        if (!this.kp && !this.timer && !this.closed) {
            this.start();
        }
    }
    start() {
        if (this.closed) {
            return;
        }
        const gen = ++this.generation;
        this.last = null;
        this.lastAt = 0;
        this.report({ online: false, active: true, lastError: '' });
        let kp;
        try {
            kp = new this.Client(this.config, {
                meta: m => {
                    if (gen === this.generation) {
                        this.decoder(m, gen);
                    }
                },
                frame: b => {
                    if (gen !== this.generation || !this.proc) {
                        return;
                    }
                    try {
                        this.proc.stdin.write(b);
                        if (this.proc.stdin.writableLength > 16 * 1024 * 1024) {
                            this.failure('FFmpeg Eingabepuffer überlastet', gen);
                        }
                    } catch (e) {
                        this.failure(e.message, gen);
                    }
                },
                error: (msg, fatal) => this.failure(msg, gen, fatal),
            });
            this.kp = kp;
            kp.start();
            this.decodeWatch = timers.setInterval(() => {
                if (this.proc && Date.now() - this.lastAt > 20000) {
                    this.failure('Keine JPEG-Ausgabe seit 20 s', gen);
                }
            }, 2000);
        } catch (e) {
            this.failure(e.message, gen);
        }
    }
    decoder(meta, gen) {
        if (this.proc) {
            return;
        }
        this.lastAt = Date.now();
        this.report({ codec: meta.codec, width: meta.width, height: meta.height, fps: meta.fps });
        const p = spawn(this.ffmpeg, ffmpegArgs(meta, this.outputFps, this.quality), {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        this.proc = p;
        const parser = new JpegParser(j => {
            if (gen === this.generation) {
                this.publish(j);
            }
        });
        p.stdout.on('data', b => parser.push(b));
        p.stderr.on('data', b => {
            this.stderr = String(b).trim().slice(-300);
        });
        p.stdin.on('error', () => {});
        p.on('error', e => this.failure(`FFmpeg: ${e.message}`, gen));
        p.on('close', code => this.failure(`FFmpeg beendet (${code})${this.stderr ? `: ${this.stderr}` : ''}`, gen));
    }
    publish(jpg) {
        const first = !this.last;
        this.last = jpg;
        this.lastAt = Date.now();
        this.retry = 0;
        if (first) {
            this.report({ online: true, lastError: '' });
        }
        for (const r of this.clients) {
            if (r.destroyed || r.writableEnded) {
                this.clients.delete(r);
                continue;
            }
            if (r.writableLength > 512 * 1024) {
                continue;
            }
            this.part(r, jpg);
        }
        for (const w of [...this.waiters]) {
            this.waiters.delete(w);
            timers.clearTimeout(w.timer);
            if (!w.res.destroyed) {
                w.res.writeHead(200, {
                    'Content-Type': 'image/jpeg',
                    'Content-Length': jpg.length,
                    'Cache-Control': 'no-store',
                });
                w.res.end(jpg);
            }
        }
        this.changed();
    }
    part(res, jpg) {
        res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpg.length}\r\n\r\n`);
        res.write(jpg);
        res.write('\r\n');
    }
    stream(res) {
        res.writeHead(200, {
            'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
            'Cache-Control': 'no-store, no-cache',
            'X-Accel-Buffering': 'no',
        });
        res.flushHeaders();
        this.clients.add(res);
        res.on('close', () => {
            this.clients.delete(res);
            this.changed();
        });
        this.touch();
        if (this.last && Date.now() - this.lastAt < 3000) {
            this.part(res, this.last);
        }
        this.changed();
    }
    snapshot(res) {
        if (this.last && Date.now() - this.lastAt < 3000) {
            res.writeHead(200, {
                'Content-Type': 'image/jpeg',
                'Content-Length': this.last.length,
                'Cache-Control': 'no-store',
            });
            res.end(this.last);
            this.touch();
            this.changed();
            return;
        }
        const w = { res };
        w.timer = timers.setTimeout(() => {
            this.waiters.delete(w);
            if (!res.destroyed) {
                res.writeHead(504);
                res.end('Kamera liefert kein Bild');
            }
            this.changed();
        }, 25000);
        this.waiters.add(w);
        res.on('close', () => {
            timers.clearTimeout(w.timer);
            this.waiters.delete(w);
            this.changed();
        });
        this.touch();
        this.changed();
    }
    changed() {
        this.report({ clients: this.clients.size });
        if (!this.count() && !this.idle && !this.closed) {
            this.idle = timers.setTimeout(() => {
                this.idle = null;
                if (!this.count()) {
                    this.stop();
                }
            }, this.idleSeconds * 1000);
        }
    }
    cleanup() {
        ++this.generation;
        timers.clearInterval(this.decodeWatch);
        timers.clearTimeout(this.timer);
        this.timer = null;
        if (this.kp) {
            this.kp.close();
            this.kp = null;
        }
        if (this.proc) {
            const p = this.proc;
            this.proc = null;
            p.stdin.destroy();
            p.kill('SIGKILL');
        }
        this.last = null;
        this.lastAt = 0;
        this.stderr = '';
    }
    failure(msg, gen, fatal = false) {
        if (gen !== this.generation || this.closed) {
            return;
        }
        this.cleanup();
        this.report({ online: false, lastError: msg, active: !fatal });
        if (fatal) {
            this.log?.(msg);
            this.stop();
            return;
        }
        if (this.count()) {
            const ms = Math.min(30000, 2000 * 2 ** Math.min(this.retry++, 4));
            this.timer = timers.setTimeout(() => {
                this.timer = null;
                if (this.count()) {
                    this.start();
                } else {
                    this.stop();
                }
            }, ms);
        } else {
            this.changed();
        }
    }
    stop() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        this.cleanup();
        timers.clearTimeout(this.idle);
        for (const r of this.clients) {
            r.end();
        }
        for (const w of this.waiters) {
            timers.clearTimeout(w.timer);
            if (!w.res.destroyed) {
                w.res.writeHead(503);
                w.res.end('Stream beendet');
            }
        }
        this.clients.clear();
        this.waiters.clear();
        this.report({ online: false, active: false, clients: 0 });
        this.onStop?.();
    }
}
function createVideo(opts) {
    return new Video({ Client: KP2P, ...opts });
}
module.exports = { JpegParser, ffmpegArgs, createVideo };
