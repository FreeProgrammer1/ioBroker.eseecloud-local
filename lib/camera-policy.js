'use strict';
const { SUMMARY, textsFor } = require('./ui-text');
const esc = v =>
    String(v ?? '').replace(
        /[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
function activationMode(row) {
    return ['auto', 'on', 'off'].includes(row.activationMode)
        ? row.activationMode
        : row.enabled === true
          ? 'on'
          : 'auto';
}
function ptzPolicy(row) {
    return ['auto', 'manual', 'off', 'confirmed'].includes(row.ptzPolicy)
        ? row.ptzPolicy
        : row.ptzMode === 'manual'
          ? 'manual'
          : 'auto';
}
function capability(row) {
    return row?.configured && ['nvr-supported', 'nvr-unsupported'].includes(row.ptzCapability)
        ? row.ptzCapability
        : 'unknown';
}
function resolvePtz(cam, cfg) {
    const evidence = cam.ptzEvidence || 'unknown';
    const policy = cam.ptzMode;
    const cap =
        evidence === 'nvr-supported' || evidence === 'nvr-unsupported'
            ? evidence
            : policy === 'confirmed'
              ? 'confirmed'
              : policy === 'manual'
                ? 'manual'
                : 'unknown';
    return {
        capability: cap,
        allowed:
            cfg.ptzEnabled !== false &&
            cam.enabled &&
            policy !== 'off' &&
            evidence !== 'nvr-unsupported' &&
            (policy === 'manual' || policy === 'confirmed' || (policy === 'auto' && evidence === 'nvr-supported')),
    };
}
function effectiveEnabled(cam, cfg, detected) {
    return cam.activationMode === 'off'
        ? false
        : cam.activationMode === 'on'
          ? true
          : cfg.autoActivate !== false &&
            cam.id <=
                (Number.isInteger(Number(cfg.scanChannels)) &&
                Number(cfg.scanChannels) >= 1 &&
                Number(cfg.scanChannels) <= 10
                    ? Number(cfg.scanChannels)
                    : 10) &&
            Boolean(detected);
}
function onlineState(cam, streamOnline) {
    return cam.data.nvrStatusKnown
        ? cam.data.configured === false && cam.data.inventoryKnown
            ? false
            : cam.data.nvrOnline === true
        : Boolean(streamOnline);
}
/**
 * HTML table of the current camera state for the admin settings page.
 *
 * @param {Map<number, {id: number, name: string, enabled: boolean, ptzAllowed: boolean, data: Record<string, unknown>}>} cameras cameras of the running instance
 * @param {string} [lang] system language (all ioBroker languages, English as fallback)
 */
function summary(cameras, lang = 'en') {
    const t = textsFor(SUMMARY, lang);
    const caps = {
        confirmed: t.capConfirmed,
        'nvr-supported': t.capNvrSupported,
        'nvr-unsupported': t.capNvrUnsupported,
        manual: t.capManual,
        unknown: t.unknown,
    };
    const rows = [...cameras.values()]
        .map(c => {
            const d = c.data;
            const configured = d.inventoryKnown
                ? d.configured
                    ? t.yes
                    : t.free
                : d.detected
                  ? t.streamDetected
                  : t.unknown;
            const online =
                d.inventoryKnown && !d.configured
                    ? '—'
                    : d.nvrStatusKnown
                      ? d.nvrOnline
                          ? 'Online'
                          : `Offline / ${d.nvrStatus || ''}`
                      : d.streamOnline
                        ? t.streamOnline
                        : t.unknown;
            const cap = caps[d.ptzCapability] || t.unknown;
            const ptz = d.inventoryKnown && !d.configured ? '—' : cap + (c.ptzAllowed ? t.allowed : t.blocked);
            return `<tr>${[c.id, c.name, d.model || '—', configured, c.enabled ? t.active : t.off, online, ptz].map(v => `<td style="padding:5px 8px;border-bottom:1px solid #8885">${esc(v)}</td>`).join('')}</tr>`;
        })
        .join('');
    return `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;text-align:left"><thead><tr>${[t.hChannel, t.hName, t.hModel, t.hDetected, t.hActive, t.hNvrStatus, t.hPtz].map(v => `<th style="padding:5px 8px">${esc(v)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table><p>${esc(t.note)}</p></div>`;
}
module.exports = { activationMode, ptzPolicy, capability, resolvePtz, effectiveEnabled, onlineState, summary };
