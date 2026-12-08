'use strict';
const { timingSafeEqual } = require('node:crypto');
const escape = s =>
    String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function presetPanel() {
    return `<section class="presets"><h3>Gespeicherte Positionen</h3><div id="presetList"></div><small id="presetStatus">Namen und Speicherstatus lokal in ioBroker; vorhandene App-Positionen können unbekannt sein.</small><button id="presetRefresh">Aktualisieren</button></section>`;
}
function playerPage(cam, control = false) {
    return `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escape(cam.name)}</title><style>*{box-sizing:border-box}body{margin:0;background:#111b24;color:#eef6fa;font:15px system-ui;display:flex;flex-direction:column;min-height:100vh}header{display:flex;align-items:center;gap:8px;padding:10px;flex-wrap:wrap}strong{margin-right:auto}button{background:#284557;color:white;border:1px solid #486777;border-radius:6px;padding:8px 12px;cursor:pointer}button.active{background:#147d70}main{display:grid;place-items:center;flex:1;min-height:0}img{width:100%;height:auto;max-height:calc(100vh - 60px);object-fit:contain}small{padding:5px 10px;color:#b1c2cc}.ptz{display:flex;justify-content:center;align-items:center;gap:6px;flex-wrap:wrap;padding:6px}.ptz button{min-width:42px;font-size:18px}.ptz button:disabled,button:disabled{opacity:.5}.presets{padding:10px;max-width:760px;width:100%;margin:auto}.presets h3{margin:0 0 8px}.presetrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:5px 0}.presetrow input{flex:1;min-width:100px;background:#1a2934;color:white;border:1px solid #486777;border-radius:6px;padding:8px}.presetrow small{width:100%;padding:0 0 5px 24px}.presets button{font-size:13px}.presets #presetStatus{display:block;min-height:28px}</style><header><strong>${escape(cam.name)}</strong><button id="sd">SD</button><button id="hd">HD</button><button id="pause">Pause</button><button id="full">Vollbild</button></header><main><img id="image" alt="Kamerabild"></main>${control ? '<section class="ptz" aria-label="PTZ"><button data-ptz="left" aria-label="Links">←</button><button data-ptz="up" aria-label="Oben">↑</button><button data-ptz="stop" aria-label="Stopp">■</button><button data-ptz="down" aria-label="Unten">↓</button><button data-ptz="right" aria-label="Rechts">→</button><small id="ptzStatus">Kurze Bewegung (500 ms)</small></section>' : ''}${control ? presetPanel() : ''}<small id="status">Verbindung wird aufgebaut …</small><script>const img=document.getElementById('image'),status=document.getElementById('status');let quality='${cam.quality === 'hd' ? 'hd' : 'sd'}',paused=false,retry;function play(){window.clearTimeout(retry);if(paused||document.hidden)return;img.src='live.mjpeg?quality='+quality+'&t='+Date.now();status.textContent='Livebild angefordert · '+quality.toUpperCase();document.getElementById('sd').classList.toggle('active',quality==='sd');document.getElementById('hd').classList.toggle('active',quality==='hd')}function stop(){window.clearTimeout(retry);img.removeAttribute('src')}img.onerror=()=>{if(!paused&&!document.hidden){status.textContent='Kein Bild – neuer Versuch in 5 s';window.clearTimeout(retry);retry=window.setTimeout(play,5000)}};for(const q of ['sd','hd'])document.getElementById(q).onclick=()=>{quality=q;paused=false;document.getElementById('pause').textContent='Pause';stop();play()};document.getElementById('pause').onclick=e=>{paused=!paused;e.target.textContent=paused?'Start':'Pause';if(paused){stop();status.textContent='Pausiert'}else play()};document.getElementById('full').onclick=()=>{if(document.fullscreenElement)document.exitFullscreen();else document.documentElement.requestFullscreen?.().catch(()=>{status.textContent='Vollbild hier nicht verfügbar'})};document.addEventListener('visibilitychange',()=>document.hidden?stop():play());window.addEventListener('pagehide',stop);window.addEventListener('pageshow',()=>{if(!img.getAttribute('src'))play()});play();for(const b of document.querySelectorAll('[data-ptz]'))b.onclick=async()=>{const buttons=[...document.querySelectorAll('[data-ptz]')],msg=document.getElementById('ptzStatus');if(b.dataset.ptz!=='stop')for(const el of buttons)if(el.dataset.ptz!=='stop')el.disabled=true;try{msg.textContent='PTZ …';const r=await fetch('ptz',{method:'POST',headers:{'Content-Type':'application/json','X-Eseecloud-PTZ':'1'},body:JSON.stringify({command:b.dataset.ptz})});if(!r.ok)throw Error(await r.text());msg.textContent='Befehl bestätigt'}catch(e){msg.textContent=e.message}finally{for(const el of buttons)el.disabled=false}};
const list=document.getElementById('presetList');if(list){const msg=document.getElementById('presetStatus');let busy=false;
function render(rows){list.replaceChildren();for(const p of rows){const row=document.createElement('div');row.className='presetrow';const num=document.createElement('span');num.textContent=p.slot;const name=document.createElement('input');name.value=p.name;name.maxLength=80;name.setAttribute('aria-label','Name Position '+p.slot);row.append(num,name);for(const [action,label] of [['goto','Anfahren'],['save','Speichern'],['rename','Name ändern'],['delete','Löschen*']]){const b=document.createElement('button');b.textContent=label;b.onclick=async()=>{if(busy)return;if(action==='save'&&!confirm('Position '+p.slot+' in der Kamera speichern? Eine bereits vorhandene Position (auch aus der App) wird möglicherweise überschrieben.'))return;if(action==='delete'&&!confirm('Position '+p.slot+' in der Kamera löschen? Diese Funktion ist am Gerät noch nicht getestet.'))return;await request({action,slot:p.slot,name:name.value,confirm:action==='save'||action==='delete'});};row.append(b);}const state=document.createElement('small');state.textContent={saved:'Zuletzt über ioBroker gespeichert',deleted:'Zuletzt über ioBroker gelöscht',unknown:'Speicherstatus unbekannt'}[p.status]||'Unbekannt';row.append(state);list.append(row);}}
async function request(data){if(busy)return;busy=true;const controls=[...list.querySelectorAll('button,input'),document.getElementById('presetRefresh')];controls.forEach(b=>b.disabled=true);try{const r=await fetch('presets',data?{method:'POST',headers:{'Content-Type':'application/json','X-Eseecloud-PTZ':'1'},body:JSON.stringify(data)}:{cache:'no-store'});if(!r.ok)throw Error(await r.text());render(await r.json());msg.textContent=data?'Befehl bestätigt. Kamerabewegung kann noch laufen.':'* Löschen und Speichern weiterer Plätze noch nicht am Gerät getestet.';}catch(e){msg.textContent=e.message;}finally{busy=false;controls.forEach(b=>b.disabled=false);}}
document.getElementById('presetRefresh').onclick=()=>request();request();}
</script></html>`;
}
function makeHttp({ key, controlKey, cameras, acquire, ptz, preset }) {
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
            return fail(400, 'Ungültige URL');
        }
        const m = u.pathname.match(
            /^\/k\/([A-Za-z0-9_-]+)\/camera\/(\d+)\/(live\.mjpeg|snapshot\.jpg|player|ptz|presets)$/,
        );
        if (!m) {
            return fail(404, 'Nicht gefunden');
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
            return fail(403, 'Kein Zugriff');
        }
        const cam = cameras.get(Number(m[2]));
        if (!cam?.enabled) {
            return fail(404, 'Kamera nicht aktiviert');
        }
        if (m[3] === 'presets') {
            if (!control || !cam.ptzAllowed || !preset) {
                return fail(403, 'PTZ nicht freigegeben');
            }
            if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
                return fail(403, 'Fremder Ursprung');
            }
            const reply = () => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(cam.localPresets || []));
            };
            if (req.method === 'GET') {
                return reply();
            }
            if (req.method !== 'POST') {
                return fail(405, 'Nur GET/POST');
            }
            if (
                req.headers['x-eseecloud-ptz'] !== '1' ||
                req.headers['content-type']?.split(';')[0] !== 'application/json'
            ) {
                return fail(415, 'JSON-PTZ-Anfrage erforderlich');
            }
            let body = '';
            try {
                for await (const chunk of req) {
                    body += chunk;
                    if (body.length > 2048) {
                        return fail(413, 'Anfrage zu groß');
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
                    return fail(400, 'Ungültige Position');
                }
                if (['save', 'delete'].includes(data.action) && data.confirm !== true) {
                    return fail(400, 'Bestätigung erforderlich');
                }
                if (data.action === 'rename' && (typeof data.name !== 'string' || data.name.length > 80)) {
                    return fail(400, 'Ungültiger Name');
                }
                await preset(cam, data.action, data.slot, data.name);
                return reply();
            } catch (e) {
                return fail(
                    e instanceof SyntaxError ? 400 : 502,
                    e instanceof SyntaxError ? 'Ungültiges JSON' : e.message,
                );
            }
        }
        if (m[3] === 'ptz') {
            if (req.method !== 'POST') {
                return fail(405, 'Nur POST');
            }
            if (!control || !cam.ptzAllowed || !ptz) {
                return fail(403, 'PTZ nicht freigegeben');
            }
            if (
                req.headers['x-eseecloud-ptz'] !== '1' ||
                req.headers['content-type']?.split(';')[0] !== 'application/json'
            ) {
                return fail(415, 'JSON-PTZ-Anfrage erforderlich');
            }
            // No CORS permissions are provided. Reject cross-origin browser requests explicitly.
            if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
                return fail(403, 'Fremder Ursprung');
            }
            let body = '';
            try {
                for await (const chunk of req) {
                    body += chunk;
                    if (body.length > 1024) {
                        return fail(413, 'Anfrage zu groß');
                    }
                }
                const data = JSON.parse(body);
                if (!data || !['up', 'down', 'left', 'right', 'stop'].includes(data.command)) {
                    return fail(400, 'Ungültiger PTZ-Befehl');
                }
                await ptz(cam, data.command);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end('{"ok":true}');
            } catch (e) {
                return fail(
                    e instanceof SyntaxError ? 400 : 502,
                    e instanceof SyntaxError ? 'Ungültiges JSON' : e.message,
                );
            }
        }
        if (req.method !== 'GET') {
            return fail(405, 'Nur GET');
        }
        if (m[3] === 'player') {
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Security-Policy':
                    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
            });
            return res.end(playerPage(cam, control && cam.ptzAllowed));
        }
        const q = u.searchParams.get('quality') || cam.quality;
        if (!['hd', 'sd'].includes(q)) {
            return fail(400, 'Qualität muss hd oder sd sein');
        }
        const video = acquire(cam, q);
        if (!video) {
            res.setHeader('Retry-After', '5');
            return fail(503, 'Maximale Anzahl NVR-Streams erreicht');
        }
        if (m[3] === 'live.mjpeg') {
            video.stream(res);
        } else {
            video.snapshot(res);
        }
    };
}
module.exports = { makeHttp, playerPage };
