# Third-party components and licenses

- `lib/kp2p.js`: derived from the MIT licensed project **dooxlait/hiseeu-kp2p** and adapted for this adapter (live video only, no PTZ or configuration commands). Copyright (c) 2026 dooxlait. License text: see below. Source: https://github.com/dooxlait/hiseeu-kp2p ; original file: https://github.com/dooxlait/hiseeu-kp2p/blob/main/kp2p.js
- `lib/presets.js`: KP2P session transport from the same MIT licensed implementation, extended by separately tested preset commands. License notes in the module and below.
- `@iobroker/adapter-core` (MIT): https://github.com/ioBroker/adapter-core . Installed by npm; the license file of the package is kept.
- `ffmpeg-static` (GPL-3.0-or-later): https://github.com/eugeneware/ffmpeg-static and https://www.npmjs.com/package/ffmpeg-static . During installation this npm package downloads an FFmpeg binary that matches the platform. The adapter starts FFmpeg as a separate process and talks to it via standard input/output; FFmpeg is not linked with the MIT licensed adapter code. FFmpeg source code: https://ffmpeg.org/download.html ; license notes: https://ffmpeg.org/legal.html ; build and release information: https://github.com/eugeneware/ffmpeg-static/releases . GPL text: [GPL-3.0.txt](GPL-3.0.txt). The license texts of the installed binary package and its dependencies apply in addition. The adapter package contains **no FFmpeg binary and no node_modules**. Whoever redistributes such binaries has to fulfil the GPL source code and license obligations separately. There is no general patent clearance for H.264/H.265; check this separately for commercial distribution.
- No web interface of the manufacturer and no proprietary apip2p library is included. The communication uses the MIT licensed alternative implementation mentioned above.


## MIT license of dooxlait/hiseeu-kp2p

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
