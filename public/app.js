(() => {
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  const toast = document.getElementById('toast');
  const engineStatus = document.getElementById('engineStatus');
  const gsNotice = document.getElementById('gsNotice');
  const controlsPanel = document.getElementById('controlsPanel');
  const fileListEl = document.getElementById('fileList');

  const globalPercentInput = document.getElementById('globalPercent');
  const globalPercentValue = document.getElementById('globalPercentValue');
  const globalAutoResizeInput = document.getElementById('globalAutoResize');
  const presetBtns = document.querySelectorAll('.preset-btn');

  const totalFileCountEl = document.getElementById('totalFileCount');
  const totalFileLabelEl = document.getElementById('totalFileLabel');
  const totalOriginalSizeEl = document.getElementById('totalOriginalSize');
  const totalEstimatedSizeEl = document.getElementById('totalEstimatedSize');
  const totalSavingsEl = document.getElementById('totalSavings');
  const downloadAllBtn = document.getElementById('downloadAllBtn');
  const clearAllBtn = document.getElementById('clearAllBtn');

  const previewModal = document.getElementById('previewModal');
  const modalBackdrop = document.getElementById('modalBackdrop');
  const closeModalBtn = document.getElementById('closeModalBtn');
  const previewTitle = document.getElementById('previewTitle');
  const previewSubtitle = document.getElementById('previewSubtitle');
  const previewOriginalSize = document.getElementById('previewOriginalSize');
  const previewCompressedSize = document.getElementById('previewCompressedSize');
  const previewOriginalImg = document.getElementById('previewOriginalImg');
  const previewCompressedImg = document.getElementById('previewCompressedImg');

  const items = [];
  let toastTimer = null;

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB'];
    let value = bytes / 1024;
    let idx = 0;
    while (value >= 1024 && idx < units.length - 1) {
      value /= 1024;
      idx++;
    }
    return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[idx]}`;
  }

  function showToast(message, type = 'error') {
    toast.textContent = message;
    toast.className = `toast ${type === 'info' ? 'info' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.add('hidden');
    }, 5000);
  }

  function heuristicEstimate(originalSize, fileType, percent) {
    const factorMap = { jpg: 0.78, png: 0.72, pdf: 0.65 };
    const maxReduction = factorMap[fileType] || 0.65;
    const estRatio = Math.max(0.12, 1 - (percent / 100) * maxReduction);
    return Math.round(originalSize * estRatio);
  }

  async function loadServerStatus() {
    try {
      const res = await fetch('/api/status');
      const data = await res.json();
      engineStatus.classList.add('ready');
      if (data.ghostscript && data.ghostscript.available) {
        engineStatus.innerHTML = `<span class="dot"></span><span>Active Engines: Sharp + Ghostscript v${data.ghostscript.version}</span>`;
        gsNotice.classList.add('hidden');
      } else {
        engineStatus.innerHTML = `<span class="dot"></span><span>Active Engines: Sharp + PDF Built-in</span>`;
        gsNotice.classList.remove('hidden');
      }
    } catch {
      engineStatus.innerHTML = `<span class="dot"></span><span>Server unreachable</span>`;
    }
  }

  function updateSummary() {
    if (items.length === 0) {
      controlsPanel.classList.add('hidden');
      return;
    }
    controlsPanel.classList.remove('hidden');
    totalFileCountEl.textContent = String(items.length);
    if (totalFileLabelEl) {
      totalFileLabelEl.textContent = items.length === 1 ? 'file' : 'files';
    }

    let sumOrig = 0;
    let sumEst = 0;
    let anyCalculating = false;

    for (const item of items) {
      sumOrig += item.originalSize;
      sumEst += item.estimatedSize != null ? item.estimatedSize : item.originalSize;
      if (item.calculating) anyCalculating = true;
    }

    const saved = Math.max(0, sumOrig - sumEst);
    const savedPct = sumOrig > 0 ? ((saved / sumOrig) * 100).toFixed(1) : '0.0';

    totalOriginalSizeEl.textContent = formatBytes(sumOrig);
    totalEstimatedSizeEl.textContent = `${anyCalculating ? '~' : ''}${formatBytes(sumEst)}`;
    totalSavingsEl.textContent = anyCalculating
      ? `Calculating estimate... (~saved ${formatBytes(saved)} / ${savedPct}%)`
      : `Saved ${formatBytes(saved)} (${savedPct}%)`;

    downloadAllBtn.disabled = items.some((i) => i.uploading);
  }

  function buildMetaText(item) {
    const parts = [formatBytes(item.originalSize)];
    if (item.meta && item.meta.width && item.meta.height) {
      parts.push(`${item.meta.width} × ${item.meta.height} px`);
    }
    if (item.meta && item.meta.pageCount) {
      parts.push(`${item.meta.pageCount} ${item.meta.pageCount === 1 ? 'page' : 'pages'}`);
    }
    return parts.join(' • ');
  }

  function renderCardState(item) {
    const card = item.el;
    if (!card) return;

    const pctLabel = card.querySelector('.card-percent-pill');
    const slider = card.querySelector('.card-slider');
    const origEl = card.querySelector('.size-orig');
    const toBeEl = card.querySelector('.size-tobe');
    const badgeEl = card.querySelector('.savings-badge');
    const barEl = card.querySelector('.progress-fill');
    const noteEl = card.querySelector('.engine-note');
    const dlBtn = card.querySelector('.btn-download');
    const previewBtn = card.querySelector('.btn-preview');

    pctLabel.textContent = `${item.percent}%`;
    slider.value = String(item.percent);
    origEl.textContent = formatBytes(item.originalSize);

    if (item.uploading) {
      toBeEl.textContent = 'Uploading...';
      toBeEl.className = 'size-tobe calculating';
      badgeEl.textContent = 'Uploading...';
      badgeEl.className = 'savings-badge calculating';
      barEl.style.width = '100%';
      noteEl.textContent = 'Preparing file on local server...';
      dlBtn.disabled = true;
      if (previewBtn) previewBtn.disabled = true;
      return;
    }

    if (item.error) {
      toBeEl.textContent = 'Failed';
      toBeEl.className = 'size-tobe';
      badgeEl.textContent = 'Error';
      badgeEl.className = 'savings-badge neutral';
      barEl.style.width = '100%';
      noteEl.textContent = item.error;
      dlBtn.disabled = true;
      if (previewBtn) previewBtn.disabled = true;
      return;
    }

    const est = item.estimatedSize != null ? item.estimatedSize : item.originalSize;
    const savedBytes = Math.max(0, item.originalSize - est);
    const savedPct = item.originalSize > 0 ? ((savedBytes / item.originalSize) * 100).toFixed(1) : '0.0';
    const ratioPct = item.originalSize > 0 ? Math.min(100, Math.max(4, (est / item.originalSize) * 100)) : 100;

    barEl.style.width = `${ratioPct}%`;

    if (item.calculating) {
      toBeEl.textContent = `~${formatBytes(est)}`;
      toBeEl.className = 'size-tobe calculating';
      badgeEl.textContent = 'Calculating exact size...';
      badgeEl.className = 'savings-badge calculating';
      noteEl.textContent = 'Running local compression...';
      dlBtn.disabled = true;
      if (previewBtn) previewBtn.disabled = true;
    } else {
      toBeEl.textContent = formatBytes(est);
      toBeEl.className = 'size-tobe';
      if (item.keptOriginal || savedBytes === 0) {
        badgeEl.textContent = 'Already optimal (0% reduction)';
        badgeEl.className = 'savings-badge neutral';
      } else {
        badgeEl.textContent = `-${savedPct}% (Saved ${formatBytes(savedBytes)})`;
        badgeEl.className = 'savings-badge';
      }

      const speedText = item.durationMs != null ? ` • ${item.durationMs} ms` : '';
      const modeDetail = item.details && item.details.dpi
        ? ` • ${item.details.dpi} DPI`
        : item.details && item.details.quality
          ? ` • Q${item.details.quality}`
          : '';
      noteEl.textContent = `Exact output size • ${item.engine || 'Local engine'}${modeDetail}${speedText}`;
      dlBtn.disabled = false;
      if (previewBtn) previewBtn.disabled = false;
    }
  }

  function createFileCard(item) {
    const card = document.createElement('article');
    card.className = 'file-card';
    const isImage = item.fileType === 'jpg' || item.fileType === 'png';

    card.innerHTML = `
      <div class="file-card-header">
        <div class="file-info">
          <div class="type-badge ${item.fileType}">${item.fileType.toUpperCase()}</div>
          <div>
            <div class="file-name"></div>
            <div class="file-meta"></div>
          </div>
        </div>
        <button type="button" class="icon-btn btn-remove" title="Remove file">&times;</button>
      </div>
      <div class="file-card-body">
        <div class="card-slider-box">
          <div class="label-row">
            <label>Compression Level</label>
            <span class="percent-pill card-percent-pill">${item.percent}%</span>
          </div>
          <input type="range" class="card-slider" min="5" max="95" step="5" value="${item.percent}" />
          <div class="slider-scale">
            <span>5% (Higher Quality)</span>
            <span>50%</span>
            <span>95% (Smallest Size)</span>
          </div>
        </div>
        <div class="size-box">
          <div class="size-row">
            <div class="size-pair">
              <span class="size-orig"></span>
              <span class="arrow">&rarr;</span>
              <span class="size-tobe"></span>
            </div>
            <span class="savings-badge"></span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width: 100%"></div>
          </div>
          <div class="size-footer">
            <span class="engine-note"></span>
            <div class="card-actions">
              ${isImage ? '<button type="button" class="btn btn-secondary btn-preview">Preview</button>' : ''}
              <button type="button" class="btn btn-primary btn-download">Download</button>
            </div>
          </div>
        </div>
      </div>
    `;

    card.querySelector('.file-name').textContent = item.originalName;
    card.querySelector('.file-meta').textContent = buildMetaText(item);

    const slider = card.querySelector('.card-slider');
    slider.addEventListener('input', () => {
      item.percent = Number(slider.value);
      scheduleEstimate(item, 220);
    });

    card.querySelector('.btn-remove').addEventListener('click', () => removeItem(item));
    card.querySelector('.btn-download').addEventListener('click', () => downloadItem(item));

    const previewBtn = card.querySelector('.btn-preview');
    if (previewBtn) {
      previewBtn.addEventListener('click', () => openPreview(item));
    }

    item.el = card;
    fileListEl.appendChild(card);
    renderCardState(item);
  }

  function scheduleEstimate(item, delayMs = 200) {
    if (!item.fileId) return;
    clearTimeout(item.debounceTimer);

    item.calculating = true;
    item.error = null;
    item.estimatedSize = heuristicEstimate(item.originalSize, item.fileType, item.percent);
    renderCardState(item);
    updateSummary();

    item.debounceTimer = setTimeout(() => {
      requestExactEstimate(item);
    }, delayMs);
  }

  async function requestExactEstimate(item) {
    if (!item.fileId) return;

    if (item.abortController) {
      item.abortController.abort();
    }
    const controller = new AbortController();
    item.abortController = controller;
    const reqSeq = ++item.reqSeq;

    try {
      const res = await fetch('/api/estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileId: item.fileId,
          compressionPercent: item.percent,
          autoResize: globalAutoResizeInput.checked,
        }),
        signal: controller.signal,
      });

      const data = await res.json();
      if (reqSeq !== item.reqSeq) return;

      if (!res.ok) {
        throw new Error(data.error || 'Compression failed');
      }

      item.calculating = false;
      item.error = null;
      item.estimatedSize = data.estimatedSize;
      item.savedBytes = data.savedBytes;
      item.savedPercent = data.savedPercent;
      item.keptOriginal = data.keptOriginal;
      item.engine = data.engine;
      item.details = data.details;
      item.durationMs = data.durationMs;

      renderCardState(item);
      updateSummary();
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (reqSeq !== item.reqSeq) return;
      item.calculating = false;
      item.error = err.message;
      renderCardState(item);
      updateSummary();
    }
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const currentPercent = Number(globalPercentInput.value) || 50;

    for (const file of files) {
      const ext = file.name.split('.').pop().toLowerCase();
      let fileType = null;
      if (ext === 'pdf' || file.type === 'application/pdf') fileType = 'pdf';
      else if (ext === 'jpg' || ext === 'jpeg' || file.type === 'image/jpeg') fileType = 'jpg';
      else if (ext === 'png' || file.type === 'image/png') fileType = 'png';

      if (!fileType) {
        showToast(`"${file.name}" skipped: only PDF, JPG/JPEG, and PNG files are supported.`);
        continue;
      }

      if (file.size > 100 * 1024 * 1024) {
        showToast(`"${file.name}" exceeds the 100 MB maximum file size.`);
        continue;
      }

      const item = {
        fileId: null,
        originalName: file.name,
        fileType,
        originalSize: file.size,
        meta: {},
        percent: currentPercent,
        uploading: true,
        calculating: false,
        estimatedSize: file.size,
        keptOriginal: false,
        engine: '',
        details: null,
        durationMs: null,
        error: null,
        debounceTimer: null,
        abortController: null,
        reqSeq: 0,
        el: null,
      };

      items.push(item);
      createFileCard(item);
      updateSummary();

      uploadAndEstimate(item, file);
    }

    fileInput.value = '';
  }

  async function uploadAndEstimate(item, file) {
    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to upload file.');
      }

      item.fileId = data.fileId;
      item.originalName = data.originalName;
      item.originalSize = data.originalSize;
      item.meta = data.meta || {};
      item.uploading = false;

      if (item.el) {
        item.el.querySelector('.file-meta').textContent = buildMetaText(item);
      }

      scheduleEstimate(item, 50);
    } catch (err) {
      item.uploading = false;
      item.error = err.message;
      renderCardState(item);
      updateSummary();
    }
  }

  function downloadItem(item) {
    if (!item.fileId || item.uploading || item.error) return;
    const autoResize = globalAutoResizeInput.checked ? '1' : '0';
    const url = `/api/download/${encodeURIComponent(item.fileId)}?percent=${item.percent}&autoResize=${autoResize}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function removeItem(item) {
    clearTimeout(item.debounceTimer);
    if (item.abortController) item.abortController.abort();
    const idx = items.indexOf(item);
    if (idx !== -1) items.splice(idx, 1);
    if (item.el) item.el.remove();
    updateSummary();

    if (item.fileId) {
      fetch(`/api/files/${encodeURIComponent(item.fileId)}`, { method: 'DELETE' }).catch(() => {});
    }
  }

  function openPreview(item) {
    if (!item.fileId) return;
    const autoResize = globalAutoResizeInput.checked ? '1' : '0';
    const ts = Date.now();

    previewTitle.textContent = item.originalName;
    previewSubtitle.textContent = `Compression ${item.percent}% • ${item.engine || ''}`;
    previewOriginalSize.textContent = formatBytes(item.originalSize);
    previewCompressedSize.textContent = `${formatBytes(item.estimatedSize)} (-${item.savedPercent || 0}%)`;

    previewOriginalImg.src = `/api/original/${encodeURIComponent(item.fileId)}?t=${ts}`;
    previewCompressedImg.src = `/api/preview/${encodeURIComponent(item.fileId)}?percent=${item.percent}&autoResize=${autoResize}&t=${ts}`;

    previewModal.classList.remove('hidden');
  }

  function closePreview() {
    previewModal.classList.add('hidden');
    previewOriginalImg.src = '';
    previewCompressedImg.src = '';
  }

  function setGlobalPercent(val) {
    const pct = Math.max(5, Math.min(95, Number(val) || 50));
    globalPercentInput.value = String(pct);
    globalPercentValue.textContent = `${pct}%`;

    presetBtns.forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.percent) === pct);
    });

    for (const item of items) {
      item.percent = pct;
      if (!item.uploading && item.fileId) {
        scheduleEstimate(item, 220);
      } else {
        renderCardState(item);
      }
    }
  }

  dropZone.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener('change', (e) => handleFiles(e.target.files));

  ['dragenter', 'dragover'].forEach((evt) => {
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.add('drag-over');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.remove('drag-over');
    });
  });

  dropZone.addEventListener('drop', (e) => {
    handleFiles(e.dataTransfer.files);
  });

  globalPercentInput.addEventListener('input', () => {
    setGlobalPercent(globalPercentInput.value);
  });

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => setGlobalPercent(btn.dataset.percent));
  });

  globalAutoResizeInput.addEventListener('change', () => {
    for (const item of items) {
      if ((item.fileType === 'jpg' || item.fileType === 'png') && item.fileId) {
        scheduleEstimate(item, 150);
      }
    }
  });

  downloadAllBtn.addEventListener('click', () => {
    const readyItems = items.filter((i) => i.fileId && !i.uploading && !i.error);
    readyItems.forEach((item, index) => {
      setTimeout(() => downloadItem(item), index * 250);
    });
  });

  clearAllBtn.addEventListener('click', () => {
    const copy = [...items];
    copy.forEach((item) => removeItem(item));
  });

  closeModalBtn.addEventListener('click', closePreview);
  modalBackdrop.addEventListener('click', closePreview);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !previewModal.classList.contains('hidden')) {
      closePreview();
    }
  });

  const clientId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  function sendHeartbeat() {
    fetch('/api/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId }),
      keepalive: true,
    }).catch(() => {});
  }

  function notifyClientLeave() {
    const payload = JSON.stringify({ clientId });
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/client-leave', new Blob([payload], { type: 'application/json' }));
    } else {
      fetch('/api/client-leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    }
  }

  sendHeartbeat();
  setInterval(sendHeartbeat, 3000);
  window.addEventListener('pagehide', notifyClientLeave);

  loadServerStatus();
})();
