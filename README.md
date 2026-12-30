<p align="center">
  <img src="public/favicon.svg" alt="Local File Compressor icon" width="88" height="88" />
</p>

<h1 align="center">Local File Compressor</h1>

<p align="center">
  Compress PDF, JPG/JPEG, and PNG files on your own machine with a plain HTML interface and a Node.js backend. Adjust the compression percentage per file or globally and see the exact output size before downloading.
</p>

All processing runs on `127.0.0.1`. Files never leave your computer, and temporary files in your OS temp directory are deleted when you remove an item, close the server, or leave a session idle for one hour.

## What it does

- Accepts multiple PDF, JPG/JPEG, and PNG files up to 100 MB each through drag and drop or a file picker.
- Adjusts compression from 5% to 95% (in 5% steps) globally or per file, with presets for Light (25%), Balanced (50%), Strong (75%), and Maximum (90%).
- Shows a fast rough estimate while you drag the slider, then replaces it with the real compressed byte size and caches that output so downloads start immediately.
- Keeps the original file whenever recompression produces a larger result.
- Opens a side-by-side before and after preview modal for JPG and PNG files.
- Includes an optional auto-resize toggle that scales down JPG/PNG dimensions when compression is set to 70% or higher (down to 0.5x width, never below 320 px).

## Compression engines

| Format | Engine | Behavior across 5% to 95% |
| --- | --- | --- |
| JPG / JPEG | `sharp` (progressive MozJPEG) | Maps quality from 92 down to 16 and preserves EXIF rotation. |
| PNG | `sharp` | Uses lossless compression (`compressionLevel: 9`, adaptive filtering) up to 15% without resize. Above 15%, switches to palette quantization (256 colors at 20% down to 39 colors at 95%, quality 87 down to 20). |
| PDF (preferred) | Ghostscript CLI | Auto-detected from `PATH` or standard Windows install folders (`C:\Program Files\gs`, `C:\Program Files (x86)\gs`). Downsamples color and grayscale images from 288 DPI down to 72 DPI (JPEG quality 91 down to 21), deduplicates images, and subsets fonts. |
| PDF (fallback) | `pdf-lib` + `sharp` | Used automatically when Ghostscript is not installed. Recompresses embedded JPEG and simple 8-bit DeviceRGB/DeviceGray Flate images and enables PDF object streams. |

## Prerequisites

- Node.js 18 or newer
- `pnpm`
- Ghostscript (optional, recommended for scanned PDFs and font subsetting)

You can install Ghostscript on Windows from [ghostscript.com/releases.html](https://ghostscript.com/releases.html) or through Chocolatey:

```powershell
choco install ghostscript -y
```

On macOS:

```bash
brew install ghostscript
```

On Debian/Ubuntu:

```bash
sudo apt install ghostscript
```

The server detects Ghostscript on startup without extra configuration. Check the status badge in the top-right corner of the UI to confirm which PDF engine is active.

## Installation

```bash
git clone <your-repo-url>
cd file_compressor
pnpm install
```

`pnpm-workspace.yaml` allows `sharp`'s install check script (`allowBuilds: sharp: true`) so `pnpm install` completes without prompts on pnpm 12+.

## Running the app

Standard mode keeps the server running until you stop it with `Ctrl+C`:

```bash
pnpm start
```

Open `http://localhost:3000`. Set the `PORT` environment variable if you want a different port:

```powershell
$env:PORT=4000; pnpm start
```

App mode opens the default browser automatically and exits the Node.js process when you close the last open tab:

```bash
pnpm app
```

The frontend sends a heartbeat every 3 seconds and a `pagehide` beacon when a tab closes. The server waits 3 seconds before shutting down so page refreshes (`F5`) keep it alive, drops unresponsive clients after 12 seconds, and exits after 30 seconds if no browser tab connects. Running `pnpm app` while port `3000` is already active opens the existing page and exits the duplicate process.

## Windows one-click shortcut

`launch.vbs` starts `node server.js --auto-exit --open` with no console window, and `assets/app.ico` holds the multi-size Windows icon (`16`, `24`, `32`, `48`, `64`, `128`, and `256` px).

To create a Desktop shortcut from PowerShell (replace `C:\path\to\file_compressor` with your clone location):

```powershell
$appDir = "C:\path\to\file_compressor"
$lnkPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Local File Compressor.lnk'
$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut($lnkPath)
$s.TargetPath = 'wscript.exe'
$s.Arguments = "`"$appDir\launch.vbs`""
$s.WorkingDirectory = $appDir
$s.IconLocation = "$appDir\assets\app.ico,0"
$s.Description = 'Launch Local File Compressor in browser'
$s.Save()
```

## API routes

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/status` | Reports Node version, max upload size, and Ghostscript availability |
| `POST` | `/api/upload` | Uploads one file (`file` multipart field) and returns `fileId` plus image/PDF metadata |
| `POST` | `/api/estimate` | Compresses (or reuses cache) for `{ fileId, compressionPercent, autoResize }` and returns exact byte counts |
| `GET` | `/api/original/:fileId` | Serves the original file for side-by-side image preview |
| `GET` | `/api/preview/:fileId` | Serves the compressed image for `percent` and `autoResize` query params |
| `GET` | `/api/download/:fileId` | Downloads the compressed file as `<name>_compressed.<ext>` |
| `DELETE` | `/api/files/:fileId` | Removes a file and its cached temp output from disk |
| `POST` | `/api/heartbeat` | Registers or refreshes an active browser tab (`{ clientId }`) |
| `POST` | `/api/client-leave` | Marks a tab closed and triggers auto-exit scheduling |

## Project layout

```text
assets/
  app.ico            Windows shortcut icon (16px to 256px)
lib/
  compressor.js      Sharp, Ghostscript, and pdf-lib compression engines
public/
  index.html         Main UI markup
  style.css          Responsive styling
  app.js             Upload, real-time size estimation, preview modal, heartbeat
  favicon.svg        Vector app icon
  favicon.ico        Multi-size browser favicon
  favicon-32x32.png  PNG favicon
  apple-touch-icon.png
launch.vbs           Hidden Windows launcher for auto-exit browser mode
server.js            Express server, temp storage, API routes, auto-exit logic
pnpm-workspace.yaml  Approves sharp install check script
```

## License

MIT. See [LICENSE](LICENSE).
