# AUDIOX

**Nexus Works Digital** · Convert • Extract • Manage

AUDIOX is a cross-platform audio and video workspace with one shared React + TypeScript frontend.

## Delivery platforms
- Browser: responsive web application with installable PWA support.
- Windows: Tauri 2 desktop application, packaged as an NSIS `.exe`.
- macOS: Tauri 2 desktop application, packaged as a `.dmg`.

## Current implementation (v0.3.1)
- **Converter:** local FFmpeg.wasm conversion, multi-file queue with pause/resume/cancel, quick profiles, explicit MP3 (LAME) and WAV (PCM 16-bit) encoders, codec diagnostics.
- **Video framing:** optional aspect ratio (16:9, 9:16, 1:1, 4:5, 4:3, 3:4), blurred-background/crop/letterbox fit and rotation. The default is *Original*, so plain conversions keep the source framing.
- **Downloader:** direct authorized media links (subject to the origin's CORS), provider/stream recognition, original saved to the Library, then converted or separated.
- **Stems:** separation into vocals, drums, bass and other, exported as WAV or MP3, previewed in place and saved to the Library. Two engines:
  - **Browser (on-device):** SCNet int8 through `@audio/neural-separate` and ONNX Runtime Web in a module Web Worker. WebGPU where available (not on iOS), WebAssembly otherwise, with automatic fallback. The model (12.9 MB) is downloaded only when the user taps *Install*, verified by SHA-256 and cached for offline use; it can be removed from the Stems screen.
  - **Stemd (desktop helper):** a separately running local engine on `127.0.0.1:8420`.
  - **Automatic** (default) uses Stemd when it answers and the browser engine otherwise.
- **Library:** IndexedDB storage with search, filters, preview, details, bulk delete and JSON backup/import.
- **PWA and desktop:** installable PWA with update prompt; Tauri 2 shell packaged as NSIS `.exe` and `.dmg`.

## AI stems: limits and licensing

Audio never leaves the device: both engines run locally, and the only network request is the one-time model download. Separation runs in the foreground; on iPhone keep AUDIOX open with the screen on (a Wake Lock is requested where supported). The browser engine accepts up to 5 minutes per track on iPhone, 8 on Android and 20 on desktop, to stay within memory. Processing time depends on the device. Three quality levels trade overlap for speed: *Turbo* (segments overlap by a quarter), *Fast* (default, half) and *Maximum* (three quarters, the model's reference).

Speed-ups: WebGPU is used wherever the browser offers it, including Safari on iOS 26, with an automatic fallback to WebAssembly that is remembered for the device. WebAssembly runs on up to four CPU threads when the page is cross-origin isolated. GitHub Pages cannot send the COOP/COEP headers, so the service worker (`src/sw.ts`) adds them; the first visit reloads once when it takes control (never while a task is running). Firebase Hosting sends the headers directly (`firebase.json`).

SCNet's code and weights are MIT-licensed by their author, but the checkpoint was trained on MUSDB18-HQ, whose audio is licensed for educational use. Whether that restriction carries over to the weights is unsettled, so confirm the rights before any commercial use of AUDIOX Stems. See [docs/STEMS-MODEL-RESEARCH.md](docs/STEMS-MODEL-RESEARCH.md).

See also:
- [Mobile-first implementation plan](docs/STEMS-MOBILE-FIRST-PLAN.md)
- [Engine and license decision](docs/STEMS-ENGINE-DECISION.md)
- [Stemd worker contract](docs/STEMS-WORKER-CONTRACT.md)
- [Implementation roadmap](docs/STEMS-ROADMAP.md)

## Public web version

The production web app is published through GitHub Pages at `https://cildojuniorbt-cmd.github.io/AUDIOX/`. Pushes to `main` trigger the Pages deployment workflow.

## Development
```bash
npm install
npm run dev
```

## Web production build
```bash
npm run build
```

## Desktop development and packaging
```bash
npm run desktop:dev
npm run desktop:build
```

Desktop packages must be built on their target operating systems. The GitHub Actions workflow can build Windows and macOS artifacts manually or when a version tag beginning with `v` is pushed. Signing and macOS notarization are separate release requirements.

## Media compatibility

The interface offers a broad selection of audio and video containers. Actual conversion depends on the codecs, demuxers and muxers compiled into the FFmpeg build. MP4, for example, is a container and may contain H.264, HEVC or AV1 video. Unsupported combinations should be reported rather than silently producing invalid files.

The current browser engine uses the single-thread FFmpeg.wasm core. Processing occurs locally in the browser, but browser memory and device performance limit practical file size and speed. The desktop native FFmpeg engine and a server worker tier remain future milestones for broader codec coverage and large-file processing.

## Downloader policy

Downloader integrations are not enabled yet. They will only support sources and workflows that explicitly authorize downloading. AUDIOX will not bypass DRM, paywalls, access controls or platform restrictions.

## Quality note

Converting lossy audio to WAV or another lossless container does not restore information discarded by the original encoding.

## Release checklist
- Validate conversion with representative audio and video samples on each target OS.
- Verify supported codecs and containers against the actual FFmpeg build.
- Test large files, memory pressure, interrupted jobs and output playback.
- Package native FFmpeg binaries only after license and redistribution review.
- Sign Windows installers and sign/notarize macOS releases before public distribution.
