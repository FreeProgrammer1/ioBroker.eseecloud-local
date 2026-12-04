'use strict';
const esc = (v) =>
    String(v ?? '').replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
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
function summary(cameras) {
    const rows = [...cameras.values()]
        .map((c) => {
            const d = c.data;
            const configured = d.inventoryKnown
                ? d.configured
                    ? 'Ja'
                    : 'Frei'
                : d.detected
                  ? 'Stream erkannt'
                  : 'Unbekannt';
            const online =
                d.inventoryKnown && !d.configured
                    ? '—'
                    : d.nvrStatusKnown
                      ? d.nvrOnline
                          ? 'Online'
                          : 'Offline / ' + (d.nvrStatus || '')
                      : d.streamOnline
                        ? 'Stream online'
                        : 'Unbekannt';
            const cap =
                {
                    confirmed: 'Bestätigt',
                    'nvr-supported': 'NVR bestätigt',
                    'nvr-unsupported': 'NVR: nein',
                    manual: 'Manuell',
                    unknown: 'Unbekannt',
                }[d.ptzCapability] || 'Unbekannt';
            return `<tr>${[c.id, c.name, d.model || '—', configured, c.enabled ? '✓ Aktiv' : '— Aus', online, d.inventoryKnown && !d.configured ? '—' : cap + (c.ptzAllowed ? ' · freigegeben' : ' · gesperrt')].map((v) => `<td style="padding:5px 8px;border-bottom:1px solid #8885">${esc(v)}</td>`).join('')}</tr>`;
        })
        .join('');
    return `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;text-align:left"><thead><tr>${['Kanal', 'Name', 'Modell', 'Erkannt', 'Aktiv', 'NVR-Status', 'PTZ'].map((v) => `<th style="padding:5px 8px">${v}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table><p>Ist-Zustand der laufenden Instanz beim Öffnen. Zum Aktualisieren Einstellungen erneut öffnen.</p></div>`;
}
module.exports = { activationMode, ptzPolicy, capability, resolvePtz, effectiveEnabled, onlineState, summary };
