<img src="admin/eseecloud-local.svg" alt="Logo" width="80">

# ioBroker.eseecloud-local

[![NPM version](https://img.shields.io/npm/v/iobroker.eseecloud-local.svg)](https://www.npmjs.com/package/iobroker.eseecloud-local)
[![Downloads](https://img.shields.io/npm/dm/iobroker.eseecloud-local.svg)](https://www.npmjs.com/package/iobroker.eseecloud-local)
![Number of Installations](https://iobroker.live/badges/eseecloud-local-installed.svg)
![Test and Release](https://github.com/FreeProgrammer1/ioBroker.eseecloud-local/workflows/Test%20and%20Release/badge.svg)

[![NPM](https://nodei.co/npm/iobroker.eseecloud-local.png?downloads=true)](https://nodei.co/npm/iobroker.eseecloud-local/)

**Deutsche Anleitung:** [doc/de/README.md](doc/de/README.md)

## EseeCloud Local adapter for ioBroker

Local live video from EseeCloud / Juan based NVRs (KP2P protocol over WebSocket) **without the manufacturer cloud**.
The adapter connects to the NVR in your LAN, converts the H.264/H.265 stream with FFmpeg to MJPEG and provides
URLs that can be used directly in Lovelace, VIS and VIS-2:

- `playerUrl` – small web player with SD/HD switch, pause and full screen
- `streamUrl` – MJPEG live stream (`multipart/x-mixed-replace`)
- `snapshotUrl` – single JPEG image
- `ptzPlayerUrl` – player with PTZ buttons and preset management (only for channels with PTZ enabled)

Developed and tested with a W-NVR K8210-3WS (firmware 3.6.2.22M). Other EseeCloud/KP2P devices may work but are not verified.

The NVRs and cameras are made by Guangdong Juan Intelligent Technology and sold under many brand names
(for example Hiseeu). They are managed with the manufacturer app **EseeCloud** (formerly IP Pro):
[EseeCloud in the App Store](https://apps.apple.com/app/id1032277907).
If your device is set up with this app, the adapter can most likely talk to it.

### Features

- Automatic channel detection via the NVR HTTP camera list (`/netsdk/Channel/IPCamInfo`), with a read-only KP2P stream probe as fallback
- Periodic NVR status (online state, WiFi signal, model, firmware), camera titles and encoder configuration
- Streams are only started while somebody is watching and stopped after an idle time; the number of simultaneous NVR sessions is limited
- PTZ direction control (short 500 ms moves followed by STOP) and up to six local presets (recall, save, experimental delete)
- No cloud connection, no changes of NVR settings except explicitly triggered PTZ / preset commands

## Requirements

- Node.js 22 or newer (built-in WebSocket client), js-controller >= 6.0.11, admin >= 7.6.20
- A platform supported by [`ffmpeg-static`](https://www.npmjs.com/package/ffmpeg-static). The FFmpeg binary is downloaded once during installation; npm install scripts must not be disabled. No system FFmpeg, VLC, go2rtc or RTSP server is required.

## Configuration

1. Enter NVR IP/hostname, KP2P port (default `10000`), user and password. A user with view-only rights is recommended.
2. Optionally set the IP of the ioBroker host used in the generated URLs (empty = automatic; may be wrong in Docker/VLAN setups).
3. Start the instance. With *Search cameras on adapter start* and *Activate found cameras automatically* the configured NVR channels are enabled automatically.
4. Copy `eseecloud-local.0.camera.<N>.playerUrl` from the object tree and open it in a browser.

The camera table allows per channel: activation (automatic / on / off), name, default quality (SD/HD) and PTZ mode
(automatic / off / enable manually / confirmed). Automatic PTZ is only enabled when the NVR confirms the capability.
The admin page shows the current state of the running instance above the table.

## States

| State | Description |
| --- | --- |
| `info.connection` | KP2P port of the NVR reachable **and** login accepted by the NVR (checked via the HTTP camera list, the channel search or a running stream) |
| `info.scan` | Button: start channel search again |
| `info.scanning`, `info.scanProgress`, `info.detectedCount` | Progress and result of the channel search |
| `info.inventoryAvailable`, `info.statusAvailable`, `info.configuredCount`, `info.onlineCount` | Result of the NVR HTTP queries |
| `info.ptzDiscovery` | Read-only diagnostics of PTZ related NVR fields (no credentials) |
| `camera.<N>.playerUrl` / `streamUrl` / `snapshotUrl` / `ptzPlayerUrl` | URLs for visualisations (contain a secret key) |
| `camera.<N>.quality` | Default quality `sd` / `hd` (writable) |
| `camera.<N>.online`, `unreachable` | Camera reachable according to the NVR (or a running stream); `unreachable` is the inverted value with role `indicator.maintenance.unreach` |
| `camera.<N>.streamOnline`, `active`, `clients` | Running video stream, video processing, number of viewers |
| `camera.<N>.nvrName`, `model`, `firmware`, `nvrStatus`, `wifiSignal` | Information from the NVR |
| `camera.<N>.hd*` / `sd*` | Encoder configuration of the NVR |
| `camera.<N>.ptz.command` | `up`, `down`, `left`, `right`, `stop` (writable) |
| `camera.<N>.ptz.speed` | PTZ speed 1–5 |
| `camera.<N>.ptz.preset.<1-6>.name/goto/save/delete/status` | Local preset management |

## Visualisation

**Lovelace:** iframe card with the full `playerUrl`:

```yaml
type: iframe
url: 'PASTE_THE_FULL_playerUrl_HERE'
aspect_ratio: '60%'
```

**VIS / VIS-2:** image widget with `streamUrl` (MJPEG) or `snapshotUrl` with periodic refresh, or an iFrame widget with `playerUrl`.

The built-in web server only speaks HTTP. HTTPS dashboards may block it as mixed content; use a reverse proxy in that case.

## Security

- NVR password and access key are stored encrypted.
- All URLs contain a random access key; PTZ control uses a separate key. Treat the URLs like passwords and do not share object exports.
- The web server is plain HTTP and the KP2P protocol is not a secure transport: **never expose the ports to the internet**. Bind the web server to the LAN interface where possible.

## Known limitations

- Preset recall 1–2 and save 1 were verified on real hardware; other preset slots and *delete* are experimental. A positive protocol reply confirms the command, not the physical movement.
- PTZ directions left and stop are verified; up, down and right still need confirmation on more devices.
- Whether several channels can be streamed in parallel depends on the NVR firmware.

## Changelog

<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->
### 0.2.5 (2026-12-23)

- (FreeProgrammer1) Web player and admin camera table are translated into all 11 ioBroker languages
- (FreeProgrammer1) Fixed the German preset note in the web player
- (FreeProgrammer1) The adapter no longer overwrites the js-controller property `connected` (own property `nvrConnected`)

### 0.2.4 (2026-12-10)

- (FreeProgrammer1) Object names translated into all 11 ioBroker languages

### 0.2.3 (2026-12-10)

- (FreeProgrammer1) All log messages, errors and state values are in English; web player and admin camera table follow the system language (English/German)
- (FreeProgrammer1) Readable, translated object names; channel names renamed by the user are kept
- (FreeProgrammer1) New state `camera.<N>.unreachable` (role `indicator.maintenance.unreach`); reachability states no longer use `indicator.connected`
- (FreeProgrammer1) `info.connection` also checks that the NVR accepted the login
- (FreeProgrammer1) The port of the web server is registered in the used resources registry
- (FreeProgrammer1) Quality and PTZ speed written by the user are kept after a restart
- (FreeProgrammer1) Start failures end the instance instead of leaving it running without function; PTZ STOP keeps its timeout during shutdown
- (FreeProgrammer1) A channel search no longer starts the stream scan while an HTTP refresh is running
- (FreeProgrammer1) German documentation moved to doc/de, third-party notes in English

### 0.2.2 (2026-12-08)

- (FreeProgrammer1) All timers are created via the adapter, so js-controller cleans them up when the instance stops
- (FreeProgrammer1) Repository checker findings fixed (license notices, dependencies, Dependabot configuration)
- (FreeProgrammer1) Minimum admin version 7.6.20

### 0.2.1 (2026-12-08)

- (FreeProgrammer1) First public release on npm

### 0.2.0 (2026-12-04)

- (FreeProgrammer1) Prepared for the ioBroker repository: readable source code, ESLint/Prettier, admin translations (11 languages)
- (FreeProgrammer1) Object definitions (roles, read/write) are now updated on upgrades; snapshot URL uses role `url.cam`, buttons are no longer readable
- (FreeProgrammer1) Clean start without configuration (no crash when no NVR address is set); no private IP as default
- (FreeProgrammer1) Fixed a STOP error that could be hidden after a failed PTZ move
- (FreeProgrammer1) Added GitHub Actions with package and integration tests

Older changes: [CHANGELOG_OLD.md](CHANGELOG_OLD.md)

## License

MIT License

Copyright (c) 2026-2027 FreeProgrammer1 <freeprogrammer1@mail.de>

The KP2P transport is derived from the MIT licensed project [dooxlait/hiseeu-kp2p](https://github.com/dooxlait/hiseeu-kp2p); its license notice is included in [licenses/THIRD-PARTY.md](licenses/THIRD-PARTY.md).
FFmpeg is installed through `ffmpeg-static` (GPL-3.0-or-later) and started as a separate process; see [licenses/THIRD-PARTY.md](licenses/THIRD-PARTY.md).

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
