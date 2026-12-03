'use strict';

pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

const state = {
  files: [],
  layout: [],
  tool: 'select',
  pendingImage: null,
  selectedAnnotation: null,
  busy: false,
  zoom: 1,
  lastEditTap: null,
  pendingSignature: null,
  renderSeq: 0,
  observer: null,
  pageNumbers: null,
  watermark: null,
  lineCache: new Map(),
};

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.25;
const THUMB_BASE_WIDTH = 300;
const MAX_CANVAS_PIXELS = 16e6;
const TOOL_CLASSES = ['tool-select', 'tool-text', 'tool-image', 'tool-redact', 'tool-signature', 'tool-edit'];

function loadSavedZoom() {
  try {
    const saved = Number(window.localStorage.getItem('pdfmaker.zoom'));
    if (Number.isFinite(saved) && saved >= ZOOM_MIN && saved <= ZOOM_MAX) {
      state.zoom = saved;
    }
  } catch (err) {
    /* localStorage non disponibile: zoom predefinito */
  }
}

function saveZoom() {
  try {
    window.localStorage.setItem('pdfmaker.zoom', String(state.zoom));
  } catch (err) {
    /* ignora */
  }
}

function applyZoomLabel() {
  if (els.zoomResetBtn) {
    els.zoomResetBtn.textContent = `${Math.round(state.zoom * 100)}%`;
  }
}

const toolsMeta = {
  select: { cls: 'tool-select', cursor: 'move' },
  text: { cls: 'tool-text', cursor: 'text' },
  edit: { cls: 'tool-edit', cursor: 'text' },
  image: { cls: 'tool-image', cursor: 'copy' },
  redact: { cls: 'tool-redact', cursor: 'crosshair' },
  signature: { cls: 'tool-signature', cursor: 'crosshair' },
};

const byId = (id) => document.getElementById(id);

const els = {
  pdfInput: byId('pdfInput'),
  imageInput: byId('imageInput'),
  addPdfBtn: byId('addPdfBtn'),
  dropzone: byId('dropzone'),
  dropzoneBtn: byId('dropzoneBtn'),
  pagesGrid: byId('pagesGrid'),
  exportBtn: byId('exportBtn'),
  status: byId('status'),
  textModal: byId('textModal'),
  textValue: byId('textValue'),
  textSize: byId('textSize'),
  textColor: byId('textColor'),
  textBold: byId('textBold'),
  textTitle: byId('textTitle'),
  textRemoveRow: byId('textRemoveRow'),
  textRemoveOrig: byId('textRemoveOrig'),
  textRemoveNote: byId('textRemoveNote'),
  textConfirm: byId('textConfirm'),
  textCancel: byId('textCancel'),
  toast: byId('toast'),
  workspace: byId('workspace'),
  zoomGroup: byId('zoomGroup'),
  zoomOutBtn: byId('zoomOutBtn'),
  zoomInBtn: byId('zoomInBtn'),
  zoomResetBtn: byId('zoomResetBtn'),
  zoomFitBtn: byId('zoomFitBtn'),
  sigModal: byId('sigModal'),
  sigCanvas: byId('sigCanvas'),
  sigClear: byId('sigClear'),
  sigCancel: byId('sigCancel'),
  sigConfirm: byId('sigConfirm'),
  docGroup: byId('docGroup'),
  splitBtn: byId('splitBtn'),
  numBtn: byId('numBtn'),
  wmBtn: byId('wmBtn'),
  splitModal: byId('splitModal'),
  splitMode: byId('splitMode'),
  splitEvery: byId('splitEvery'),
  splitRanges: byId('splitRanges'),
  splitInfo: byId('splitInfo'),
  splitCancel: byId('splitCancel'),
  splitConfirm: byId('splitConfirm'),
  numModal: byId('numModal'),
  numPosition: byId('numPosition'),
  numFormat: byId('numFormat'),
  numStart: byId('numStart'),
  numSize: byId('numSize'),
  numRemove: byId('numRemove'),
  numCancel: byId('numCancel'),
  numConfirm: byId('numConfirm'),
  wmModal: byId('wmModal'),
  wmText: byId('wmText'),
  wmSize: byId('wmSize'),
  wmOpacity: byId('wmOpacity'),
  wmColor: byId('wmColor'),
  wmAngle: byId('wmAngle'),
  wmRemove: byId('wmRemove'),
  wmCancel: byId('wmCancel'),
  wmConfirm: byId('wmConfirm'),
};

loadSavedZoom();
applyZoomLabel();

function showToast(message, isError) {
  els.toast.textContent = message;
  els.toast.classList.toggle('error', Boolean(isError));
  els.toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    els.toast.hidden = true;
  }, isError ? 6000 : 3200);
}

function setStatus(text) {
  els.status.textContent = text;
}

function updateStatusCount() {
  setStatus(`${state.layout.length} pagine · ${state.files.length} file`);
}

function normalizeAngle(angle) {
  return ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revocare subito può interrompere il download in alcuni browser.
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function baseName() {
  const first = state.files[0];
  const raw = first ? first.name.replace(/\.pdf$/i, '') : 'documento';
  return raw.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'documento';
}

function suggestedFilename() {
  return state.files.length === 1 ? `${baseName()}-modificato.pdf` : 'documento-unito.pdf';
}

/* ---------- Strumenti e stato interfaccia ---------- */

function updateToolUi() {
  document.querySelectorAll('.btn.tool').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === state.tool);
  });
  document.querySelectorAll('.page-card').forEach((card) => {
    TOOL_CLASSES.forEach((cls) => card.classList.remove(cls));
    card.classList.add(toolsMeta[state.tool].cls);
    card.draggable = state.tool === 'select';
  });
  if (els.numBtn) els.numBtn.classList.toggle('on', Boolean(state.pageNumbers));
  if (els.wmBtn) els.wmBtn.classList.toggle('on', Boolean(state.watermark));
}

async function getDisplaySize(entry) {
  const pdfPage = await state.files[entry.file].pdfDoc.getPage(entry.page + 1);
  const viewport = pdfPage.getViewport({ scale: 1, rotation: normalizeAngle(entry.rot) });
  return { width: viewport.width, height: viewport.height };
}

/* ---------- Caricamento file ---------- */

function isImageFile(file) {
  return /^image\//.test(file.type) || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name);
}

function isPdfFile(file) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

async function readImageFile(file) {
  const raw = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Lettura di "${file.name}" non riuscita`));
    reader.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Il browser non riesce a leggere l'immagine "${file.name}"`));
    image.src = raw;
  });
  const width = img.naturalWidth;
  const height = img.naturalHeight;
  if (/^data:image\/(png|jpeg);base64,/.test(raw)) {
    return { dataUrl: raw, width, height };
  }
  // WebP, GIF, BMP, AVIF: convertiti in PNG
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(img, 0, 0);
  return { dataUrl: canvas.toDataURL('image/png'), width, height };
}

// Un'immagine diventa un PDF di una pagina (A4, orientata come l'immagine).
async function imageToPdfBytes(file) {
  const img = await readImageFile(file);
  const doc = await window.PDFLib.PDFDocument.create();
  const bytes = window.PDFMakerCore.dataUrlToBytes(img.dataUrl);
  const embedded = img.dataUrl.indexOf('data:image/png') === 0
    ? await doc.embedPng(bytes)
    : await doc.embedJpg(bytes);
  const landscape = img.width > img.height;
  const pageW = landscape ? 842 : 595;
  const pageH = landscape ? 595 : 842;
  const margin = 28;
  const k = Math.min((pageW - 2 * margin) / img.width, (pageH - 2 * margin) / img.height);
  const w = img.width * k;
  const h = img.height * k;
  const page = doc.addPage([pageW, pageH]);
  page.drawImage(embedded, { x: (pageW - w) / 2, y: (pageH - h) / 2, width: w, height: h });
  return new Uint8Array(await doc.save());
}

async function loadOneFile(file) {
  let bytes;
  let displayName = file.name;
  if (isImageFile(file) && !isPdfFile(file)) {
    bytes = await imageToPdfBytes(file);
    displayName = file.name.replace(/\.[a-z0-9]+$/i, '') + '.pdf';
  } else {
    bytes = new Uint8Array(await file.arrayBuffer());
  }

  let pdfDoc;
  try {
    pdfDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  } catch (loadErr) {
    if (loadErr && loadErr.name === 'PasswordException') {
      throw new Error(`Il file "${file.name}" è protetto da password: rimuovi la protezione prima di caricarlo`);
    }
    if (/invalid pdf structure|can't parse|corrupt|missing pdf/i.test(String(loadErr && loadErr.message))) {
      throw new Error(`Il file "${file.name}" non sembra un PDF valido o è corrotto`);
    }
    throw loadErr;
  }

  const pages = [];
  const layoutEntries = [];
  const fileIndex = state.files.length;
  for (let i = 0; i < pdfDoc.numPages; i += 1) {
    const pdfPage = await pdfDoc.getPage(i + 1);
    const rot = normalizeAngle(pdfPage.rotate);
    pages.push({ intrinsicRotation: rot });
    layoutEntries.push({ file: fileIndex, page: i, rot, annotations: [] });
  }
  // Aggiunge allo stato solo a file letto per intero: nessuno stato a metà.
  state.files.push({ name: displayName, bytes, pdfDoc, pages });
  state.layout.push(...layoutEntries);
}

async function handlePdfFiles(fileList) {
  const accepted = Array.from(fileList).filter((f) => isPdfFile(f) || isImageFile(f));
  if (accepted.length === 0) {
    showToast('Seleziona almeno un file PDF o un\'immagine', true);
    return;
  }

  setStatus('Caricamento in corso…');
  const errors = [];
  for (const file of accepted) {
    try {
      await loadOneFile(file);
    } catch (err) {
      console.error(err);
      errors.push(err && err.message ? err.message : `Impossibile leggere "${file.name}"`);
    }
  }

  if (state.layout.length > 0) {
    els.dropzone.hidden = true;
    els.pagesGrid.hidden = false;
    els.zoomGroup.hidden = false;
    els.docGroup.hidden = false;
    applyZoomLabel();
    updateToolUi();
    state.selectedAnnotation = null;
    await renderAll();
    updateStatusCount();
  } else {
    setStatus('');
  }
  if (errors.length > 0) {
    showToast(errors.join(' · '), true);
    if (state.layout.length === 0) setStatus('Errore di caricamento');
  }
}

/* ---------- Rendering delle pagine ---------- */

function buildRenderError(err, entry) {
  const box = document.createElement('div');
  box.className = 'render-error';
  box.textContent = `Anteprima pagina ${entry.page + 1} non riuscita: ${err && err.message ? err.message : String(err)}`;
  return box;
}

function buildPreviewOverlays(overlay, index, scale, displayWidth, displayHeight) {
  if (state.watermark) {
    const cfg = state.watermark;
    const wm = document.createElement('div');
    wm.className = 'wm-preview';
    wm.textContent = cfg.text;
    wm.style.fontSize = `${cfg.size * scale}px`;
    wm.style.color = cfg.color;
    wm.style.opacity = String(cfg.opacity);
    wm.style.transform = `translate(-50%, -50%) rotate(${-cfg.angle}deg)`;
    overlay.appendChild(wm);
  }
  if (state.pageNumbers) {
    const cfg = state.pageNumbers;
    const total = state.layout.length;
    const num = document.createElement('div');
    num.className = 'num-preview';
    num.textContent = window.PDFMakerCore.formatPageNumber(cfg.format, cfg.start + index, cfg.start + total - 1);
    num.style.fontSize = `${cfg.size * scale}px`;
    const [vertical, horizontal] = cfg.position.split('-');
    const offset = `${Math.max(2, 28 * scale - cfg.size * scale * 0.2)}px`;
    if (vertical === 'top') num.style.top = offset;
    else num.style.bottom = offset;
    if (horizontal === 'left') num.style.left = `${28 * scale}px`;
    else if (horizontal === 'right') num.style.right = `${28 * scale}px`;
    else {
      num.style.left = '50%';
      num.style.transform = 'translateX(-50%)';
    }
    overlay.appendChild(num);
  }
}

async function renderPageCard(entry, index) {
  const file = state.files[entry.file];
  const pdfPage = await file.pdfDoc.getPage(entry.page + 1);
  const rotation = normalizeAngle(entry.rot);
  const display = pdfPage.getViewport({ scale: 1, rotation });
  const aspect = display.height / display.width;

  const cssWidth = Math.min(
    1600,
    Math.max(140, THUMB_BASE_WIDTH * (display.width / 700) * state.zoom)
  );
  const cssHeight = Math.round(cssWidth * aspect);
  const scale = cssWidth / display.width;

  const card = document.createElement('div');
  card.className = `page-card ${toolsMeta[state.tool].cls}`;
  card.draggable = state.tool === 'select';
  card.dataset.index = index;

  const thumbWrap = document.createElement('div');
  thumbWrap.className = 'page-thumb-wrap';
  thumbWrap.style.width = `${cssWidth}px`;
  thumbWrap.style.height = `${cssHeight}px`;

  const canvas = document.createElement('canvas');
  canvas.width = 0; // nessuna memoria finché la pagina non viene disegnata
  canvas.height = 0;
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  thumbWrap.appendChild(canvas);

  const overlay = document.createElement('div');
  overlay.className = 'page-overlay';
  overlay.dataset.scale = String(scale);
  overlay.title = 'Clicca per posizionare';
  overlay.addEventListener('click', (event) => handlePlacementClick(event, index, scale));
  overlay.addEventListener('mousedown', (event) => {
    if (state.tool === 'redact') startRedactDraw(event, overlay, index, scale);
  });
  overlay.addEventListener('mousemove', (event) => {
    if (state.tool === 'edit') showEditHover(event, overlay, index, scale);
  });
  overlay.addEventListener('mouseleave', () => hideEditHover(overlay));
  thumbWrap.appendChild(overlay);
  fillOverlay(overlay, index, scale);
  buildPreviewOverlays(overlay, index, scale, display.width, display.height);

  // Disegno pigro: la pagina viene resa solo quando è vicina alla vista e
  // liberata quando se ne va, così i PDF lunghi non esauriscono la memoria.
  const lazy = { on: false, task: null };
  lazy.paint = function paint() {
    if (lazy.on) return;
    lazy.on = true;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    const base = pdfPage.getViewport({ scale: scale * dpr, rotation });
    const pixels = base.width * base.height;
    if (pixels > MAX_CANVAS_PIXELS) dpr *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);
    const viewport = pdfPage.getViewport({ scale: scale * dpr, rotation });
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    try {
      lazy.task = pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport });
      lazy.task.promise.then(() => {}, (err) => {
        if (err && err.name === 'RenderingCancelledException') return;
        thumbWrap.appendChild(buildRenderError(err, entry));
      });
    } catch (renderErr) {
      thumbWrap.appendChild(buildRenderError(renderErr, entry));
    }
  };
  lazy.release = function release() {
    if (!lazy.on) return;
    lazy.on = false;
    try {
      if (lazy.task && lazy.task.cancel) lazy.task.cancel();
    } catch (err) {
      /* già terminato */
    }
    canvas.width = 0;
    canvas.height = 0;
  };
  card._lazy = lazy;

  const meta = document.createElement('div');
  meta.className = 'page-meta';

  const label = document.createElement('span');
  label.className = 'page-label';
  label.innerHTML = `<strong>${escapeHtml(file.name)}</strong><br />p. ${entry.page + 1}`;
  meta.appendChild(label);

  const actions = document.createElement('div');
  actions.className = 'page-actions';

  const rotateBtn = document.createElement('button');
  rotateBtn.className = 'icon-btn';
  rotateBtn.textContent = '⟳';
  rotateBtn.title = 'Ruota di 90°';
  rotateBtn.addEventListener('click', () => rotateEntry(index));
  actions.appendChild(rotateBtn);

  const duplicateBtn = document.createElement('button');
  duplicateBtn.className = 'icon-btn';
  duplicateBtn.textContent = '⧉';
  duplicateBtn.title = 'Duplica pagina';
  duplicateBtn.addEventListener('click', () => duplicateEntry(index));
  actions.appendChild(duplicateBtn);

  const deleteBtn = document.createElement('button');
  deleteBtn.className = 'icon-btn danger';
  deleteBtn.textContent = '✕';
  deleteBtn.title = 'Elimina pagina';
  deleteBtn.addEventListener('click', () => deleteEntry(index));
  actions.appendChild(deleteBtn);

  meta.appendChild(actions);

  card.appendChild(thumbWrap);
  card.appendChild(meta);

  card.addEventListener('dragstart', (event) => {
    card.classList.add('dragging');
    event.dataTransfer.setData('text/plain', String(index));
    event.dataTransfer.effectAllowed = 'move';
  });
  card.addEventListener('dragend', () => card.classList.remove('dragging'));
  card.addEventListener('dragover', (event) => {
    event.preventDefault();
    if (!card.classList.contains('dragging')) card.classList.add('dragover');
  });
  card.addEventListener('dragleave', () => card.classList.remove('dragover'));
  card.addEventListener('drop', (event) => {
    event.preventDefault();
    card.classList.remove('dragover');
    const raw = event.dataTransfer.getData('text/plain');
    if (raw === '') return; // trascinamento di un file dal sistema: gestito dalla finestra
    const from = Number(raw);
    const to = index;
    if (Number.isNaN(from) || from === to) return;
    event.stopPropagation();
    const moved = state.layout.splice(from, 1)[0];
    state.layout.splice(to, 0, moved);
    state.selectedAnnotation = null;
    renderAll();
  });

  return card;
}

async function renderAll() {
  // Se arriva un nuovo rendering mentre il precedente è in corso, vince l'ultimo:
  // prima i due rendering si sommavano e ogni pagina compariva più volte.
  const seq = ++state.renderSeq;
  const cards = await Promise.all(state.layout.map((entry, index) => renderPageCard(entry, index)));
  if (seq !== state.renderSeq) return;

  if (state.observer) {
    state.observer.disconnect();
    state.observer = null;
  }
  els.pagesGrid.replaceChildren(...cards);

  if (typeof window.IntersectionObserver === 'function') {
    state.observer = new window.IntersectionObserver((entries) => {
      entries.forEach((item) => {
        const lazy = item.target._lazy;
        if (!lazy) return;
        if (item.isIntersecting) lazy.paint();
        else lazy.release();
      });
    }, { rootMargin: '900px 0px' });
    cards.forEach((card) => state.observer.observe(card));
  } else {
    cards.forEach((card) => card._lazy.paint());
  }
  updateToolUi();
}

/* ---------- Annotazioni (solo il livello della pagina, senza ridisegnare tutto) ---------- */

function overlayFor(pageIndex) {
  return els.pagesGrid.querySelector(`.page-card[data-index="${pageIndex}"] .page-overlay`);
}

function fillOverlay(overlay, pageIndex, scale) {
  const entry = state.layout[pageIndex];
  if (!entry) return;
  entry.annotations.forEach((annotation, annotationIndex) => {
    overlay.appendChild(buildAnnotationElement(annotation, annotationIndex, pageIndex, scale));
  });
}

function refreshOverlay(pageIndex) {
  const overlay = overlayFor(pageIndex);
  if (!overlay) {
    renderAll();
    return;
  }
  overlay.querySelectorAll('.annotation').forEach((node) => node.remove());
  fillOverlay(overlay, pageIndex, Number(overlay.dataset.scale));
}

function selectAnnotation(pageIndex, annotationIndex) {
  const previous = state.selectedAnnotation;
  state.selectedAnnotation = { page: pageIndex, index: annotationIndex };
  if (previous && previous.page !== pageIndex) refreshOverlay(previous.page);
  refreshOverlay(pageIndex);
}

function clearSelection() {
  const previous = state.selectedAnnotation;
  if (!previous) return;
  state.selectedAnnotation = null;
  if (state.layout[previous.page]) refreshOverlay(previous.page);
}

function buildAnnotationElement(annotation, annotationIndex, pageIndex, scale) {
  const element = document.createElement('div');
  element.className = 'annotation';
  element.dataset.page = pageIndex;
  element.dataset.annotation = annotationIndex;
  element.style.left = `${annotation.x * scale}px`;
  element.style.top = `${annotation.y * scale}px`;

  if (annotation.kind === 'text') {
    element.textContent = annotation.text;
    element.style.fontSize = `${annotation.size * scale}px`;
    element.style.color = annotation.color;
    element.style.fontWeight = annotation.bold ? '700' : '400';
    element.style.fontFamily = 'Helvetica, Arial, sans-serif';
  } else {
    element.style.width = `${annotation.w * scale}px`;
    element.style.height = `${annotation.h * scale}px`;
    if (annotation.kind === 'redact') {
      element.classList.add('annotation-redact');
    } else if (annotation.kind === 'cover') {
      element.classList.add('annotation-cover');
      element.style.background = /^#[0-9a-f]{6}$/i.test(annotation.color) ? annotation.color : '#ffffff';
    } else if (/^data:image\/(png|jpeg);base64,/.test(annotation.image)) {
      const img = document.createElement('img');
      img.src = annotation.image;
      element.appendChild(img);
    } else {
      element.style.background = 'rgba(219, 27, 38, 0.2)';
    }
  }

  const isSelected = state.selectedAnnotation
    && state.selectedAnnotation.page === pageIndex
    && state.selectedAnnotation.index === annotationIndex;
  if (isSelected) {
    element.classList.add('is-selected');
    if (annotation.kind !== 'text') {
      const handle = document.createElement('div');
      handle.className = 'resize-handle';
      handle.addEventListener('mousedown', (event) => startResize(event, pageIndex, annotationIndex, scale));
      element.appendChild(handle);
    } else {
      const editBtn = document.createElement('div');
      editBtn.className = 'edit-handle';
      editBtn.title = 'Modifica testo (oppure doppio clic)';
      editBtn.textContent = '✎';
      editBtn.addEventListener('mousedown', (event) => event.stopPropagation());
      editBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        openTextEditor(pageIndex, annotationIndex);
      });
      element.appendChild(editBtn);
    }
  }

  element.addEventListener('click', (event) => event.stopPropagation());
  element.addEventListener('mousedown', (event) =>
    startAnnotationDrag(event, pageIndex, annotationIndex, scale));
  element.addEventListener('dblclick', () => {
    openTextEditor(pageIndex, annotationIndex);
  });

  return element;
}

function startRedactDraw(event, overlay, pageIndex, scale) {
  event.preventDefault();
  event.stopPropagation();
  const rect = overlay.getBoundingClientRect();
  const startX = Math.min(Math.max(event.clientX - rect.left, 0), rect.width);
  const startY = Math.min(Math.max(event.clientY - rect.top, 0), rect.height);

  const draft = document.createElement('div');
  draft.className = 'redact-draft';
  draft.style.left = `${startX}px`;
  draft.style.top = `${startY}px`;
  draft.style.width = '0px';
  draft.style.height = '0px';
  overlay.appendChild(draft);

  function onMove(moveEvent) {
    const currentX = Math.min(Math.max(moveEvent.clientX - rect.left, 0), rect.width);
    const currentY = Math.min(Math.max(moveEvent.clientY - rect.top, 0), rect.height);
    draft.style.left = `${Math.min(startX, currentX)}px`;
    draft.style.top = `${Math.min(startY, currentY)}px`;
    draft.style.width = `${Math.abs(currentX - startX)}px`;
    draft.style.height = `${Math.abs(currentY - startY)}px`;
  }

  function onUp(upEvent) {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    draft.remove();
    const endX = Math.min(Math.max(upEvent.clientX - rect.left, 0), rect.width);
    const endY = Math.min(Math.max(upEvent.clientY - rect.top, 0), rect.height);
    const x = Math.min(startX, endX) / scale;
    const y = Math.min(startY, endY) / scale;
    const w = Math.abs(endX - startX) / scale;
    const h = Math.abs(endY - startY) / scale;
    if (w < 4 || h < 4) return;
    state.layout[pageIndex].annotations.push({ kind: 'redact', x, y, w, h });
    refreshOverlay(pageIndex);
    showToast('Casella di oscuramento creata: nel PDF finale la pagina diventa un\'immagine senza il testo coperto');
  }

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

function openTextEditor(pageIndex, annotationIndex) {
  const pageEntry = state.layout[pageIndex];
  const annotationEntry = pageEntry && pageEntry.annotations[annotationIndex];
  if (!annotationEntry || annotationEntry.kind !== 'text') return;
  openTextModal({
    initialText: annotationEntry.text,
    initialSize: annotationEntry.size,
    initialColor: annotationEntry.color,
    initialBold: annotationEntry.bold,
    onConfirm(text, size, color, bold) {
      if (text) {
        annotationEntry.text = text;
        annotationEntry.size = size;
        annotationEntry.color = color;
        annotationEntry.bold = bold;
        refreshOverlay(pageIndex);
      }
    },
  });
}

function startAnnotationDrag(event, pageIndex, annotationIndex, scale) {
  event.preventDefault();
  event.stopPropagation();
  if (state.tool !== 'select') return;

  const overlay = event.currentTarget.parentNode; // prima che l'elemento venga ricreato
  const now = Date.now();
  const lastTap = state.lastEditTap;
  if (lastTap && lastTap.page === pageIndex && lastTap.index === annotationIndex
    && now - lastTap.time < 450) {
    state.lastEditTap = null;
    openTextEditor(pageIndex, annotationIndex);
    return;
  }
  state.lastEditTap = { page: pageIndex, index: annotationIndex, time: now };

  selectAnnotation(pageIndex, annotationIndex);

  const annotation = state.layout[pageIndex].annotations[annotationIndex];
  const startX = event.clientX;
  const startY = event.clientY;
  const originX = annotation.x;
  const originY = annotation.y;

  function onMove(moveEvent) {
    const dx = (moveEvent.clientX - startX) / scale;
    const dy = (moveEvent.clientY - startY) / scale;
    annotation.x = originX + dx;
    annotation.y = originY + dy;
    const el = overlay && overlay.querySelector(`[data-annotation="${annotationIndex}"]`);
    if (el) {
      el.style.left = `${Math.max(0, annotation.x) * scale}px`;
      el.style.top = `${Math.max(0, annotation.y) * scale}px`;
    }
  }

  function onUp() {
    annotation.x = Math.max(0, annotation.x);
    annotation.y = Math.max(0, annotation.y);
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
  }

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

function startResize(event, pageIndex, annotationIndex, scale) {
  event.preventDefault();
  event.stopPropagation();
  const annotation = state.layout[pageIndex].annotations[annotationIndex];
  const overlay = event.currentTarget.closest('.page-overlay');
  const aspect = annotation.h / annotation.w;
  const startX = event.clientX;
  const startY = event.clientY;
  const originW = annotation.w;

  function onMove(moveEvent) {
    const dx = (moveEvent.clientX - startX) / scale;
    const dy = (moveEvent.clientY - startY) / scale;
    const delta = (Math.abs(dx) + Math.abs(dy)) / 2 * Math.sign(dx + dy || 1);
    annotation.w = Math.max(12, originW + delta);
    annotation.h = annotation.w * aspect;
    const el = overlay && overlay.querySelector(`[data-annotation="${annotationIndex}"]`);
    if (el) {
      el.style.width = `${annotation.w * scale}px`;
      el.style.height = `${annotation.h * scale}px`;
    }
  }

  function onUp() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    refreshOverlay(pageIndex);
  }

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

function handlePlacementClick(event, pageIndex, scale) {
  event.preventDefault();
  if (state.tool === 'select') {
    clearSelection();
    return;
  }
  if (state.tool === 'redact') return;
  if (state.tool === 'edit') {
    handleEditClick(event, pageIndex, scale);
    return;
  }
  if (state.tool === 'image' && !state.pendingImage) {
    showToast('Scegli prima un\'immagine cliccando su "Immagine"', true);
    return;
  }

  const rect = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - rect.left) / scale;
  const y = (event.clientY - rect.top) / scale;

  if (state.tool === 'text') {
    openTextModal({
      onConfirm(text, size, color, bold) {
        if (!text) return;
        state.layout[pageIndex].annotations.push({ kind: 'text', text, x, y, size, color, bold });
        setTool('select');
        refreshOverlay(pageIndex);
      },
    });
  } else if (state.tool === 'image') {
    const meta = state.pendingImage;
    const maxW = 200;
    const naturalW = (meta.width * 72) / 96;
    const w = Math.min(naturalW, maxW);
    const h = w * (meta.height / meta.width);
    state.layout[pageIndex].annotations.push({ kind: 'image', x, y, w, h, image: meta.dataUrl });
    state.pendingImage = null;
    setTool('select');
    refreshOverlay(pageIndex);
  } else if (state.tool === 'signature') {
    if (!state.pendingSignature) {
      openSignatureModal();
      return;
    }
    const w = 160;
    const h = w * (state.pendingSignature.height / state.pendingSignature.width);
    state.layout[pageIndex].annotations.push({
      kind: 'image', x, y, w, h, image: state.pendingSignature.dataUrl,
    });
    state.pendingSignature = null;
    setTool('select');
    refreshOverlay(pageIndex);
    showToast('Firma inserita: trascinala e ridimensionala come serve');
  }
}

/* ---------- Testo ---------- */

function openTextModal(options) {
  const modal = els.textModal;
  modal.hidden = false;
  els.textTitle.textContent = options.title || 'Aggiungi testo';
  els.textRemoveRow.hidden = !options.showRemove;
  els.textRemoveNote.hidden = !options.showRemove;
  els.textRemoveOrig.checked = options.initialRemove !== false;
  els.textConfirm.textContent = options.confirmLabel || 'Inserisci';
  if (options.initialText !== undefined) {
    els.textValue.value = options.initialText;
    els.textSize.value = options.initialSize;
    els.textColor.value = options.initialColor;
    els.textBold.checked = options.initialBold;
  } else {
    els.textValue.value = '';
  }
  els.textConfirm.disabled = els.textValue.value.trim() === '';
  els.textValue.focus();

  const confirmState = () => {
    els.textConfirm.disabled = els.textValue.value.trim() === '';
  };
  els.textValue.addEventListener('input', confirmState);

  const cleanup = () => {
    modal.hidden = true;
    els.textValue.removeEventListener('input', confirmState);
    els.textConfirm.removeEventListener('click', onConfirm);
    els.textCancel.removeEventListener('click', onCancel);
  };

  function onConfirm() {
    const text = els.textValue.value.trim();
    if (!text) {
      showToast('Scrivi prima il testo da inserire');
      els.textValue.focus();
      return;
    }
    const size = Math.min(96, Math.max(6, Number(els.textSize.value) || 18));
    const color = els.textColor.value;
    const bold = els.textBold.checked;
    const remove = els.textRemoveOrig.checked;
    cleanup();
    options.onConfirm(text, size, color, bold, remove);
    showToast(options.toast || 'Testo inserito: trascinalo per posizionarlo meglio');
  }

  function onCancel() {
    cleanup();
  }

  els.textConfirm.addEventListener('click', onConfirm);
  els.textCancel.addEventListener('click', onCancel);
}

/* ---------- Modifica del testo già presente ---------- */

const EDIT_COLORS = ['#111111', '#ffffff', '#db1b26', '#218c21', '#1a38bf'];

function hexToRgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function rgbToHex(rgb) {
  return `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

function colorDistance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// Righe di testo della pagina nello spazio di visualizzazione (punti, y verso il basso).
async function getPageLines(pageIndex) {
  const entry = state.layout[pageIndex];
  const rotation = normalizeAngle(entry.rot);
  const key = `${entry.file}:${entry.page}:${rotation}`;
  if (state.lineCache.has(key)) return state.lineCache.get(key);
  const pdfPage = await state.files[entry.file].pdfDoc.getPage(entry.page + 1);
  const viewport = pdfPage.getViewport({ scale: 1, rotation });
  const content = await pdfPage.getTextContent();
  const items = [];
  content.items.forEach((item) => {
    if (!item.str || !item.transform) return;
    const t = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const size = Math.hypot(t[2], t[3]);
    const dir = Math.hypot(t[0], t[1]);
    if (!size || !dir || !item.str.trim()) return;
    const upright = Math.abs(t[1]) < 0.05 * dir && t[0] > 0;
    items.push({
      str: item.str, x: t[4], base: t[5], w: item.width * viewport.scale, size, upright,
    });
  });
  items.sort((a, b) => (a.base - b.base) || (a.x - b.x));
  const lines = [];
  items.forEach((item) => {
    const home = item.upright && lines.find((line) => line.upright
      && Math.abs(line.base - item.base) < item.size * 0.35
      && item.x >= line.right - item.size * 0.3
      && item.x - line.right < item.size * 1.2);
    if (home) {
      const gap = item.x - home.right;
      const needSpace = gap > item.size * 0.15 && !home.text.endsWith(' ') && !item.str.startsWith(' ');
      home.text += (needSpace ? ' ' : '') + item.str;
      home.right = item.x + item.w;
      home.size = Math.max(home.size, item.size);
    } else {
      lines.push({
        text: item.str, x: item.x, base: item.base, right: item.x + item.w,
        size: item.size, upright: item.upright,
      });
    }
  });
  lines.forEach((line) => { line.text = line.text.replace(/\s+$/, ''); });
  state.lineCache.set(key, lines);
  return lines;
}

function lineBox(line) {
  return {
    x: line.x - 1,
    y: line.base - line.size * 0.92,
    w: line.right - line.x + 2,
    h: line.size * 1.22,
  };
}

function findLineAt(lines, x, y) {
  let best = null;
  let bestArea = Infinity;
  lines.forEach((line) => {
    const box = lineBox(line);
    if (x >= box.x - 2 && x <= box.x + box.w + 2 && y >= box.y && y <= box.y + box.h) {
      const area = box.w * box.h;
      if (area < bestArea) { best = line; bestArea = area; }
    }
  });
  return best;
}

function pointInOverlay(event, overlay, scale) {
  const rect = overlay.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale, rect };
}

function hideEditHover(overlay) {
  const hover = overlay.querySelector('.edit-hover');
  if (hover) hover.remove();
}

async function showEditHover(event, overlay, pageIndex, scale) {
  const point = pointInOverlay(event, overlay, scale);
  let lines;
  try { lines = await getPageLines(pageIndex); } catch (err) { return; }
  if (state.tool !== 'edit') return;
  const line = findLineAt(lines, point.x, point.y);
  let hover = overlay.querySelector('.edit-hover');
  if (!line || !line.upright) {
    if (hover) hover.remove();
    return;
  }
  if (!hover) {
    hover = document.createElement('div');
    hover.className = 'edit-hover';
    overlay.appendChild(hover);
  }
  const box = lineBox(line);
  hover.style.left = `${box.x * scale}px`;
  hover.style.top = `${box.y * scale}px`;
  hover.style.width = `${box.w * scale}px`;
  hover.style.height = `${box.h * scale}px`;
}

// Sfondo e colore del testo letti dalla pagina già disegnata.
function sampleLineColors(overlay, scale, box) {
  const result = { bg: '#ffffff', text: '#111111' };
  const canvas = overlay.parentElement.querySelector('canvas');
  if (!canvas || !canvas.width || !canvas.height) return result;
  try {
    const pageWidthPt = overlay.getBoundingClientRect().width / scale;
    const k = canvas.width / pageWidthPt;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const cx = (v) => Math.min(canvas.width - 1, Math.max(0, Math.round(v * k)));
    const cy = (v) => Math.min(canvas.height - 1, Math.max(0, Math.round(v * k)));
    const probe = (x, y) => Array.from(ctx.getImageData(cx(x), cy(y), 1, 1).data.slice(0, 3));
    const bg = probe(box.x - 2, box.y + box.h / 2);
    result.bg = rgbToHex(bg);
    const x0 = cx(box.x);
    const y0 = cy(box.y);
    const w = Math.max(1, cx(box.x + box.w) - x0);
    const h = Math.max(1, cy(box.y + box.h) - y0);
    const data = ctx.getImageData(x0, y0, w, h).data;
    let far = null;
    let farDist = 0;
    for (let i = 0; i < data.length; i += 4) {
      const d = colorDistance([data[i], data[i + 1], data[i + 2]], bg);
      if (d > farDist) { farDist = d; far = [data[i], data[i + 1], data[i + 2]]; }
    }
    if (far && farDist > 80) {
      result.text = EDIT_COLORS.reduce((best, c) => (
        colorDistance(hexToRgb(c), far) < colorDistance(hexToRgb(best), far) ? c : best
      ), EDIT_COLORS[0]);
    }
  } catch (err) {
    /* campionamento non disponibile: sfondo bianco, testo nero */
  }
  return result;
}

async function handleEditClick(event, pageIndex, scale) {
  const overlay = event.currentTarget;
  const point = pointInOverlay(event, overlay, scale);
  let lines;
  try {
    lines = await getPageLines(pageIndex);
  } catch (err) {
    showToast('Non riesco a leggere il testo di questa pagina', true);
    return;
  }
  const line = findLineAt(lines, point.x, point.y);
  if (!line) {
    showToast('Qui non c\'è testo modificabile: clicca su una riga di testo del PDF (se è una scansione, il testo non esiste: usa "Testo")', true);
    return;
  }
  if (!line.upright) {
    showToast('Questo testo è ruotato: ruota la pagina in modo che sia orizzontale e riprova', true);
    return;
  }
  hideEditHover(overlay);
  const box = lineBox(line);
  const colors = sampleLineColors(overlay, scale, box);
  const size = Math.min(96, Math.max(6, Math.round(line.size * 2) / 2));
  const entry = state.layout[pageIndex];
  openTextModal({
    title: 'Modifica testo del PDF',
    confirmLabel: 'Applica',
    showRemove: true,
    initialRemove: true,
    initialText: line.text,
    initialSize: size,
    initialColor: colors.text,
    initialBold: false,
    toast: 'Testo modificato',
    onConfirm(text, newSize, color, bold, remove) {
      entry.annotations.push({
        kind: 'cover', x: box.x, y: box.y, w: box.w, h: box.h, color: colors.bg, remove,
      });
      entry.annotations.push({
        kind: 'text', text, x: line.x, y: line.base - newSize * 0.85, size: newSize, color, bold,
      });
      setTool('select');
      refreshOverlay(pageIndex);
    },
  });
}

/* ---------- Pagine: duplica, ruota, elimina ---------- */

function duplicateEntry(index) {
  const entry = state.layout[index];
  if (!entry) return;
  state.layout.splice(index + 1, 0, {
    file: entry.file,
    page: entry.page,
    rot: entry.rot,
    annotations: [],
  });
  state.selectedAnnotation = null;
  renderAll();
  updateStatusCount();
}

let measureCtx = null;

function measureAnnotationText(annotation) {
  const lines = String(annotation.text).split(/\r?\n/);
  let width = 0;
  try {
    if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
    if (measureCtx && typeof measureCtx.measureText === 'function') {
      measureCtx.font = `${annotation.bold ? 700 : 400} ${annotation.size}px Helvetica, Arial, sans-serif`;
      width = Math.max(...lines.map((line) => measureCtx.measureText(line).width));
    }
  } catch (err) {
    width = 0;
  }
  if (!Number.isFinite(width) || width <= 0) {
    width = Math.max(...lines.map((line) => line.length), 1) * annotation.size * 0.55;
  }
  return { w: width, h: lines.length * annotation.size * 1.25 };
}

function rotateEntry(index) {
  const entry = state.layout[index];
  if (!entry) return;
  getDisplaySize(entry).then((oldDims) => {
    const from = normalizeAngle(entry.rot);
    const to = (from + 90) % 360;
    const delta = (to - from + 360) % 360;
    entry.rot = to;
    entry.annotations = entry.annotations.map((annotation) => transformBox(annotation, oldDims, delta));
    state.selectedAnnotation = null;
    renderAll();
  });
}

// Sposta un elemento quando la pagina ruota in senso orario (delta gradi).
// oldDims = dimensioni della pagina PRIMA della rotazione (larghezza e altezza).
function transformBox(annotation, oldDims, delta) {
  const A = oldDims.width;
  const B = oldDims.height;
  let w = annotation.w;
  let h = annotation.h;
  const isText = annotation.kind === 'text';
  if (isText) {
    const m = measureAnnotationText(annotation);
    w = m.w;
    h = m.h;
  }
  const { x, y } = annotation;
  let box;
  if (delta === 90) {
    box = { x: B - y - h, y: x, w: h, h: w };
  } else if (delta === 180) {
    box = { x: A - x - w, y: B - y - h, w, h };
  } else {
    box = { x: y, y: A - x - w, w: h, h: w };
  }
  const result = { ...annotation, x: Math.max(0, box.x), y: Math.max(0, box.y) };
  if (!isText) {
    result.w = box.w;
    result.h = box.h;
  }
  return result;
}

function deleteEntry(index) {
  state.layout.splice(index, 1);
  state.selectedAnnotation = null;
  if (state.layout.length === 0) {
    resetWorkspace();
  }
  renderAll();
  updateStatusCount();
}

function resetWorkspace() {
  state.files = [];
  state.layout = [];
  state.lastEditTap = null;
  state.selectedAnnotation = null;
  state.pendingImage = null;
  state.lineCache.clear();
  els.dropzone.hidden = false;
  els.pagesGrid.hidden = true;
  els.docGroup.hidden = true;
  els.zoomGroup.hidden = true;
  setStatus('');
}

function setTool(tool) {
  state.tool = tool;
  if (tool === 'image' && !state.pendingImage) {
    els.imageInput.click();
  }
  if (tool === 'signature' && !state.pendingSignature) {
    openSignatureModal();
  }
  updateToolUi();
}

/* ---------- Esportazione ---------- */

function buildSpec(indices) {
  const remap = new Map(indices.map((layoutIndex, i) => [layoutIndex, i]));
  const spec = {
    pages: indices.map((layoutIndex) => {
      const entry = state.layout[layoutIndex];
      return { file: entry.file, page: entry.page, rotation: normalizeAngle(entry.rot) };
    }),
    annotations: [],
  };
  indices.forEach((layoutIndex) => {
    state.layout[layoutIndex].annotations.forEach((annotation) => {
      spec.annotations.push({ ...annotation, page: remap.get(layoutIndex) });
    });
  });
  if (state.pageNumbers) spec.pageNumbers = { ...state.pageNumbers };
  if (state.watermark) {
    spec.watermark = {
      text: state.watermark.text,
      size: state.watermark.size,
      opacity: state.watermark.opacity,
      angle: state.watermark.angle,
      color: state.watermark.color,
    };
  }
  return spec;
}

// Oscuramento reale: la pagina viene resa come immagine con le caselle nere
// impresse. Nel file finale il testo sotto le caselle non esiste più.
function needsFlatten(entry) {
  return entry.annotations.some((a) => a.kind === 'redact' || (a.kind === 'cover' && a.remove));
}

async function flattenPage(entry) {
  const pdfPage = await state.files[entry.file].pdfDoc.getPage(entry.page + 1);
  const rotation = normalizeAngle(entry.rot);
  const base = pdfPage.getViewport({ scale: 1, rotation });
  const scale = Math.min(3, 4500 / Math.max(base.width, base.height));
  const viewport = pdfPage.getViewport({ scale, rotation });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await pdfPage.render({ canvasContext: ctx, viewport }).promise;
  ctx.fillStyle = '#000000';
  entry.annotations.filter((a) => a.kind === 'cover').forEach((a) => {
    ctx.fillStyle = /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : '#ffffff';
    ctx.fillRect(
      Math.floor(a.x * scale),
      Math.floor(a.y * scale),
      Math.ceil(a.w * scale) + 1,
      Math.ceil(a.h * scale) + 1
    );
  });
  ctx.fillStyle = '#000000';
  entry.annotations.filter((a) => a.kind === 'redact').forEach((a) => {
    ctx.fillRect(
      Math.floor(a.x * scale),
      Math.floor(a.y * scale),
      Math.ceil(a.w * scale) + 1,
      Math.ceil(a.h * scale) + 1
    );
  });
  return { image: canvas.toDataURL('image/png'), width: base.width, height: base.height };
}

async function generatePdfBytes(indices) {
  const spec = buildSpec(indices);
  for (let i = 0; i < indices.length; i += 1) {
    const entry = state.layout[indices[i]];
    if (needsFlatten(entry)) {
      spec.pages[i].flatten = await flattenPage(entry);
    }
  }
  return window.PDFMakerCore.buildPdf(
    window.PDFLib,
    spec,
    state.files.map((file) => file.bytes)
  );
}

async function exportPdf() {
  if (state.busy) return;
  if (state.layout.length === 0) {
    showToast('Nessuna pagina da esportare', true);
    return;
  }

  state.busy = true;
  els.exportBtn.disabled = true;
  setStatus('Generazione del PDF…');

  try {
    // L'elaborazione avviene sempre nel browser: i PDF non vengono inviati a nessun server.
    const bytes = await generatePdfBytes(state.layout.map((_, i) => i));
    downloadBlob(new Blob([bytes], { type: 'application/pdf' }), suggestedFilename());
    setStatus('PDF generato');
    const flattened = state.layout.filter((e) => e.annotations.some((a) => a.kind === 'redact')).length;
    showToast(flattened > 0
      ? `PDF pronto. ${flattened} pagina/e oscurata/e sono ora immagini: il testo coperto è stato eliminato`
      : 'PDF pronto, download avviato');
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Esportazione non riuscita', true);
    setStatus('');
  } finally {
    state.busy = false;
    els.exportBtn.disabled = false;
  }
}

/* ---------- Dividi ---------- */

function openModal(modal) {
  modal.hidden = false;
}

function closeModal(modal) {
  modal.hidden = true;
}

function updateSplitUi() {
  const ranges = els.splitMode.value === 'ranges';
  els.splitEvery.closest('label').hidden = ranges;
  els.splitRanges.closest('label').hidden = !ranges;
}

function openSplitModal() {
  if (state.layout.length === 0) return;
  els.splitInfo.textContent = `Il documento ha ${state.layout.length} pagine (nell'ordine attuale, con le modifiche fatte).`;
  els.splitEvery.max = String(state.layout.length);
  updateSplitUi();
  openModal(els.splitModal);
}

async function runSplit() {
  const total = state.layout.length;
  let groups;
  try {
    groups = els.splitMode.value === 'ranges'
      ? window.PDFMakerZip.parseRanges(els.splitRanges.value, total)
      : window.PDFMakerZip.chunkEvery(els.splitEvery.value, total);
  } catch (err) {
    showToast(err.message, true);
    return;
  }
  if (groups.length > 200) {
    showToast('Troppi file: scegli un numero di pagine più alto', true);
    return;
  }

  closeModal(els.splitModal);
  if (state.busy) return;
  state.busy = true;
  els.exportBtn.disabled = true;
  try {
    const digits = String(groups.length).length;
    const files = [];
    for (let i = 0; i < groups.length; i += 1) {
      setStatus(`Creo la parte ${i + 1} di ${groups.length}…`);
      const bytes = await generatePdfBytes(groups[i]);
      const name = `${baseName()}-parte-${String(i + 1).padStart(digits, '0')}.pdf`;
      files.push({ name, data: bytes });
    }
    if (files.length === 1) {
      downloadBlob(new Blob([files[0].data], { type: 'application/pdf' }), files[0].name);
    } else {
      const zip = window.PDFMakerZip.createZip(files);
      downloadBlob(new Blob([zip], { type: 'application/zip' }), `${baseName()}-parti.zip`);
    }
    setStatus('Divisione completata');
    showToast(`Creati ${files.length} PDF${files.length > 1 ? ' (in un archivio ZIP)' : ''}`);
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Divisione non riuscita', true);
    setStatus('');
  } finally {
    state.busy = false;
    els.exportBtn.disabled = false;
  }
}

/* ---------- Numeri di pagina e filigrana ---------- */

function openNumModal() {
  if (state.layout.length === 0) return;
  const cfg = state.pageNumbers;
  if (cfg) {
    els.numPosition.value = cfg.position;
    els.numFormat.value = cfg.format;
    els.numStart.value = String(cfg.start);
    els.numSize.value = String(cfg.size);
  }
  els.numRemove.hidden = !cfg;
  openModal(els.numModal);
}

function applyNumModal() {
  state.pageNumbers = {
    position: els.numPosition.value,
    format: els.numFormat.value,
    start: Math.round(Number(els.numStart.value)) || 1,
    size: Math.min(48, Math.max(6, Number(els.numSize.value) || 10)),
    margin: 28,
    color: '#333333',
  };
  closeModal(els.numModal);
  renderAll();
  showToast('Numeri di pagina attivi: compariranno nel PDF scaricato');
}

function removeNumbers() {
  state.pageNumbers = null;
  closeModal(els.numModal);
  renderAll();
}

function openWmModal() {
  if (state.layout.length === 0) return;
  const cfg = state.watermark;
  if (cfg) {
    els.wmText.value = cfg.text;
    els.wmSize.value = String(cfg.size);
    els.wmOpacity.value = String(cfg.opacity);
    els.wmColor.value = cfg.color;
    els.wmAngle.value = String(cfg.angle);
  }
  els.wmRemove.hidden = !cfg;
  openModal(els.wmModal);
  els.wmText.focus();
}

function applyWmModal() {
  const text = els.wmText.value.trim();
  if (!text) {
    showToast('Scrivi il testo della filigrana', true);
    els.wmText.focus();
    return;
  }
  state.watermark = {
    text,
    size: Math.min(300, Math.max(8, Number(els.wmSize.value) || 60)),
    opacity: Number(els.wmOpacity.value) || 0.2,
    color: els.wmColor.value,
    angle: Number(els.wmAngle.value) || 0,
  };
  closeModal(els.wmModal);
  renderAll();
  showToast('Filigrana attiva: comparirà nel PDF scaricato');
}

function removeWatermark() {
  state.watermark = null;
  closeModal(els.wmModal);
  renderAll();
}

/* ---------- Zoom ---------- */

function setZoom(next) {
  const previous = state.zoom;
  state.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(next) || 1));
  if (state.zoom === previous) return;
  applyZoomLabel();
  saveZoom();
  if (state.files.length > 0) renderAll();
}

/* ---------- Firma ---------- */

function openSignatureModal() {
  const modal = els.sigModal;
  const canvas = els.sigCanvas;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#111';
  modal.hidden = false;

  let drawing = false;
  let hasInk = false;

  function pointerPos(event) {
    const rect = canvas.getBoundingClientRect();
    const source = event.touches ? event.touches[0] : event;
    return {
      x: ((source.clientX - rect.left) / rect.width) * canvas.width,
      y: ((source.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function startDraw(event) {
    event.preventDefault();
    drawing = true;
    hasInk = true;
    const p = pointerPos(event);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  }

  function moveDraw(event) {
    if (!drawing) return;
    event.preventDefault();
    const p = pointerPos(event);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }

  function endDraw() {
    drawing = false;
  }

  function cleanup() {
    modal.hidden = true;
    canvas.removeEventListener('mousedown', startDraw);
    canvas.removeEventListener('mousemove', moveDraw);
    canvas.removeEventListener('mouseup', endDraw);
    canvas.removeEventListener('mouseleave', endDraw);
    canvas.removeEventListener('touchstart', startDraw);
    canvas.removeEventListener('touchmove', moveDraw);
    canvas.removeEventListener('touchend', endDraw);
    els.sigClear.removeEventListener('click', onClear);
    els.sigCancel.removeEventListener('click', onCancel);
    els.sigConfirm.removeEventListener('click', onConfirm);
  }

  function onClear() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    hasInk = false;
  }

  function onCancel() {
    cleanup();
    setTool('select');
  }

  function onConfirm() {
    if (!hasInk) {
      showToast('Disegna prima la firma nello spazio bianco', true);
      return;
    }
    state.pendingSignature = {
      dataUrl: canvas.toDataURL('image/png'),
      width: canvas.width,
      height: canvas.height,
    };
    cleanup();
    setTool('signature');
    showToast('Ora clicca sulla pagina dove vuoi la firma');
  }

  canvas.addEventListener('mousedown', startDraw);
  canvas.addEventListener('mousemove', moveDraw);
  canvas.addEventListener('mouseup', endDraw);
  canvas.addEventListener('mouseleave', endDraw);
  canvas.addEventListener('touchstart', startDraw, { passive: false });
  canvas.addEventListener('touchmove', moveDraw, { passive: false });
  canvas.addEventListener('touchend', endDraw);
  els.sigClear.addEventListener('click', onClear);
  els.sigCancel.addEventListener('click', onCancel);
  els.sigConfirm.addEventListener('click', onConfirm);
}

/* ---------- Collegamenti agli eventi ---------- */

document.querySelectorAll('.btn.tool').forEach((btn) => {
  btn.addEventListener('click', () => setTool(btn.dataset.tool));
});

els.addPdfBtn.addEventListener('click', () => els.pdfInput.click());
els.zoomInBtn.addEventListener('click', () => setZoom(state.zoom * ZOOM_STEP));
els.zoomOutBtn.addEventListener('click', () => setZoom(state.zoom / ZOOM_STEP));
els.zoomResetBtn.addEventListener('click', () => setZoom(1));
els.zoomFitBtn.addEventListener('click', () => {
  if (state.files.length === 0) return;
  const available = Math.max(320, els.pagesGrid.clientWidth - 72);
  const reference = state.layout[0] && state.files[state.layout[0].file];
  if (!reference) return;
  reference.pdfDoc.getPage(state.layout[0].page + 1).then((pdfPage) => {
    const display = pdfPage.getViewport({ scale: 1, rotation: normalizeAngle(state.layout[0].rot) });
    const fit = available / ((display.width / 700) * THUMB_BASE_WIDTH);
    setZoom(fit);
  }).catch((err) => console.error(err));
});
els.dropzoneBtn.addEventListener('click', () => els.pdfInput.click());
els.pdfInput.addEventListener('change', () => {
  handlePdfFiles(els.pdfInput.files);
  els.pdfInput.value = '';
});
els.imageInput.addEventListener('change', async () => {
  const file = els.imageInput.files[0];
  els.imageInput.value = '';
  if (!file) return;
  try {
    const meta = await readImageFile(file);
    state.pendingImage = meta;
    showToast('Ora clicca su una pagina per inserire l\'immagine');
  } catch (err) {
    showToast(err.message, true);
    setTool('select');
  }
});

els.exportBtn.addEventListener('click', exportPdf);
els.splitBtn.addEventListener('click', openSplitModal);
els.splitMode.addEventListener('change', updateSplitUi);
els.splitCancel.addEventListener('click', () => closeModal(els.splitModal));
els.splitConfirm.addEventListener('click', runSplit);
els.numBtn.addEventListener('click', openNumModal);
els.numCancel.addEventListener('click', () => closeModal(els.numModal));
els.numConfirm.addEventListener('click', applyNumModal);
els.numRemove.addEventListener('click', removeNumbers);
els.wmBtn.addEventListener('click', openWmModal);
els.wmCancel.addEventListener('click', () => closeModal(els.wmModal));
els.wmConfirm.addEventListener('click', applyWmModal);
els.wmRemove.addEventListener('click', removeWatermark);

function logDiagnostic(message) {
  const panel = byId('diagnostics');
  if (!panel) return;
  panel.hidden = false;
  const line = document.createElement('div');
  line.className = 'diag-line';
  line.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  panel.appendChild(line);
  while (panel.children.length > 8) {
    panel.removeChild(panel.firstChild);
  }
}

window.addEventListener('error', (event) => {
  logDiagnostic(`Errore: ${event.message}`);
});
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason && (event.reason.message || String(event.reason));
  logDiagnostic(`Errore asincrono: ${reason}`);
});

function anyModalOpen() {
  return Array.from(document.querySelectorAll('.modal-backdrop')).some((m) => !m.hidden);
}

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    const open = Array.from(document.querySelectorAll('.modal-backdrop')).filter((m) => !m.hidden);
    if (open.length > 0) {
      open.forEach((m) => { m.hidden = true; });
    } else {
      setTool('select');
    }
    return;
  }
  if (event.key !== 'Delete' && event.key !== 'Backspace') return;
  const target = event.target;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
    || target.tagName === 'SELECT' || target.isContentEditable)) return;
  if (!state.selectedAnnotation || anyModalOpen()) return;
  const { page, index } = state.selectedAnnotation;
  const annotations = state.layout[page] && state.layout[page].annotations;
  if (!annotations || !annotations[index]) return;
  annotations.splice(index, 1);
  state.selectedAnnotation = null;
  refreshOverlay(page);
  showToast('Elemento eliminato');
  event.preventDefault();
});

['dragover', 'dragenter'].forEach((type) => {
  window.addEventListener(type, (event) => {
    event.preventDefault();
    if (event.target.closest && event.target.closest('#workspace') && state.files.length === 0) {
      els.dropzone.classList.add('dragover');
    }
  });
});
['dragleave', 'drop'].forEach((type) => {
  window.addEventListener(type, (event) => {
    event.preventDefault();
    els.dropzone.classList.remove('dragover');
    if (type === 'drop' && event.dataTransfer && event.dataTransfer.files
      && event.dataTransfer.files.length > 0) {
      handlePdfFiles(event.dataTransfer.files);
    }
  });
});
