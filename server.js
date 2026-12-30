const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { exec } = require('child_process');
const sharp = require('sharp');
const { PDFDocument } = require('pdf-lib');
const { detectGhostscript, compressFile, clampPercent } = require('./lib/compressor');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const AUTO_EXIT = process.argv.includes('--auto-exit') || process.env.AUTO_EXIT === '1';
const OPEN_BROWSER = process.argv.includes('--open');
const MAX_FILE_SIZE = 100 * 1024 * 1024;
const SESSION_TTL_MS = 60 * 60 * 1000;
const CLIENT_TIMEOUT_MS = 12000;
const LEAVE_GRACE_MS = 3000;
const INITIAL_CONNECT_GRACE_MS = 30000;

const TEMP_DIR = path.join(os.tmpdir(), 'local-file-compressor');
fs.mkdirSync(TEMP_DIR, { recursive: true });

const fileStore = new Map();
const activeClients = new Map();
let hasHadClient = false;
let shutdownTimer = null;
const serverStartTime = Date.now();

function openInBrowser(url) {
  if (process.platform === 'win32') {
    exec(`cmd /c start "" "${url}"`);
  } else if (process.platform === 'darwin') {
    exec(`open "${url}"`);
  } else {
    exec(`xdg-open "${url}"`);
  }
}

function shutdownGracefully() {
  cleanupAllOnExit();
  process.exit(0);
}

function scheduleShutdownIfIdle(delayMs = LEAVE_GRACE_MS) {
  if (!AUTO_EXIT) return;
  clearTimeout(shutdownTimer);
  shutdownTimer = setTimeout(() => {
    if (activeClients.size === 0) {
      shutdownGracefully();
    }
  }, delayMs);
}

function normalizeFileType(filename, mimetype) {
  const ext = path.extname(filename || '').toLowerCase();
  if (ext === '.pdf' || mimetype === 'application/pdf') return 'pdf';
  if (ext === '.jpg' || ext === '.jpeg' || mimetype === 'image/jpeg') return 'jpg';
  if (ext === '.png' || mimetype === 'image/png') return 'png';
  return null;
}

function getMimeType(fileType) {
  if (fileType === 'pdf') return 'application/pdf';
  if (fileType === 'jpg') return 'image/jpeg';
  if (fileType === 'png') return 'image/png';
  return 'application/octet-stream';
}

function getDownloadFilename(originalName, fileType) {
  const parsed = path.parse(originalName || `file.${fileType}`);
  const safeBase = (parsed.name || 'file').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  const ext = parsed.ext ? parsed.ext.toLowerCase() : `.${fileType}`;
  return `${safeBase}_compressed${ext}`;
}

async function cleanupEntry(entry) {
  if (!entry) return;
  if (entry.inputPath) {
    fs.promises.unlink(entry.inputPath).catch(() => {});
  }
  if (entry.cache && entry.cache.outputPath) {
    fs.promises.unlink(entry.cache.outputPath).catch(() => {});
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of fileStore.entries()) {
    if (now - entry.lastAccess > SESSION_TTL_MS) {
      cleanupEntry(entry);
      fileStore.delete(id);
    }
  }
}, 10 * 60 * 1000).unref();

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, TEMP_DIR),
    filename: (_req, file, cb) => {
      const id = crypto.randomBytes(12).toString('hex');
      const fileType = normalizeFileType(file.originalname, file.mimetype) || 'bin';
      cb(null, `orig_${id}.${fileType}`);
    },
  }),
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (_req, file, cb) => {
    const fileType = normalizeFileType(file.originalname, file.mimetype);
    if (!fileType) {
      return cb(new Error('Unsupported file format. Only PDF, JPG/JPEG, and PNG are allowed.'));
    }
    cb(null, true);
  },
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/status', async (_req, res) => {
  const gs = await detectGhostscript();
  res.json({
    ok: true,
    nodeVersion: process.version,
    maxFileSize: MAX_FILE_SIZE,
    ghostscript: gs,
  });
});

app.post('/api/upload', upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded.' });
  }

  const fileType = normalizeFileType(req.file.originalname, req.file.mimetype);
  const fileId = crypto.randomBytes(10).toString('hex');
  const inputPath = req.file.path;
  const originalSize = req.file.size;

  let originalName = req.file.originalname;
  try {
    const decoded = Buffer.from(originalName, 'latin1').toString('utf8');
    if (!decoded.includes('\ufffd')) {
      originalName = decoded;
    }
  } catch {
  }

  const meta = {};
  try {
    if (fileType === 'jpg' || fileType === 'png') {
      const info = await sharp(inputPath, { failOn: 'none' }).metadata();
      meta.width = info.width;
      meta.height = info.height;
    } else if (fileType === 'pdf') {
      const buf = await fs.promises.readFile(inputPath);
      const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
      meta.pageCount = doc.getPageCount();
    }
  } catch {
  }

  const entry = {
    fileId,
    originalName,
    fileType,
    mimeType: getMimeType(fileType),
    originalSize,
    inputPath,
    meta,
    lastAccess: Date.now(),
    cache: null,
  };

  fileStore.set(fileId, entry);

  res.json({
    fileId,
    originalName,
    fileType,
    mimeType: entry.mimeType,
    originalSize,
    meta,
  });
});

async function getOrCompress(entry, compressionPercent, autoResize) {
  const pct = clampPercent(compressionPercent);
  const resizeFlag = Boolean(autoResize);
  const cacheKey = `${pct}_${resizeFlag ? 1 : 0}`;
  entry.lastAccess = Date.now();

  if (entry.cache && entry.cache.key === cacheKey && fs.existsSync(entry.cache.outputPath)) {
    return { ...entry.cache, cached: true, durationMs: 0 };
  }

  const start = Date.now();
  const inputBuffer = await fs.promises.readFile(entry.inputPath);
  const result = await compressFile(inputBuffer, entry.fileType, pct, { autoResize: resizeFlag });
  const durationMs = Date.now() - start;

  const outPath = path.join(TEMP_DIR, `comp_${entry.fileId}_${cacheKey}.${entry.fileType}`);
  await fs.promises.writeFile(outPath, result.buffer);

  if (entry.cache && entry.cache.outputPath && entry.cache.outputPath !== outPath) {
    fs.promises.unlink(entry.cache.outputPath).catch(() => {});
  }

  entry.cache = {
    key: cacheKey,
    compressionPercent: pct,
    autoResize: resizeFlag,
    outputPath: outPath,
    size: result.buffer.length,
    keptOriginal: result.keptOriginal,
    engine: result.engine,
    details: result.details,
  };

  return { ...entry.cache, cached: false, durationMs };
}

app.post('/api/estimate', async (req, res) => {
  const { fileId, compressionPercent, autoResize } = req.body || {};
  const entry = fileStore.get(fileId);
  if (!entry || !fs.existsSync(entry.inputPath)) {
    return res.status(404).json({ error: 'File not found or session expired. Please upload again.' });
  }

  try {
    const result = await getOrCompress(entry, compressionPercent, autoResize);
    const savedBytes = Math.max(0, entry.originalSize - result.size);
    const savedPercent = entry.originalSize > 0
      ? Number(((savedBytes / entry.originalSize) * 100).toFixed(1))
      : 0;

    res.json({
      fileId,
      compressionPercent: result.compressionPercent,
      autoResize: result.autoResize,
      originalSize: entry.originalSize,
      estimatedSize: result.size,
      savedBytes,
      savedPercent,
      keptOriginal: result.keptOriginal,
      engine: result.engine,
      details: result.details,
      durationMs: result.durationMs,
      cached: result.cached,
    });
  } catch (err) {
    console.error('Compression error:', err);
    res.status(500).json({ error: `Failed to compress file: ${err.message}` });
  }
});

app.get('/api/original/:fileId', (req, res) => {
  const entry = fileStore.get(req.params.fileId);
  if (!entry || !fs.existsSync(entry.inputPath)) {
    return res.status(404).end();
  }
  entry.lastAccess = Date.now();
  res.setHeader('Content-Type', entry.mimeType);
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(entry.inputPath);
});

app.get('/api/preview/:fileId', async (req, res) => {
  const entry = fileStore.get(req.params.fileId);
  if (!entry || !fs.existsSync(entry.inputPath)) {
    return res.status(404).end();
  }
  try {
    const pct = clampPercent(req.query.percent);
    const autoResize = req.query.autoResize === '1' || req.query.autoResize === 'true';
    const result = await getOrCompress(entry, pct, autoResize);
    res.setHeader('Content-Type', entry.mimeType);
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(result.outputPath);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/download/:fileId', async (req, res) => {
  const entry = fileStore.get(req.params.fileId);
  if (!entry || !fs.existsSync(entry.inputPath)) {
    return res.status(404).json({ error: 'File not found or already removed.' });
  }

  try {
    const pct = clampPercent(req.query.percent);
    const autoResize = req.query.autoResize === '1' || req.query.autoResize === 'true';
    const result = await getOrCompress(entry, pct, autoResize);
    const downloadName = getDownloadFilename(entry.originalName, entry.fileType);

    res.setHeader('Content-Type', entry.mimeType);
    res.download(result.outputPath, downloadName);
  } catch (err) {
    console.error('Download compression error:', err);
    res.status(500).json({ error: `Failed to prepare download: ${err.message}` });
  }
});

app.delete('/api/files/:fileId', async (req, res) => {
  const entry = fileStore.get(req.params.fileId);
  if (entry) {
    await cleanupEntry(entry);
    fileStore.delete(req.params.fileId);
  }
  res.json({ ok: true });
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'File size exceeds the 100 MB limit.' });
    }
    return res.status(400).json({ error: err.message });
  }
  if (err) {
    return res.status(400).json({ error: err.message || 'Server error occurred.' });
  }
  res.status(500).json({ error: 'Unexpected error occurred.' });
});

function cleanupAllOnExit() {
  for (const entry of fileStore.values()) {
    try {
      if (entry.inputPath && fs.existsSync(entry.inputPath)) fs.unlinkSync(entry.inputPath);
      if (entry.cache && entry.cache.outputPath && fs.existsSync(entry.cache.outputPath)) {
        fs.unlinkSync(entry.cache.outputPath);
      }
    } catch {
    }
  }
}

process.on('SIGINT', shutdownGracefully);
process.on('SIGTERM', shutdownGracefully);

app.post('/api/heartbeat', (req, res) => {
  const clientId = req.body && req.body.clientId;
  if (typeof clientId === 'string' && clientId) {
    activeClients.set(clientId, Date.now());
    hasHadClient = true;
    clearTimeout(shutdownTimer);
    shutdownTimer = null;
  }
  res.json({ ok: true, autoExit: AUTO_EXIT });
});

app.post('/api/client-leave', express.text({ type: 'text/plain' }), (req, res) => {
  let clientId = req.body && req.body.clientId;
  if (!clientId && typeof req.body === 'string') {
    try {
      clientId = JSON.parse(req.body).clientId;
    } catch {
    }
  }
  if (typeof clientId === 'string' && clientId) {
    activeClients.delete(clientId);
  }
  if (AUTO_EXIT && activeClients.size === 0) {
    scheduleShutdownIfIdle(LEAVE_GRACE_MS);
  }
  res.status(204).end();
});

if (AUTO_EXIT) {
  setInterval(() => {
    const now = Date.now();
    for (const [id, lastSeen] of activeClients.entries()) {
      if (now - lastSeen > CLIENT_TIMEOUT_MS) {
        activeClients.delete(id);
      }
    }
    if (hasHadClient && activeClients.size === 0 && !shutdownTimer) {
      scheduleShutdownIfIdle(1000);
    } else if (!hasHadClient && now - serverStartTime > INITIAL_CONNECT_GRACE_MS) {
      shutdownGracefully();
    }
  }, 4000).unref();
}

const server = app.listen(PORT, '127.0.0.1', async () => {
  const gs = await detectGhostscript();
  const url = `http://localhost:${PORT}`;
  console.log(`\nLocal File Compressor running at ${url}`);
  console.log(`- Image Engine : sharp (MozJPEG + PNG Quantization)`);
  console.log(
    `- PDF Engine   : ${
      gs.available
        ? `Ghostscript v${gs.version} (${gs.command})`
        : 'Node.js Built-in (pdf-lib + sharp) — install Ghostscript for stronger PDF compression'
    }\n`
  );
  if (OPEN_BROWSER) {
    openInBrowser(url);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && OPEN_BROWSER) {
    openInBrowser(`http://localhost:${PORT}`);
    process.exit(0);
  }
  console.error(err);
  process.exit(1);
});
