const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const sharp = require('sharp');
const { PDFDocument, PDFName, PDFNumber, PDFRawStream } = require('pdf-lib');

const execFileAsync = promisify(execFile);

let cachedGsInfo = null;

async function detectGhostscript() {
  if (cachedGsInfo !== null) return cachedGsInfo;

  const candidates = [];
  if (process.platform === 'win32') {
    candidates.push('gswin64c', 'gswin32c', 'gs');
    const programDirs = [
      process.env['ProgramFiles'] || 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    ];
    for (const dir of programDirs) {
      const gsRoot = path.join(dir, 'gs');
      if (fs.existsSync(gsRoot)) {
        try {
          const versions = fs.readdirSync(gsRoot).sort().reverse();
          for (const ver of versions) {
            const bin64 = path.join(gsRoot, ver, 'bin', 'gswin64c.exe');
            const bin32 = path.join(gsRoot, ver, 'bin', 'gswin32c.exe');
            if (fs.existsSync(bin64)) candidates.push(bin64);
            if (fs.existsSync(bin32)) candidates.push(bin32);
          }
        } catch {
        }
      }
    }
  } else {
    candidates.push('gs');
  }

  for (const cmd of candidates) {
    try {
      const { stdout } = await execFileAsync(cmd, ['--version'], { timeout: 4000 });
      const version = stdout.trim();
      if (version) {
        cachedGsInfo = { available: true, command: cmd, version };
        return cachedGsInfo;
      }
    } catch {
    }
  }

  cachedGsInfo = { available: false, command: null, version: null };
  return cachedGsInfo;
}

function clampPercent(value) {
  const n = Number(value);
  if (Number.isNaN(n)) return 50;
  return Math.max(5, Math.min(95, Math.round(n)));
}

async function compressJpeg(inputBuffer, compressionPercent, options = {}) {
  const pct = clampPercent(compressionPercent);
  const quality = Math.max(12, Math.min(95, Math.round(96 - pct * 0.84)));

  let pipeline = sharp(inputBuffer, { failOn: 'none' }).rotate();
  const metadata = await pipeline.metadata();

  if (options.autoResize && metadata.width && metadata.height) {
    const scale = pct >= 70 ? Math.max(0.5, 1 - (pct - 60) * 0.012) : 1;
    if (scale < 1) {
      const targetWidth = Math.max(320, Math.round(metadata.width * scale));
      pipeline = pipeline.resize({ width: targetWidth, withoutEnlargement: true });
    }
  }

  const compressedBuffer = await pipeline
    .jpeg({
      quality,
      mozjpeg: true,
      progressive: true,
    })
    .toBuffer();

  const keptOriginal = compressedBuffer.length >= inputBuffer.length;
  return {
    buffer: keptOriginal ? inputBuffer : compressedBuffer,
    keptOriginal,
    engine: 'sharp (MozJPEG)',
    details: { quality, width: metadata.width, height: metadata.height },
  };
}

async function compressPng(inputBuffer, compressionPercent, options = {}) {
  const pct = clampPercent(compressionPercent);
  let base = sharp(inputBuffer, { failOn: 'none' }).rotate();
  const metadata = await base.metadata();

  let resizeWidth = null;
  if (options.autoResize && metadata.width && pct >= 70) {
    const scale = Math.max(0.5, 1 - (pct - 60) * 0.012);
    resizeWidth = Math.max(320, Math.round(metadata.width * scale));
  }

  const buildPipeline = () => {
    let p = sharp(inputBuffer, { failOn: 'none' }).rotate();
    if (resizeWidth) {
      p = p.resize({ width: resizeWidth, withoutEnlargement: true });
    }
    return p;
  };

  let compressedBuffer;
  let mode;

  if (pct <= 15 && !resizeWidth) {
    compressedBuffer = await buildPipeline()
      .png({
        compressionLevel: 9,
        adaptiveFiltering: true,
        palette: false,
      })
      .toBuffer();
    mode = 'lossless';
  } else {
    const quality = Math.max(15, Math.min(100, Math.round(105 - pct * 0.9)));
    const colors = Math.max(16, Math.min(256, Math.round(256 - Math.max(0, pct - 20) * 2.9)));
    const dither = pct > 65 ? 0.5 : 1.0;

    compressedBuffer = await buildPipeline()
      .png({
        palette: true,
        quality,
        colors,
        dither,
        compressionLevel: 9,
        effort: 8,
      })
      .toBuffer();
    mode = `palette (${colors} colors, Q${quality})`;
  }

  const keptOriginal = compressedBuffer.length >= inputBuffer.length;
  return {
    buffer: keptOriginal ? inputBuffer : compressedBuffer,
    keptOriginal,
    engine: 'sharp (PNG Quantization)',
    details: { mode, width: metadata.width, height: metadata.height },
  };
}

async function compressPdfWithGhostscript(inputBuffer, compressionPercent, gsCmd) {
  const pct = clampPercent(compressionPercent);
  const dpi = Math.max(72, Math.min(300, Math.round(300 - pct * 2.4)));
  const monoDpi = Math.max(150, Math.min(600, dpi * 2));
  const jpegQ = Math.max(20, Math.min(92, Math.round(95 - pct * 0.78)));

  const tempId = crypto.randomBytes(8).toString('hex');
  const tmpDir = os.tmpdir();
  const inPath = path.join(tmpDir, `fc_in_${tempId}.pdf`);
  const outPath = path.join(tmpDir, `fc_out_${tempId}.pdf`);

  try {
    await fs.promises.writeFile(inPath, inputBuffer);

    const args = [
      '-sDEVICE=pdfwrite',
      '-dCompatibilityLevel=1.4',
      '-dNOPAUSE',
      '-dQUIET',
      '-dBATCH',
      '-dDetectDuplicateImages=true',
      '-dCompressFonts=true',
      '-dSubsetFonts=true',
      '-dDownsampleColorImages=true',
      '-dColorImageDownsampleType=/Bicubic',
      '-dColorImageDownsampleThreshold=1.0',
      `-dColorImageResolution=${dpi}`,
      '-dDownsampleGrayImages=true',
      '-dGrayImageDownsampleType=/Bicubic',
      '-dGrayImageDownsampleThreshold=1.0',
      `-dGrayImageResolution=${dpi}`,
      '-dDownsampleMonoImages=true',
      '-dMonoImageDownsampleType=/Subsample',
      `-dMonoImageResolution=${monoDpi}`,
      '-dAutoFilterColorImages=false',
      '-dColorImageFilter=/DCTEncode',
      '-dAutoFilterGrayImages=false',
      '-dGrayImageFilter=/DCTEncode',
      `-dJPEGQ=${jpegQ}`,
      `-sOutputFile=${outPath}`,
      inPath,
    ];

    await execFileAsync(gsCmd, args, { timeout: 120000 });
    const compressedBuffer = await fs.promises.readFile(outPath);
    const keptOriginal = compressedBuffer.length >= inputBuffer.length;

    return {
      buffer: keptOriginal ? inputBuffer : compressedBuffer,
      keptOriginal,
      engine: 'Ghostscript',
      details: { dpi, jpegQ },
    };
  } finally {
    fs.promises.unlink(inPath).catch(() => {});
    fs.promises.unlink(outPath).catch(() => {});
  }
}

async function compressPdfFallback(inputBuffer, compressionPercent) {
  const pct = clampPercent(compressionPercent);
  const quality = Math.max(18, Math.min(92, Math.round(94 - pct * 0.78)));
  const maxImageDim = Math.max(600, Math.round(2600 - pct * 20));

  const pdfDoc = await PDFDocument.load(inputBuffer, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  const context = pdfDoc.context;
  let recompressedImages = 0;

  for (const [, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;

    const dict = obj.dict;
    const subtype = dict.get(PDFName.of('Subtype'));
    if (!subtype || subtype.toString() !== '/Image') continue;

    if (dict.get(PDFName.of('ImageMask')) || dict.get(PDFName.of('SMask')) || dict.get(PDFName.of('Mask'))) {
      continue;
    }

    const filter = dict.get(PDFName.of('Filter'));
    const filterName = filter ? filter.toString() : '';

    try {
      if (filterName === '/DCTDecode') {
        const rawBytes = Buffer.from(obj.contents);
        let img = sharp(rawBytes, { failOn: 'none' });
        const meta = await img.metadata();
        if (!meta.width || !meta.height) continue;

        if (meta.space === 'cmyk') continue;

        let newW = meta.width;
        let newH = meta.height;
        if (Math.max(meta.width, meta.height) > maxImageDim) {
          img = img.resize({
            width: maxImageDim,
            height: maxImageDim,
            fit: 'inside',
            withoutEnlargement: true,
          });
        }

        const { data, info } = await img
          .jpeg({ quality, mozjpeg: true })
          .toBuffer({ resolveWithObject: true });

        if (data.length < rawBytes.length) {
          obj.contents = new Uint8Array(data);
          dict.set(PDFName.of('Width'), PDFNumber.of(info.width));
          dict.set(PDFName.of('Height'), PDFNumber.of(info.height));
          dict.set(PDFName.of('Length'), PDFNumber.of(data.length));
          newW = info.width;
          newH = info.height;
          recompressedImages++;
        }
        void newW;
        void newH;
      } else if (filterName === '/FlateDecode') {
        if (dict.get(PDFName.of('DecodeParms'))) continue;
        const bpcObj = dict.get(PDFName.of('BitsPerComponent'));
        const wObj = dict.get(PDFName.of('Width'));
        const hObj = dict.get(PDFName.of('Height'));
        const csObj = dict.get(PDFName.of('ColorSpace'));

        if (!bpcObj || !wObj || !hObj || !csObj) continue;
        const bpc = Number(bpcObj.toString());
        const width = Number(wObj.toString());
        const height = Number(hObj.toString());
        const cs = csObj.toString();

        if (bpc !== 8 || !width || !height) continue;
        if (cs !== '/DeviceRGB' && cs !== '/DeviceGray') continue;

        const channels = cs === '/DeviceRGB' ? 3 : 1;
        const rawDeflated = Buffer.from(obj.contents);
        const inflated = zlib.inflateSync(rawDeflated);
        if (inflated.length !== width * height * channels) continue;

        let img = sharp(inflated, { raw: { width, height, channels } });
        if (Math.max(width, height) > maxImageDim) {
          img = img.resize({
            width: maxImageDim,
            height: maxImageDim,
            fit: 'inside',
            withoutEnlargement: true,
          });
        }

        const { data, info } = await img
          .jpeg({ quality, mozjpeg: true })
          .toBuffer({ resolveWithObject: true });

        if (data.length < rawDeflated.length) {
          obj.contents = new Uint8Array(data);
          dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
          dict.set(PDFName.of('Width'), PDFNumber.of(info.width));
          dict.set(PDFName.of('Height'), PDFNumber.of(info.height));
          dict.set(PDFName.of('Length'), PDFNumber.of(data.length));
          recompressedImages++;
        }
      }
    } catch {
    }
  }

  const savedBytes = await pdfDoc.save({ useObjectStreams: true });
  const compressedBuffer = Buffer.from(savedBytes);
  const keptOriginal = compressedBuffer.length >= inputBuffer.length;

  return {
    buffer: keptOriginal ? inputBuffer : compressedBuffer,
    keptOriginal,
    engine: 'Node.js Built-in (pdf-lib + sharp)',
    details: {
      quality,
      maxImageDim,
      recompressedImages,
      pageCount: pdfDoc.getPageCount(),
    },
  };
}

async function compressPdf(inputBuffer, compressionPercent) {
  const gs = await detectGhostscript();
  if (gs.available && gs.command) {
    try {
      return await compressPdfWithGhostscript(inputBuffer, compressionPercent, gs.command);
    } catch (err) {
      console.warn('Ghostscript failed, falling back to built-in PDF compressor:', err.message);
    }
  }
  return compressPdfFallback(inputBuffer, compressionPercent);
}

async function compressFile(inputBuffer, fileType, compressionPercent, options = {}) {
  if (fileType === 'jpg') {
    return compressJpeg(inputBuffer, compressionPercent, options);
  }
  if (fileType === 'png') {
    return compressPng(inputBuffer, compressionPercent, options);
  }
  if (fileType === 'pdf') {
    return compressPdf(inputBuffer, compressionPercent, options);
  }
  throw new Error(`Unsupported file format: ${fileType}`);
}

module.exports = {
  detectGhostscript,
  compressFile,
  clampPercent,
};
