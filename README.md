# AUDIOX

**Nexus Works Digital** · Convert • Extract • Manage

AUDIOX is a cross-platform audio and video workspace with one shared React + TypeScript frontend.

## Delivery platforms
- Browser: responsive web application with installable PWA support.
- Windows: Tauri 2 desktop application, packaged as an NSIS `.exe`.
- macOS: Tauri 2 desktop application, packaged as a `.dmg`.

## Instalar o AUDIOX

Página do produto: **https://nexusworksdigital.github.io/audiox/** · Instaladores: **https://github.com/cildojuniorbt-cmd/AUDIOX/releases/latest** (os nomes dos arquivos são fixos, então `releases/latest/download/<arquivo>` sempre baixa a versão mais recente)

| Plataforma | Arquivo | Como instalar |
|---|---|---|
| Navegador / iPhone (app web) | https://cildojuniorbt-cmd.github.io/AUDIOX/ | No iPhone, abra no Safari → Compartilhar → **Adicionar à Tela de Início**. Funciona offline depois do primeiro uso. |
| Windows 10/11 | `AUDIOX-windows-setup.exe` | Execute o instalador. Se o SmartScreen avisar, clique em **Mais informações → Executar assim mesmo** (o app ainda não tem certificado de código). |
| Mac (chip Apple e Intel) | `AUDIOX-macos.dmg` | Abra o DMG e arraste o AUDIOX para Aplicativos. Na primeira vez, clique com o botão direito no app → **Abrir**. Se o macOS bloquear, vá em Ajustes do Sistema → Privacidade e Segurança → **Abrir Mesmo Assim**. |
| Android 7+ | `AUDIOX-android.apk` | Baixe no celular e toque no arquivo; permita **instalar apps desta fonte** quando o Android pedir. |
| iPhone (app nativo, teste) | `AUDIOX-ios.ipa` | Instale pelo **SideStore** ou **AltStore** (Apple ID gratuito; o SideStore renova sozinho a cada 7 dias com o LocalDevVPN ligado). |

### Motor de Stems nativo (apps instalados)

Nos apps de **Windows**, **Mac com chip Apple**, **Android 64-bit** e **iPhone**, a separação usa o ONNX Runtime nativo (`src-tauri/src/native_ai_engine.rs`, crate `ort`) com todos os núcleos do processador e o acelerador da plataforma: DirectML no Windows, CoreML (GPU e Neural Engine) no Mac. No celular o padrão é o processador; o chip acelerador (CoreML no iPhone, NNAPI no Android) é uma opção experimental na aba Stems. O pré e pós-processamento continuam em `@audio/neural-separate`, dentro do worker; só as execuções do modelo passam, por uma ponte `MessagePort` → comandos Tauri, para o motor nativo (`src/lib/neural-runtime-bridge.ts`). O resultado é idêntico ao do navegador; o teste numa VM de 2 núcleos sem GPU mediu 3,2 s por segmento contra 22 s no navegador. Mac Intel, Android 32-bit e o app web continuam no motor do navegador.

### Particularidades dos apps

- **Android:** o WebView não entrega corpos binários ao Rust, então os dados vão em pedaços base64 (`src/lib/app-bridge.ts` → `upload_chunk`, em `src-tauri/src/uploads.rs`).
- **Baixar:** nos apps instalados, os links de download abrem a janela "Salvar" do sistema (`save_file`).
- **Teste em celular virtual:** `mobile-smoke.yml` instala o app num Android e num iPhone virtuais, separa uma música dentro dele e, no Android, confere o arquivo salvo.

### Como as versões são geradas

Ao criar uma tag `vX.Y.Z`, o GitHub Actions gera e anexa à release dessa tag: o instalador do Windows (`desktop-packages.yml`), o DMG universal do Mac, assinado ad-hoc, o APK Android (`android-apk.yml`) e o IPA sem assinatura (`ios-ipa.yml`). Cada push na `main` publica o app web (`deploy-pages.yml`) e atualiza a pré-release `ios-latest`.

**Chave do Android:** para que cada APK novo instale por cima do anterior, cadastre em *Settings → Secrets and variables → Actions* os segredos `ANDROID_KEYSTORE_BASE64` (o keystore em base64), `ANDROID_KEYSTORE_PASSWORD` e `ANDROID_KEY_ALIAS`. Sem eles, o CI assina com uma chave temporária e é preciso desinstalar a versão anterior antes de instalar a nova.

**Assinatura oficial (futuro):** com a conta Apple Developer, o Mac passa a ter notarização e o iPhone pode ir para TestFlight/App Store; um certificado de assinatura de código remove o aviso do SmartScreen no Windows.

## Current implementation (v0.5.0)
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

Audio never leaves the device: both engines run locally, and the only network request is the one-time model download. Separation runs in the foreground; on iPhone keep AUDIOX open with the screen on (a Wake Lock is requested where supported). The browser engine accepts up to 5 minutes per track on iPhone, 8 on Android and 20 on desktop, to stay within memory. Processing time depends on the device; *Fast* quality halves the segment overlap for roughly half the time.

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
