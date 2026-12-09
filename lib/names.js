'use strict';

/**
 * Readable object names (English and German) for the states of a camera channel.
 * Older versions used the technical id as name; such names are replaced on upgrade.
 */
const cameraStateNames = {
    nvrName: ['Camera title on the NVR', 'Kameratitel im NVR'],
    streamConfigKnown: ['Stream configuration known', 'Stream-Konfiguration bekannt'],
    streamCount: ['Number of streams', 'Anzahl Streams'],
    hdResolution: ['HD resolution', 'HD-Auflösung'],
    hdWidth: ['HD width', 'HD-Breite'],
    hdHeight: ['HD height', 'HD-Höhe'],
    hdFps: ['HD frame rate', 'HD-Bildrate'],
    hdCodec: ['HD codec', 'HD-Codec'],
    hdBitrate: ['HD bitrate', 'HD-Bitrate'],
    sdResolution: ['SD resolution', 'SD-Auflösung'],
    sdWidth: ['SD width', 'SD-Breite'],
    sdHeight: ['SD height', 'SD-Höhe'],
    sdFps: ['SD frame rate', 'SD-Bildrate'],
    sdCodec: ['SD codec', 'SD-Codec'],
    sdBitrate: ['SD bitrate', 'SD-Bitrate'],
    configured: ['Configured on the NVR', 'Im NVR konfiguriert'],
    inventoryKnown: ['Listed in the NVR camera list', 'In der NVR-Kameraliste enthalten'],
    model: ['Camera model', 'Kameramodell'],
    protocol: ['Camera protocol', 'Kameraprotokoll'],
    interfaceType: ['Interface type', 'Schnittstellentyp'],
    firmware: ['Camera firmware', 'Kamera-Firmware'],
    humanDetection: ['Human detection supported', 'Personenerkennung unterstützt'],
    faceDetection: ['Face detection supported', 'Gesichtserkennung unterstützt'],
    ptzCapability: ['PTZ capability', 'PTZ-Fähigkeit'],
    nvrOnline: ['Online according to the NVR', 'Laut NVR online'],
    nvrStatusKnown: ['NVR status known', 'NVR-Status bekannt'],
    nvrStatus: ['NVR status text', 'NVR-Statustext'],
    wifiSignal: ['WiFi signal (raw NVR value)', 'WLAN-Signal (NVR-Rohwert)'],
    detected: ['Detected by channel search', 'Von der Kanalsuche erkannt'],
    scanStatus: ['Channel search status', 'Status der Kanalsuche'],
    scanError: ['Channel search error', 'Fehler der Kanalsuche'],
    detectedQuality: ['Quality found by channel search', 'Von der Kanalsuche gefundene Qualität'],
    lastScan: ['Last channel search', 'Letzte Kanalsuche'],
    name: ['Camera name', 'Kameraname'],
    enabled: ['Camera enabled', 'Kamera aktiviert'],
    quality: ['Default quality (sd/hd)', 'Standardqualität (sd/hd)'],
    online: ['Camera reachable', 'Kamera erreichbar'],
    unreachable: ['Camera unreachable', 'Kamera nicht erreichbar'],
    streamOnline: ['Video stream running', 'Videostream läuft'],
    active: ['Video processing active', 'Videoverarbeitung aktiv'],
    clients: ['Number of viewers', 'Anzahl Zuschauer'],
    codec: ['Video codec of the stream', 'Videocodec des Streams'],
    width: ['Stream width', 'Stream-Breite'],
    height: ['Stream height', 'Stream-Höhe'],
    fps: ['Stream frame rate', 'Stream-Bildrate'],
    lastError: ['Last error', 'Letzter Fehler'],
    streamUrl: ['MJPEG live stream URL', 'URL MJPEG-Livestream'],
    snapshotUrl: ['Snapshot URL', 'URL Einzelbild'],
    playerUrl: ['Web player URL', 'URL Web-Player'],
    ptzPlayerUrl: ['Web player URL with PTZ', 'URL Web-Player mit PTZ'],
};

const ptzStateNames = {
    allowed: ['PTZ enabled', 'PTZ freigegeben'],
    command: ['PTZ command', 'PTZ-Befehl'],
    speed: ['PTZ speed (1-5)', 'PTZ-Geschwindigkeit (1-5)'],
    lastError: ['Last PTZ error', 'Letzter PTZ-Fehler'],
    presetsAvailable: ['Presets available', 'Positionen verfügbar'],
    configurationKnown: ['PTZ configuration known', 'PTZ-Konfiguration bekannt'],
    protocol: ['PTZ protocol', 'PTZ-Protokoll'],
    nvrSpeed: ['PTZ speed configured on the NVR', 'Im NVR konfigurierte PTZ-Geschwindigkeit'],
    tourActive: ['PTZ tour active', 'PTZ-Tour aktiv'],
    tourCount: ['Number of PTZ tours', 'Anzahl PTZ-Touren'],
    presetCount: ['Number of presets on the NVR', 'Anzahl Positionen im NVR'],
    presetSlots: ['Preset slots on the NVR (JSON)', 'Positionsplätze im NVR (JSON)'],
    presets: ['Presets on the NVR (JSON)', 'Positionen im NVR (JSON)'],
};

const presetStateNames = {
    name: ['Preset name', 'Name der Position'],
    status: ['Last save status', 'Letzter Speicherstatus'],
    goto: ['Go to preset', 'Position anfahren'],
    save: ['Save current position', 'Aktuelle Position speichern'],
    delete: ['Delete preset', 'Position löschen'],
};

/**
 * @param {Record<string, string[]>} table name table
 * @param {string} key state id (last part)
 * @returns {{en: string, de: string} | string} translated name, or the key if unknown
 */
function nameOf(table, key) {
    const entry = table[key];
    return entry ? { en: entry[0], de: entry[1] } : key;
}

module.exports = { cameraStateNames, ptzStateNames, presetStateNames, nameOf };
