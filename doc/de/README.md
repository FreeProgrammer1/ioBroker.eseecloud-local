# EseeCloud Local – Anleitung (Deutsch)

Lokaler Kameraabruf von EseeCloud-/Juan-NVRs über KP2P (WebSocket), **ohne Hersteller-Cloud**. Der Adapter verbindet sich im LAN mit dem NVR, wandelt den H.264/H.265-Stream mit FFmpeg in MJPEG um und stellt URLs für Lovelace, VIS und VIS-2 bereit. Entwickelt und getestet mit W-NVR K8210-3WS, Firmware 3.6.2.22M. Die Geräte stammen von Guangdong Juan Intelligent Technology und werden unter vielen Markennamen verkauft (z. B. Hiseeu); eingerichtet werden sie mit der Hersteller-App **EseeCloud** (früher IP Pro): [EseeCloud im App Store](https://apps.apple.com/app/id1032277907).

## Voraussetzungen

- Node.js 22 oder neuer, js-controller >= 6.0.11, Admin >= 7.6.20.
- Eine von `ffmpeg-static` unterstützte Plattform. Die FFmpeg-Datei wird einmalig bei der Installation heruntergeladen (npm-Installationsskripte dürfen nicht deaktiviert sein). Keine zusätzliche Systemsoftware nötig (kein apt install ffmpeg, VLC, go2rtc oder RTSP-Server). Danach braucht der Adapter kein Internet.

## Installation

Über Admin > Adapter: „EseeCloud Local“ suchen und installieren, danach eine Instanz anlegen.

## Erste Inbetriebnahme

1. Admin > Instanzen > eseecloud-local.0 > Einstellungen.
2. NVR-IP, KP2P-Port (Standard 10000), Benutzer und Passwort eintragen. Möglichst einen NVR-Benutzer nur mit Ansichtsrechten verwenden.
3. „ioBroker-IP für Bild-URLs“ bei Bedarf setzen (IP des ioBroker-Hosts, **nicht** die NVR-IP). Leer = automatische Ermittlung, bevorzugt im gleichen /24-Netz wie der NVR; bei Docker/VLANs ggf. falsch.
4. Speichern. Ohne NVR-Adresse startet die Instanz, meldet eine Warnung und wartet auf die Konfiguration.
5. Unter Objekte > eseecloud-local.0 > camera > N den Wert `playerUrl` kopieren und im Browser öffnen. Beim H.265-Stream kann das erste Bild etwas dauern. Bei Fehlern `lastError` und das ioBroker-Protokoll prüfen.

`info.connection` ist `true`, wenn der KP2P-Port des NVR erreichbar ist **und** der NVR die Anmeldung akzeptiert hat (geprüft über die HTTP-Kameraliste, die Kanalsuche oder einen laufenden Stream). Bei falschem Passwort bleibt es `false`, im Protokoll erscheint eine Warnung.

## Kanalsuche und Freigabe

- Bei „HTTP-Kameraliste und NVR-Status nutzen“ liest der Adapter `/netsdk/Channel/IPCamInfo`, `/netsdk/Stat/IPC`, `/netsdk/Stream` und `/netsdk/Stream/Encode` per GET (HTTP-Port 80, einstellbar), beim Start und regelmäßig (Standard 30 s).
- Ist die HTTP-Liste nicht verfügbar, prüft der Adapter die Kanäle nacheinander per KP2P (erst SD, dann HD). Bestätigt gilt ein Kanal bei erfolgreicher Anmeldung, gültigen Videometadaten, Schlüsselbild und einem weiteren Videopaket. „Nicht bestätigt“ heißt nicht sicher „nicht vorhanden“. Bei Anmelde- oder Netzfehler bricht die Suche ab.
- `info.scan` auf `true` setzen startet die Suche erneut.
- Freigabe pro Kanal in der Tabelle: **Automatisch** (NVR-Liste, Auto-Aktivierung und Suchbereich), **Ein** (manuell), **Aus** (hat Vorrang). Kanalnummern 1–10 im Adapter entsprechen 0–9 im Protokoll.
- Standardnamen „Kamera N“ werden durch den NVR-Titel ersetzt, eigene Namen bleiben erhalten.

## Datenpunkte

- `camera.N.playerUrl`, `streamUrl`, `snapshotUrl`, `ptzPlayerUrl`: URLs mit geheimem Schlüssel.
- `camera.N.quality`: Standardqualität `sd`/`hd` (schreibbar, gilt für neue Aufrufe).
- `online` (NVR-Status, sonst Videostatus) und `unreachable` (umgekehrter Wert, Rolle `indicator.maintenance.unreach`), `streamOnline` (Bild tatsächlich verfügbar), `active` (Verarbeitung läuft), `clients`.
- `quality` und `ptz.speed` behalten ihren Wert nach einem Neustart. Wird die Standardqualität in den Instanzeinstellungen geändert, gilt beim nächsten Start der neue Wert.
- `nvrName`, `model`, `firmware`, `nvrStatus`, `wifiSignal` (unveränderter NVR-Wert, keine bestätigte Prozentangabe), `configured`, `inventoryKnown`.
- `hd…`/`sd…`: Encoderkonfiguration des NVR, kein Nachweis eines aktiven Streams.
- `detected`, `scanStatus`, `scanError`, `detectedQuality`, `lastScan`: Ergebnis der Suche.
- `codec`, `width`, `height`, `fps`: Eingangsdaten des laufenden Streams. Der MJPEG-Ausgang ist auf 800 px (SD) bzw. max. 1920 px (HD) Breite skaliert, standardmäßig 5 Bilder/s. Kein Ton, keine Aufzeichnung.

## Visualisierung

**Lovelace** – iframe-Karte mit der vollständigen `playerUrl`:

```yaml
type: iframe
url: 'HIER_DEN_VOLLSTAENDIGEN_playerUrl_EINFUEGEN'
aspect_ratio: '60%'
```

**VIS / VIS-2** – Bild-Widget mit `streamUrl` (MJPEG) bzw. `snapshotUrl` mit periodischer Aktualisierung, oder iFrame-Widget mit `playerUrl` (HD/SD, Pause, Vollbild).

Player, Livebild und Snapshot derselben Kamera und Qualität teilen sich eine NVR-Session. Das Session-Limit gilt über alle Kameras. Nach der Leerlaufzeit (Standard 15 s) wird der Stream beendet. Der Webserver spricht nur HTTP; HTTPS-Dashboards blockieren ihn ggf. als Mixed Content – dann einen Reverse-Proxy nutzen.

## PTZ

- PTZ wird nur freigegeben, wenn der NVR die Fähigkeit bestätigt oder der Kanal in der Tabelle auf „Manuell freigeben“ / „Bestätigt“ steht. Modell, Firmware oder Kanalnummer werden nicht als Nachweis gewertet. Diagnose unter `info.ptzDiscovery`.
- `camera.N.ptzPlayerUrl` öffnet den Player mit PTZ-Tasten (separater Schlüssel).
- `camera.N.ptz.command`: `up`, `down`, `left`, `right`, `stop`. Jeder Befehl bewegt 500 ms und sendet dann STOP (bei Fehler einmal wiederholt). Bei Netzverlust ist ein physischer Stopp nicht garantiert.
- `camera.N.ptz.speed`: 1–5.
- Am Gerät bestätigt: links und Stopp. Oben, unten und rechts sind noch zu prüfen.

### Positionen (Presets)

- Im PTZ-Player sechs Plätze mit Namen, Anfahren, Speichern und Löschen. Speichern und Löschen müssen im Player bestätigt werden, weil App-Positionen überschrieben werden können.
- Datenpunkte `camera.N.ptz.preset.1` bis `.6`: `name`, `goto`, `save`, `delete` (Buttons), `status` (unknown/saved/deleted – nur der letzte eigene Schreibstatus). Direkte Datenpunktbefehle wirken ohne zusätzliche Bestätigung.
- Am Gerät bestätigt: Anfahren 1 und 2, Speichern 1. Weitere Plätze und Löschen sind experimentell. Eine positive Antwort bestätigt den Befehl, nicht die Position. Vor dem Speichern die Bewegung abwarten.

## Sicherheit

NVR-Passwort und Zugriffsschlüssel werden verschlüsselt gespeichert. Kein Passwort in URLs oder in der FFmpeg-Kommandozeile. Bild- und PTZ-URLs enthalten geheime Schlüssel – nicht veröffentlichen, Objektexporte nicht ungeschwärzt weitergeben. HTTP und KP2P sind unverschlüsselt: **keine Portfreigabe ins Internet**, Bind-Adresse möglichst auf die LAN-Schnittstelle setzen.

## Lizenzen

MIT, siehe [LICENSE](../../LICENSE). KP2P-Transport abgeleitet von dooxlait/hiseeu-kp2p (MIT). FFmpeg über `ffmpeg-static` (GPL-3.0-or-later), siehe [licenses/THIRD-PARTY.md](../../licenses/THIRD-PARTY.md).
