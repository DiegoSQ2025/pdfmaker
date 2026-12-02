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
};

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.25;
const THUMB_BASE_WIDTH = 300;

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
  image: { cls: 'tool-image', cursor: 'copy' },
  redact: { cls: 'tool-redact', cursor: 'crosshair' },
  signature: { cls: 'tool-signature', cursor: 'crosshair' },
};

const els = {
  pdfInput: document.getElementById('pdfInput'),
  imageInput: document.getElementById('imageInput'),
  addPdfBtn: document.getElementById('addPdfBtn'),
  dropzone: document.getElementById('dropzone'),
  dropzoneBtn: document.getElementById('dropzoneBtn'),
  pagesGrid: document.getElementById('pagesGrid'),
  exportBtn: document.getElementById('exportBtn'),
  status: document.getElementById('status'),
  textModal: document.getElementById('textModal'),
  textValue: document.getElementById('textValue'),
  textSize: document.getElementById('textSize'),
  textColor: document.getElementById('textColor'),
  textBold: document.getElementById('textBold'),
  textConfirm: document.getElementById('textConfirm'),
  textCancel: document.getElementById('textCancel'),
  toast: document.getElementById('toast'),
  workspace: document.getElementById('workspace'),
  zoomGroup: document.getElementById('zoomGroup'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomResetBtn: document.getElementById('zoomResetBtn'),
  zoomFitBtn: document.getElementById('zoomFitBtn'),
  sigModal: document.getElementById('sigModal'),
  sigCanvas: document.getElementById('sigCanvas'),
  sigClear: document.getElementById('sigClear'),
  sigCancel: document.getElementById('sigCancel'),
  sigConfirm: document.getElementById('sigConfirm'),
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
  }, 3200);
}

function setStatus(text) {
  els.status.textContent = text;
}

function updateToolUi() {
  document.querySelectorAll('.btn.tool').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === state.tool);
  });
  document.querySelectorAll('.page-card').forEach((card) => {
    card.classList.remove('tool-select', 'tool-text', 'tool-image');
    card.classList.add(toolsMeta[state.tool].cls);
  });
}

function normalizeAngle(angle) {
  return ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
}

async function getDisplaySize(entry) {
  const pdfPage = await state.files[entry.file].pdfDoc.getPage(entry.page + 1);
  const viewport = pdfPage.getViewport({ scale: 1, rotation: normalizeAngle(entry.rot) });
  return { width: viewport.width, height: viewport.height };
}

async function handlePdfFiles(fileList) {
  const pdfFiles = Array.from(fileList).filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (pdfFiles.length === 0) {
    showToast('Seleziona almeno un file PDF', true);
    return;
  }

  setStatus('Caricamento in corso…');
  try {
    for (const file of pdfFiles) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      try {
        const pdfDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;

        const fileEntry = { name: file.name, bytes, pdfDoc, pages: [] };
        for (let i = 0; i < pdfDoc.numPages; i += 1) {
          const pdfPage = await pdfDoc.getPage(i + 1);
          fileEntry.pages.push({ intrinsicRotation: normalizeAngle(pdfPage.rotate) });
          state.layout.push({
            file: state.files.length,
            page: i,
            rot: normalizeAngle(pdfPage.rotate),
            annotations: [],
          });
        }
        state.files.push(fileEntry);
      } catch (loadErr) {
        if (loadErr && loadErr.name === 'PasswordException') {
          throw new Error(`Il file "${file.name}" è protetto da password: rimuovi la protezione prima di caricarlo`);
        }
        if (/invalid pdf structure|can't parse|corrupt/i.test(String(loadErr && loadErr.message))) {
          throw new Error(`Il file "${file.name}" non sembra un PDF valido o è corrotto`);
        }
        throw loadErr;
      }
    }

    els.dropzone.hidden = true;
    els.pagesGrid.hidden = false;
    els.zoomGroup.hidden = false;
    applyZoomLabel();
    updateToolUi();
    await renderAll();
    setStatus(`${state.layout.length} pagine · ${state.files.length} file`);
  } catch (err) {
    console.error(err);
    const message = err && err.message ? err.message : 'Impossibile leggere uno dei PDF';
    showToast(message, true);
    setStatus('Errore di caricamento');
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
  const scale = cssWidth / display.width;
  const viewport = pdfPage.getViewport({ scale, rotation });

  const card = document.createElement('div');
  card.className = `page-card ${toolsMeta[state.tool].cls}`;
  card.draggable = state.tool === 'select' && state.selectedAnnotation === null;
  card.dataset.index = index;

  const thumbWrap = document.createElement('div');
  thumbWrap.className = 'page-thumb-wrap';
  thumbWrap.style.width = `${cssWidth}px`;
  thumbWrap.style.height = `${Math.round(cssWidth * aspect)}px`;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  thumbWrap.appendChild(canvas);

  const overlay = document.createElement('div');
  overlay.className = 'page-overlay';
  overlay.title = 'Clicca per posizionare';
  overlay.addEventListener('click', (event) => handlePlacementClick(event, index, scale));
  overlay.addEventListener('mousedown', (event) => {
    if (state.tool === 'redact') startRedactDraw(event, overlay, index, scale);
  });
  thumbWrap.appendChild(overlay);

  entry.annotations.forEach((annotation, annotationIndex) => {
    overlay.appendChild(buildAnnotationElement(annotation, annotationIndex, index, scale));
  });

  let renderTask = null;
  try {
    renderTask = pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport });
  } catch (renderErr) {
    renderTask = null;
    thumbWrap.appendChild(buildRenderError(renderErr, entry));
  }
  if (renderTask) {
    renderTask.promise.then(() => {}, (err) => {
      if (err && err.name === 'RenderingCancelledException') return;
      thumbWrap.appendChild(buildRenderError(err, entry));
    });
  }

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
    const from = Number(event.dataTransfer.getData('text/plain'));
    const to = index;
    if (Number.isNaN(from) || from === to) return;
    const moved = state.layout.splice(from, 1)[0];
    state.layout.splice(to, 0, moved);
    renderAll();
  });

  return card;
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

function buildRenderError(err, entry) {
  const box = document.createElement('div');
  box.className = 'render-error';
  box.textContent = `Anteprima pagina ${entry.page + 1} non riuscita: ${err && err.message ? err.message : String(err)}`;
  return box;
}

function logDiagnostic(message) {
  const panel = document.getElementById('diagnostics');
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
    } else if (/^data:image\/(png|jpeg);base64,/.test(annotation.image)) {
      const img = document.createElement('img');
      img.src = annotation.image;
      element.appendChild(img);
    } else {
      element.style.background = 'rgba(219, 27, 38, 0.2)';
    }

    if (state.selectedAnnotation && state.selectedAnnotation.page === pageIndex
      && state.selectedAnnotation.index === annotationIndex) {
      element.classList.add('is-selected');
      const handle = document.createElement('div');
      handle.className = 'resize-handle';
      handle.style.position = 'absolute';
      handle.style.right = '-6px';
      handle.style.bottom = '-6px';
      handle.style.width = '12px';
      handle.style.height = '12px';
      handle.style.background = 'var(--accent)';
      handle.style.borderRadius = '3px';
      handle.style.cursor = 'nwse-resize';
      handle.addEventListener('mousedown', (event) => startResize(event, pageIndex, annotationIndex, scale));
      element.appendChild(handle);

      if (annotation.kind === 'text') {
        const editBtn = document.createElement('div');
        editBtn.className = 'edit-handle';
        editBtn.title = 'Modifica testo (oppure doppio clic)';
        editBtn.textContent = '\u270e';
        editBtn.addEventListener('mousedown', (event) => event.stopPropagation());
        editBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          openTextEditor(pageIndex, annotationIndex);
        });
        element.appendChild(editBtn);
      }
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
    renderAll();
    showToast('Casella di oscuramento creata: copre il contenuto nel PDF finale');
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
        renderAll();
      }
    },
  });
}

function startAnnotationDrag(event, pageIndex, annotationIndex, scale) {
  event.preventDefault();
  event.stopPropagation();
  if (state.tool !== 'select') return;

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
  const overlay = event.target.closest('.page-overlay');

  function onMove(moveEvent) {
    const dx = (moveEvent.clientX - startX) / scale;
    const dy = (moveEvent.clientY - startY) / scale;
    annotation.x = originX + dx;
    annotation.y = originY + dy;
    const el = overlay.querySelector(`[data-annotation="${annotationIndex}"]`);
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
  const aspect = annotation.h / annotation.w;
  const startX = event.clientX;
  const startY = event.clientY;
  const originW = annotation.w;

  function onMove(moveEvent) {
    const dx = (moveEvent.clientX - startX) / scale;
    const dy = (moveEvent.clientY - startY) / scale;
    const delta = (Math.abs(dx) + Math.abs(dy)) / 2;
    annotation.w = Math.max(12, originW + delta);
    annotation.h = annotation.w * aspect;
    renderAll();
  }

  function onUp() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    renderAll();
  }

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

function selectAnnotation(pageIndex, annotationIndex) {
  state.selectedAnnotation = { page: pageIndex, index: annotationIndex };
  renderAll();
}

function handlePlacementClick(event, pageIndex, scale) {
  event.preventDefault();
  if (state.tool === 'select' || state.tool === 'redact') return;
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
        state.layout[pageIndex].annotations.push({
          kind: 'text',
          text,
          x,
          y,
          size,
          color,
          bold,
        });
        setTool('select');
        renderAll();
      },
    });
  } else if (state.tool === 'image') {
    const meta = state.pendingImage;
    const maxW = 200;
    const naturalW = (meta.width * 72) / 96;
    const w = Math.min(naturalW, maxW);
    const h = w * (meta.height / meta.width);
    state.layout[pageIndex].annotations.push({
      kind: 'image',
      x,
      y,
      w,
      h,
      image: meta.dataUrl,
    });
    state.pendingImage = null;
    setTool('select');
    renderAll();
  } else if (state.tool === 'signature') {
    if (!state.pendingSignature) {
      openSignatureModal();
      return;
    }
    const w = 160;
    const h = w * (state.pendingSignature.height / state.pendingSignature.width);
    state.layout[pageIndex].annotations.push({
      kind: 'image',
      x,
      y,
      w,
      h,
      image: state.pendingSignature.dataUrl,
    });
    state.pendingSignature = null;
    setTool('select');
    renderAll();
    showToast('Firma inserita: trascinala e ridimensionala come serve');
  }
}

function openTextModal(options) {
  const modal = els.textModal;
  modal.hidden = false;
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
    cleanup();
    options.onConfirm(text, size, color, bold);
    showToast('Testo inserito: trascinalo per posizionarlo meglio');
  }

  function onCancel() {
    cleanup();
  }

  els.textConfirm.addEventListener('click', onConfirm);
  els.textCancel.addEventListener('click', onCancel);
}

function duplicateEntry(index) {
  const entry = state.layout[index];
  if (!entry) return;
  state.layout.splice(index + 1, 0, {
    file: entry.file,
    page: entry.page,
    rot: entry.rot,
    annotations: [],
  });
  renderAll();
  setStatus(`${state.layout.length} pagine · ${state.files.length} file`);
}

function rotateEntry(index) {
  const entry = state.layout[index];
  getDisplaySize(entry).then((oldDims) => {
    const from = normalizeAngle(entry.rot);
    const to = (from + 90) % 360;
    const delta = (to - from + 360) % 360;
    entry.rot = to;
    entry.annotations = entry.annotations.map((annotation) => transformBox(annotation, oldDims, delta));
    renderAll();
  });
}

function transformBox(annotation, oldDims, delta) {
  const { A, B } = oldDims;
  let w = annotation.w;
  let h = annotation.h;
  const isText = annotation.kind === 'text';
  if (isText) {
    const lines = annotation.text.split(/\r?\n/);
    w = Math.max(...lines.map((line) => line.length), 1) * annotation.size * 0.55;
    h = lines.length * annotation.size * 1.25;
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
  const result = { ...annotation, x: box.x, y: box.y };
  if (!isText) {
    result.w = box.w;
    result.h = box.h;
  }
  return result;
}

function deleteEntry(index) {
  state.layout.splice(index, 1);
  if (state.selectedAnnotation && state.selectedAnnotation.page === index) {
    state.selectedAnnotation = null;
  }
  if (state.layout.length === 0) {
    resetWorkspace();
  }
  renderAll();
  setStatus(`${state.layout.length} pagine · ${state.files.length} file`);
}

function resetWorkspace() {
  state.files = [];
  state.layout = [];
  state.lastEditTap = null;
  state.selectedAnnotation = null;
  state.pendingImage = null;
  els.dropzone.hidden = false;
  els.pagesGrid.hidden = true;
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
  renderAll();
}

async function renderAll() {
  const grid = els.pagesGrid;
  grid.innerHTML = '';
  const cards = await Promise.all(state.layout.map((entry, index) => renderPageCard(entry, index)));
  cards.forEach((card) => grid.appendChild(card));
  updateToolUi();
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
    const spec = {
      pages: state.layout.map((entry) => ({
        file: entry.file,
        page: entry.page,
        rotation: normalizeAngle(entry.rot),
      })),
      annotations: [],
    };
    state.layout.forEach((entry, pageIndex) => {
      entry.annotations.forEach((annotation) => {
        spec.annotations.push({ ...annotation, page: pageIndex });
      });
    });

    let blob = null;
    try {
      const formData = new FormData();
      state.files.forEach((file) => {
        formData.append('files', new Blob([file.bytes], { type: 'application/pdf' }), file.name);
      });
      formData.append('spec', JSON.stringify(spec));

      const response = await fetch('/api/export', { method: 'POST', body: formData });
      if (response.ok && (response.headers.get('content-type') || '').includes('application/pdf')) {
        blob = await response.blob();
      }
    } catch (err) {
      console.warn('Backend non disponibile, generazione locale in corso…');
    }

    if (!blob) {
      const bytes = await window.PDFMakerCore.buildPdf(
        window.PDFLib,
        spec,
        state.files.map((file) => file.bytes)
      );
      blob = new Blob([bytes], { type: 'application/pdf' });
    }

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pdfmaker.pdf';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    setStatus('PDF generato');
    showToast('PDF pronto, download avviato');
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Esportazione non riuscita', true);
    setStatus('');
  } finally {
    state.busy = false;
    els.exportBtn.disabled = false;
  }
}

document.querySelectorAll('.btn.tool').forEach((btn) => {
  btn.addEventListener('click', () => setTool(btn.dataset.tool));
});

els.addPdfBtn.addEventListener('click', () => els.pdfInput.click());

function setZoom(next) {
  const previous = state.zoom;
  state.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(next) || 1));
  if (state.zoom === previous) return;
  applyZoomLabel();
  saveZoom();
  if (state.files.length > 0) renderAll();
}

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

els.zoomInBtn.addEventListener('click', () => setZoom(state.zoom * ZOOM_STEP));
els.zoomOutBtn.addEventListener('click', () => setZoom(state.zoom / ZOOM_STEP));
els.zoomResetBtn.addEventListener('click', () => setZoom(1));
els.zoomFitBtn.addEventListener('click', () => {
  if (state.files.length === 0) return;
  const available = Math.max(320, els.pagesGrid.clientWidth - 72);
  const reference = state.layout[0] && state.files[state.layout[0].file];
  if (!reference) return;
  reference.pdfDoc.getPage(state.layout[0].page + 1).then((pdfPage) => {
    const display = pdfPage.getViewport({ scale: 1, rotation: normalizeAngle(pdfPage.rotate) });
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
  if (!['image/png', 'image/jpeg'].includes(file.type)) {
    showToast('Formato immagine non supportato (usa PNG o JPEG)', true);
    return;
  }
  const dataUrl = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
  const meta = await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.src = dataUrl;
  });
  state.pendingImage = { dataUrl, ...meta };
  showToast('Ora clicca su una pagina per inserire l\'immagine');
});

els.exportBtn.addEventListener('click', exportPdf);

window.addEventListener('keydown', (event) => {
  if (event.key !== 'Delete' && event.key !== 'Backspace') return;
  const target = event.target;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
    || target.tagName === 'SELECT' || target.isContentEditable)) return;
  if (!state.selectedAnnotation) return;
  const { page, index } = state.selectedAnnotation;
  const annotations = state.layout[page] && state.layout[page].annotations;
  if (!annotations || !annotations[index]) return;
  annotations.splice(index, 1);
  state.selectedAnnotation = null;
  renderAll();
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
    if (type === 'drop' && event.dataTransfer && event.dataTransfer.files.length > 0) {
      handlePdfFiles(event.dataTransfer.files);
    }
  });
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!els.textModal.hidden) {
      els.textModal.hidden = true;
    } else {
      setTool('select');
    }
  }
  if ((event.key === 'Delete' || event.key === 'Backspace') && state.selectedAnnotation
    && document.activeElement.tagName !== 'TEXTAREA'
    && document.activeElement.tagName !== 'INPUT') {
    const { page, index } = state.selectedAnnotation;
    state.layout[page].annotations.splice(index, 1);
    state.selectedAnnotation = null;
    renderAll();
  }
});
