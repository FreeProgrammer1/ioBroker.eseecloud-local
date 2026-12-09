'use strict';
const { timingSafeEqual } = require('node:crypto');
const escape = s =>
    String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const PLAYER_TEXT = {
    en: {
        pause: 'Pause',
        start: 'Start',
        fullscreen: 'Fullscreen',
        cameraImage: 'Camera image',
        left: 'Left',
        up: 'Up',
        stop: 'Stop',
        down: 'Down',
        right: 'Right',
        shortMove: 'Short movement (500 ms)',
        connecting: 'Connecting …',
        requested: 'Live image requested · ',
        noImage: 'No image - retrying in 5 s',
        paused: 'Paused',
        noFullscreen: 'Fullscreen not available here',
        confirmed: 'Command confirmed',
        presets: 'Saved presets',
        presetNote: 'Names and save status are stored locally in ioBroker; presets created in the app may be unknown.',
        refresh: 'Refresh',
        nameOf: 'Name of preset ',
        goto: 'Go to',
        save: 'Save',
        rename: 'Rename',
        delete: 'Delete*',
        confirmSave:
            'Save preset {n} in the camera? An existing preset (also one created in the app) may be overwritten.',
        confirmDelete: 'Delete preset {n} in the camera? This function has not been tested on a device yet.',
        saved: 'Last saved via ioBroker',
        deleted: 'Last deleted via ioBroker',
        unknownStatus: 'Save status unknown',
        unknown: 'Unknown',
        presetConfirmed: 'Command confirmed. The camera may still be moving.',
        presetHint: '* Deleting and saving further slots has not been tested on a device yet.',
    },
    de: {
        pause: 'Pause',
        start: 'Start',
        fullscreen: 'Vollbild',
        cameraImage: 'Kamerabild',
        left: 'Links',
        up: 'Oben',
        stop: 'Stopp',
        down: 'Unten',
        right: 'Rechts',
        shortMove: 'Kurze Bewegung (500 ms)',
        connecting: 'Verbindung wird aufgebaut …',
        requested: 'Livebild angefordert · ',
        noImage: 'Kein Bild – neuer Versuch in 5 s',
        paused: 'Pausiert',
        noFullscreen: 'Vollbild hier nicht verfügbar',
        confirmed: 'Befehl bestätigt',
        presets: 'Gespeicherte Positionen',
        presetNote: '${t.presetNote}',
        refresh: 'Aktualisieren',
        nameOf: 'Name Position ',
        goto: 'Anfahren',
        save: 'Speichern',
        rename: 'Name ändern',
        delete: 'Löschen*',
        confirmSave:
            'Position {n} in der Kamera speichern? Eine bereits vorhandene Position (auch aus der App) wird möglicherweise überschrieben.',
        confirmDelete: 'Position {n} in der Kamera löschen? Diese Funktion ist am Gerät noch nicht getestet.',
        saved: 'Zuletzt über ioBroker gespeichert',
        deleted: 'Zuletzt über ioBroker gelöscht',
        unknownStatus: 'Speicherstatus unbekannt',
        unknown: 'Unbekannt',
        presetConfirmed: 'Befehl bestätigt. Kamerabewegung kann noch laufen.',
        presetHint: '* Löschen und Speichern weiterer Plätze noch nicht am Gerät getestet.',
    },
};
/**
 * Player texts for the ioBroker system language (German or English).
 *
 * @param {string} [lang] language code
 */
function playerText(lang) {
    return PLAYER_TEXT[lang] || PLAYER_TEXT.en;
}
function presetPanel(t) {
    return `<section class="presets"><h3>${t.presets}</h3><div id="presetList"></div><small id="presetStatus">${t.presetNote}</small><button id="presetRefresh">${t.refresh}</button></section>`;
}
function playerPage(cam, control = false, lang = 'en') {
    const t = playerText(lang);
    // Texts for the browser script; "<" is escaped so the JSON cannot end the script element.
    const texts = JSON.stringify(t).replace(/</g, '\\u003c');
    return `<!doctype html><html lang="${lang === 'de' ? 'de' : 'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escape(cam.name)}</title><style>*{box-sizing:border-box}body{margin:0;background:#111b24;color:#eef6fa;font:15px system-ui;display:flex;flex-direction:column;min-height:100vh}header{display:flex;align-items:center;gap:8px;padding:10px;flex-wrap:wrap}strong{margin-right:auto}button{background:#284557;color:white;border:1px solid #486777;border-radius:6px;padding:8px 12px;cursor:pointer}button.active{background:#147d70}main{display:grid;place-items:center;flex:1;min-height:0}img{width:100%;height:auto;max-height:calc(100vh - 60px);object-fit:contain}small{padding:5px 10px;color:#b1c2cc}.ptz{display:flex;justify-content:center;align-items:center;gap:6px;flex-wrap:wrap;padding:6px}.ptz button{min-width:42px;font-size:18px}.ptz button:disabled,button:disabled{opacity:.5}.presets{padding:10px;max-width:760px;width:100%;margin:auto}.presets h3{margin:0 0 8px}.presetrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:5px 0}.presetrow input{flex:1;min-width:100px;background:#1a2934;color:white;border:1px solid #486777;border-radius:6px;padding:8px}.presetrow small{width:100%;padding:0 0 5px 24px}.presets button{font-size:13px}.presets #presetStatus{display:block;min-height:28px}</style><header><strong>${escape(cam.name)}</strong><button id="sd">SD</button><button id="hd">HD</button><button id="pause">${t.pause}</button><button id="full">${t.fullscreen}</button></header><main><img id="image" alt="${t.cameraImage}"></main>${control ? `<section class="ptz" aria-label="PTZ"><button data-ptz="left" aria-label="${t.left}">←</button><button data-ptz="up" aria-label="${t.up}">↑</button><button data-ptz="stop" aria-label="${t.stop}">■</button><button data-ptz="down" aria-label="${t.down}">↓</button><button data-ptz="right" aria-label="${t.right}">→</button><small id="ptzStatus">${t.shortMove}</small></section>` : ''}${control ? presetPanel(t) : ''}<small id="status">${t.connecting}</small><script>const T=${texts};const img=document.getElementById('image'),status=document.getElementById('status');let quality='${cam.quality === 'hd' ? 'hd' : 'sd'}',paused=false,retry;function play(){window.clearTimeout(retry);if(paused||document.hidden)return;img.src='live.mjpeg?quality='+quality+'&t='+Date.now();status.textContent=T.requested+quality.toUpperCase();document.getElementById('sd').classList.toggle('active',quality==='sd');document.getElementById('hd').classList.toggle('active',quality==='hd')}function stop(){window.clearTimeout(retry);img.removeAttribute('src')}img.onerror=()=>{if(!paused&&!document.hidden){status.textContent=T.noImage;window.clearTimeout(retry);retry=window.setTimeout(play,5000)}};for(const q of ['sd','hd'])document.getElementById(q).onclick=()=>{quality=q;paused=false;document.getElementById('pause').textContent=T.pause;stop();play()};document.getElementById('pause').onclick=e=>{paused=!paused;e.target.textContent=paused?T.start:T.pause;if(paused){stop();status.textContent=T.paused}else play()};document.getElementById('full').onclick=()=>{if(document.fullscreenElement)document.exitFullscreen();else document.documentElement.requestFullscreen?.().catch(()=>{status.textContent=T.noFullscreen})};document.addEventListener('visibilitychange',()=>document.hidden?stop():play());window.addEventListener('pagehide',stop);window.addEventListener('pageshow',()=>{if(!img.getAttribute('src'))play()});play();for(const b of document.querySelectorAll('[data-ptz]'))b.onclick=async()=>{const buttons=[...document.querySelectorAll('[data-ptz]')],msg=document.getElementById('ptzStatus');if(b.dataset.ptz!=='stop')for(const el of buttons)if(el.dataset.ptz!=='stop')el.disabled=true;try{msg.textContent='PTZ …';const r=await fetch('ptz',{method:'POST',headers:{'Content-Type':'application/json','X-Eseecloud-PTZ':'1'},body:JSON.stringify({command:b.dataset.ptz})});if(!r.ok)throw Error(await r.text());msg.textContent=T.confirmed}catch(e){msg.textContent=e.message}finally{for(const el of buttons)el.disabled=false}};
const list=document.getElementById('presetList');if(list){const msg=document.getElementById('presetStatus');let busy=false;
function render(rows){list.replaceChildren();for(const p of rows){const row=document.createElement('div');row.className='presetrow';const num=document.createElement('span');num.textContent=p.slot;const name=document.createElement('input');name.value=p.name;name.maxLength=80;name.setAttribute('aria-label',T.nameOf+p.slot);row.append(num,name);for(const [action,label] of [['goto',T.goto],['save',T.save],['rename',T.rename],['delete',T.delete]]){const b=document.createElement('button');b.textContent=label;b.onclick=async()=>{if(busy)return;if(action==='save'&&!confirm(T.confirmSave.replace('{n}',p.slot)))return;if(action==='delete'&&!confirm(T.confirmDelete.replace('{n}',p.slot)))return;await request({action,slot:p.slot,name:name.value,confirm:action==='save'||action==='delete'});};row.append(b);}const state=document.createElement('small');state.textContent={saved:T.saved,deleted:T.deleted,unknown:T.unknownStatus}[p.status]||T.unknown;row.append(state);list.append(row);}}
async function request(data){if(busy)return;busy=true;const controls=[...list.querySelectorAll('button,input'),document.getElementById('presetRefresh')];controls.forEach(b=>b.disabled=true);try{const r=await fetch('presets',data?{method:'POST',headers:{'Content-Type':'application/json','X-Eseecloud-PTZ':'1'},body:JSON.stringify(data)}:{cache:'no-store'});if(!r.ok)throw Error(await r.text());render(await r.json());msg.textContent=data?T.presetConfirmed:T.presetHint;}catch(e){msg.textContent=e.message;}finally{busy=false;controls.forEach(b=>b.disabled=false);}}
document.getElementById('presetRefresh').onclick=()=>request();request();}
</script></html>`;
}
function makeHttp({ key, controlKey, cameras, acquire, ptz, preset, lang = 'en' }) {
    return async (req, res) => {
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        const fail = (code, msg) => {
            if (!res.headersSent) {
                res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
            }
            res.end(msg);
        };
        let u;
        try {
            u = new URL(req.url, 'http://localhost');
        } catch {
            return fail(400, 'Invalid URL');
        }
        const m = u.pathname.match(
            /^\/k\/([A-Za-z0-9_-]+)\/camera\/(\d+)\/(live\.mjpeg|snapshot\.jpg|player|ptz|presets)$/,
        );
        if (!m) {
            return fail(404, 'Not found');
        }
        const equal = k => {
            if (typeof k !== 'string') {
                return false;
            }
            const a = Buffer.from(m[1]),
                b = Buffer.from(k);
            return a.length === b.length && timingSafeEqual(a, b);
        };
        const control = equal(controlKey);
        if (!control && !equal(key)) {
            return fail(403, 'Access denied');
        }
        const cam = cameras.get(Number(m[2]));
        if (!cam?.enabled) {
            return fail(404, 'Camera not enabled');
        }
        if (m[3] === 'presets') {
            if (!control || !cam.ptzAllowed || !preset) {
                return fail(403, 'PTZ not enabled');
            }
            if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
                return fail(403, 'Foreign origin');
            }
            const reply = () => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(cam.localPresets || []));
            };
            if (req.method === 'GET') {
                return reply();
            }
            if (req.method !== 'POST') {
                return fail(405, 'Only GET/POST');
            }
            if (
                req.headers['x-eseecloud-ptz'] !== '1' ||
                req.headers['content-type']?.split(';')[0] !== 'application/json'
            ) {
                return fail(415, 'JSON PTZ request required');
            }
            let body = '';
            try {
                for await (const chunk of req) {
                    body += chunk;
                    if (body.length > 2048) {
                        return fail(413, 'Request too large');
                    }
                }
                const data = JSON.parse(body);
                if (
                    !data ||
                    !['goto', 'save', 'rename', 'delete'].includes(data.action) ||
                    !Number.isInteger(data.slot) ||
                    data.slot < 1 ||
                    data.slot > 6
                ) {
                    return fail(400, 'Invalid preset');
                }
                if (['save', 'delete'].includes(data.action) && data.confirm !== true) {
                    return fail(400, 'Confirmation required');
                }
                if (data.action === 'rename' && (typeof data.name !== 'string' || data.name.length > 80)) {
                    return fail(400, 'Invalid name');
                }
                await preset(cam, data.action, data.slot, data.name);
                return reply();
            } catch (e) {
                return fail(
                    e instanceof SyntaxError ? 400 : 502,
                    e instanceof SyntaxError ? 'Invalid JSON' : e.message,
                );
            }
        }
        if (m[3] === 'ptz') {
            if (req.method !== 'POST') {
                return fail(405, 'Only POST');
            }
            if (!control || !cam.ptzAllowed || !ptz) {
                return fail(403, 'PTZ not enabled');
            }
            if (
                req.headers['x-eseecloud-ptz'] !== '1' ||
                req.headers['content-type']?.split(';')[0] !== 'application/json'
            ) {
                return fail(415, 'JSON PTZ request required');
            }
            // No CORS permissions are provided. Reject cross-origin browser requests explicitly.
            if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
                return fail(403, 'Foreign origin');
            }
            let body = '';
            try {
                for await (const chunk of req) {
                    body += chunk;
                    if (body.length > 1024) {
                        return fail(413, 'Request too large');
                    }
                }
                const data = JSON.parse(body);
                if (!data || !['up', 'down', 'left', 'right', 'stop'].includes(data.command)) {
                    return fail(400, 'Invalid PTZ command');
                }
                await ptz(cam, data.command);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end('{"ok":true}');
            } catch (e) {
                return fail(
                    e instanceof SyntaxError ? 400 : 502,
                    e instanceof SyntaxError ? 'Invalid JSON' : e.message,
                );
            }
        }
        if (req.method !== 'GET') {
            return fail(405, 'Only GET');
        }
        if (m[3] === 'player') {
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Security-Policy':
                    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
            });
            return res.end(playerPage(cam, control && cam.ptzAllowed, typeof lang === 'function' ? lang() : lang));
        }
        const q = u.searchParams.get('quality') || cam.quality;
        if (!['hd', 'sd'].includes(q)) {
            return fail(400, 'Quality must be hd or sd');
        }
        const video = acquire(cam, q);
        if (!video) {
            res.setHeader('Retry-After', '5');
            return fail(503, 'Maximum number of NVR streams reached');
        }
        if (m[3] === 'live.mjpeg') {
            video.stream(res);
        } else {
            video.snapshot(res);
        }
    };
}
module.exports = { makeHttp, playerPage, playerText };
