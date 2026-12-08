# Drittkomponenten und Lizenzen

- `lib/kp2p.js`: aus dem MIT-lizenzierten Projekt **dooxlait/hiseeu-kp2p** abgeleitet und für den Adapter angepasst (nur Livebild, keine PTZ-/Konfigurationsbefehle). Copyright (c) 2026 dooxlait. Lizenztext siehe unten (MIT-Lizenz von hiseeu-kp2p). Quelle: https://github.com/dooxlait/hiseeu-kp2p ; Originaldatei: https://github.com/dooxlait/hiseeu-kp2p/blob/main/kp2p.js .
- `@iobroker/adapter-core` (MIT): https://github.com/ioBroker/adapter-core . Wird bei Installation durch npm bezogen; eigene Lizenzdatei des Pakets bleibt erhalten.
- `ffmpeg-static` 5.3.0 (GPL-3.0-or-later): https://github.com/eugeneware/ffmpeg-static und https://www.npmjs.com/package/ffmpeg-static/v/5.3.0 . Dieses npm-Paket lädt eine zur Plattform passende FFmpeg-Binärdatei bei Installation aus seinen Release-Quellen. Der Adapter startet FFmpeg als eigenständigen Prozess mit Standard-Ein-/Ausgabe, ohne Verlinkung mit dem MIT-Adaptercode. FFmpeg-Quellcode: https://ffmpeg.org/download.html ; Lizenzhinweise: https://ffmpeg.org/legal.html ; Build-/Releaseinformationen: https://github.com/eugeneware/ffmpeg-static/releases . GPL-Text: GPL-3.0.txt. Die jeweiligen Lizenztexte des tatsächlich installierten Binärpakets und seiner Abhängigkeiten sind zusätzlich maßgeblich. Dieses Archiv enthält **keine FFmpeg-Binärdatei und keine node_modules**. Bei Weiterverteilung solcher Binärdateien sind die entsprechenden GPL-Quellcode- und Lizenzpflichten separat zu erfüllen. Keine pauschale Patentfreistellung für H.264/H.265; bei kommerzieller Verbreitung separat prüfen.
- Keine Hersteller-Weboberfläche oder proprietäre apip2p-Bibliothek enthalten. Die Kommunikation verwendet die MIT-lizenzierte alternative Implementierung.

- `lib/presets.js`: MIT-lizenzierter KP2P-Sitzungstransport aus derselben alternativen Implementierung wie oben, ergänzt um separat getestete Positionsbefehle. Lizenzhinweise im Modul und unten.


## MIT-Lizenz von dooxlait/hiseeu-kp2p

```
MIT License

Copyright (c) 2026 dooxlait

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
```
