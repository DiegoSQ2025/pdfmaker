'use strict';

// Test di regressione in un browser vero (PDF.js e pdf-lib reali).
// Uso: npm run test:regressioni
// Variabili: CHROME_PATH (browser da usare, es. /usr/bin/google-chrome), PORT (porta del server di prova).

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { chromium } = require('playwright');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const Zip = require('../shared/zip');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT) || 3217;
const BASE = `http://localhost:${PORT}/`;

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail !== undefined ? ' — ' + detail : ''}`);
  }
}

/* ---------- file di prova ---------- */

async function makeThree(file) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  let page = doc.addPage([595, 842]);
  page.drawText('Pagina 1 normale', { x: 72, y: 770, size: 24, font });
  page = doc.addPage([842, 595]);
  page.drawText('Pagina 2 orizzontale', { x: 72, y: 520, size: 24, font });
  page = doc.addPage([595, 842]);
  page.drawText('Pagina 3 SEGRETO IBAN IT60X0542811101000000123456', { x: 72, y: 700, size: 14, font });
  fs.writeFileSync(file, await doc.save());
}

async function makeOffset(file) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  page.setMediaBox(100, 200, 595, 842); // origine non a (0,0)
  page.drawRectangle({ x: 100, y: 200, width: 595, height: 842, color: rgb(1, 1, 1) });
  fs.writeFileSync(file, await doc.save());
}

async function makeBig(file, pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Pagina ${i}`, { x: 72, y: 770, size: 24, font });
  }
  fs.writeFileSync(file, await doc.save());
}

function makePng(file, width, height) {
  const crcChunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Zip.crc32(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = y * (width * 3 + 1) + 1 + x * 3;
      raw[o] = 200; raw[o + 1] = 40; raw[o + 2] = 40;
    }
  }
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    crcChunk('IHDR', ihdr),
    crcChunk('IDAT', zlib.deflateSync(raw)),
    crcChunk('IEND', Buffer.alloc(0)),
  ]));
}

function parseZip(buffer) {
  const names = [];
  const files = [];
  let pos = 0;
  while (buffer.readUInt32LE(pos) === 0x04034b50) {
    const size = buffer.readUInt32LE(pos + 18);
    const crc = buffer.readUInt32LE(pos + 14);
    const nameLen = buffer.readUInt16LE(pos + 26);
    const name = buffer.slice(pos + 30, pos + 30 + nameLen).toString('utf8');
    const data = buffer.slice(pos + 30 + nameLen, pos + 30 + nameLen + size);
    names.push(name);
    files.push({ name, data, crcOk: Zip.crc32(new Uint8Array(data)) === crc });
    pos += 30 + nameLen + size;
  }
  return { names, files, endOk: buffer.readUInt32LE(pos) === 0x02014b50 };
}

/* ---------- strumenti nel browser ---------- */

async function pdfInfo(page, buf) {
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const doc = await pdfjsLib.getDocument({ data: bytes }).promise;
    const out = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const p = await doc.getPage(i);
      const t = await p.getTextContent();
      const vp = p.getViewport({ scale: 1 });
      out.push({ text: t.items.map((x) => x.str).join(' '), w: Math.round(vp.width), h: Math.round(vp.height) });
    }
    return out;
  }, buf.toString('base64'));
}

// Rende la pagina e misura: percentuale di pixel scuri in alcune regioni e,
// con gray=true, baricentro e orientamento dei pixel grigio chiaro (filigrana).
async function analyze(page, buf, pageNo, options) {
  return page.evaluate(async ({ b64, n, regions, gray, threshold }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const doc = await pdfjsLib.getDocument({ data: bytes }).promise;
    const p = await doc.getPage(n);
    const vp = p.getViewport({ scale: 1 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await p.render({ canvasContext: ctx, viewport: vp }).promise;
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const px = (x, y) => {
      const o = (y * canvas.width + x) * 4;
      return [img.data[o], img.data[o + 1], img.data[o + 2]];
    };
    const result = { w: canvas.width, h: canvas.height, dark: [] };
    (regions || []).forEach((r) => {
      let dark = 0;
      let total = 0;
      for (let y = r.y; y < Math.min(r.y + r.h, canvas.height); y += 1) {
        for (let x = r.x; x < Math.min(r.x + r.w, canvas.width); x += 1) {
          const [a, b, c] = px(x, y);
          total += 1;
          if (a + b + c < threshold) dark += 1;
        }
      }
      result.dark.push(total ? dark / total : 0);
    });
    if (gray) {
      let n2 = 0; let sx = 0; let sy = 0;
      const pts = [];
      for (let y = Math.round(canvas.height * 0.2); y < Math.round(canvas.height * 0.8); y += 1) {
        for (let x = Math.round(canvas.width * 0.1); x < Math.round(canvas.width * 0.9); x += 1) {
          const [a, b, c] = px(x, y);
          if (Math.abs(a - b) < 6 && Math.abs(b - c) < 6 && a > 190 && a < 245) {
            n2 += 1; sx += x; sy += canvas.height - y; pts.push([x, canvas.height - y]);
          }
        }
      }
      if (n2 > 0) {
        const cx = sx / n2; const cy = sy / n2;
        let cov = 0;
        pts.forEach(([x, y]) => { cov += (x - cx) * (y - cy); });
        result.gray = { n: n2, cx, cy, cov: cov / n2, pageCx: canvas.width / 2, pageCy: canvas.height / 2 };
      } else {
        result.gray = { n: 0 };
      }
    }
    return result;
  }, { b64: buf.toString('base64'), n: pageNo, regions: options.regions, gray: options.gray, threshold: options.threshold || 150 });
}

async function downloadFrom(page, trigger) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), trigger()]);
  const file = path.join(os.tmpdir(), `pdfmaker-${Date.now()}-${Math.random().toString(36).slice(2)}-${download.suggestedFilename()}`);
  await download.saveAs(file);
  return { buffer: fs.readFileSync(file), name: download.suggestedFilename() };
}

/* ---------- avvio ---------- */

async function waitForServer() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`${BASE}api/health`);
      if (res.ok) return;
    } catch (err) { /* non ancora pronto */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server di prova non partito');
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfmaker-reg-'));
  const three = path.join(tmp, 'tre.pdf');
  const offset = path.join(tmp, 'offset.pdf');
  const big = path.join(tmp, 'grande.pdf');
  const png = path.join(tmp, 'immagine.png');
  const corrupt = path.join(tmp, 'rotto.pdf');
  await makeThree(three);
  await makeOffset(offset);
  await makeBig(big, 80);
  makePng(png, 600, 300);
  fs.writeFileSync(corrupt, 'questo non è un pdf');

  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH || undefined,
      args: ['--no-sandbox'],
    });

    async function open(extra) {
      const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 900 } });
      const page = await context.newPage();
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
      if (extra && extra.onRequest) page.on('request', extra.onRequest);
      await page.goto(BASE);
      return page;
    }
    async function load(page, files) {
      await page.setInputFiles('#pdfInput', files);
      await page.waitForSelector('.page-card');
      await page.waitForTimeout(700);
    }
    const exportNow = (page) => downloadFrom(page, () => page.click('#exportBtn'));

    /* 1 — rotazione con annotazioni */
    console.log('\nBUG 1 — ruotare una pagina con annotazioni');
    let page = await open();
    await load(page, three);
    await page.evaluate(() => {
      state.layout[0].annotations.push({ kind: 'text', text: 'Ciao', x: 100, y: 100, size: 18, color: '#111111', bold: true });
    });
    await page.evaluate(() => rotateEntry(0));
    await page.waitForTimeout(600);
    const rotated = await page.evaluate(() => state.layout[0].annotations[0]);
    check('posizione annotazione ancora numerica dopo la rotazione',
      Number.isFinite(rotated.x) && Number.isFinite(rotated.y), JSON.stringify(rotated));
    let out = await exportNow(page);
    let info = await pdfInfo(page, out.buffer);
    check('esportazione riuscita dopo la rotazione', info.length === 3);
    check('testo presente e pagina 1 ruotata (842x595)', info[0].text.includes('Ciao') && info[0].w === 842, `${info[0].w}x${info[0].h}`);
    check('nessun errore in console', page.errors.length === 0, page.errors.join(' | '));

    /* 2 — oscuramento vero */
    console.log('\nBUG 2 — "Oscura" elimina davvero il testo');
    page = await open();
    await load(page, three);
    await page.evaluate(() => {
      state.layout[2].annotations.push({ kind: 'redact', x: 60, y: 120, w: 480, h: 40 });
    });
    out = await exportNow(page);
    info = await pdfInfo(page, out.buffer);
    check('IBAN non più estraibile dalla pagina oscurata', !/IT60|IBAN|SEGRETO/.test(info[2].text), JSON.stringify(info[2].text));
    check('le altre pagine restano testo selezionabile', info[0].text.includes('Pagina 1') && info[1].text.includes('Pagina 2'));
    const redactMetrics = await analyze(page, out.buffer, 3, { regions: [{ x: 66, y: 126, w: 468, h: 28 }] });
    check('la casella è davvero nera sulla pagina', redactMetrics.dark[0] > 0.97, `nero ${(redactMetrics.dark[0] * 100).toFixed(0)}%`);

    /* 3 — € e caratteri speciali */
    console.log('\nBUG 3 — simbolo € e caratteri tipografici');
    page = await open();
    await load(page, three);
    await page.evaluate(() => {
      state.layout[0].annotations.push({ kind: 'text', text: 'Totale € 1.250\ttab “ok” – fine', x: 60, y: 300, size: 16, color: '#111111', bold: false });
    });
    out = await exportNow(page);
    info = await pdfInfo(page, out.buffer);
    check('€ conservato nel PDF', info[0].text.includes('€ 1.250'), info[0].text);
    check('virgolette e trattino conservati', info[0].text.includes('“ok” – fine'), info[0].text);
    check('tabulazione non blocca l\'esportazione', info.length === 3);

    /* 4 — pagine duplicate dopo azioni ravvicinate */
    console.log('\nBUG 4 — niente pagine duplicate');
    page = await open();
    await load(page, three);
    await page.evaluate(() => { renderAll(); renderAll(); setTool('redact'); setTool('select'); });
    await page.waitForTimeout(900);
    let cards = await page.evaluate(() => document.querySelectorAll('.page-card').length);
    check('3 pagine, non 6, dopo rendering ravvicinati', cards === 3, `carte: ${cards}`);
    await page.evaluate(() => { rotateEntry(1); rotateEntry(2); });
    await page.waitForTimeout(900);
    cards = await page.evaluate(() => document.querySelectorAll('.page-card').length);
    check('3 pagine anche dopo due rotazioni ravvicinate', cards === 3, `carte: ${cards}`);

    /* 5 — MediaBox con origine diversa da zero + tutte le rotazioni */
    console.log('\nBUG 5 — posizione degli elementi (MediaBox e rotazioni)');
    page = await open();
    await load(page, offset);
    const blackImage = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 4; c.height = 4;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 4, 4);
      return c.toDataURL('image/png');
    });
    await page.evaluate((img) => {
      state.layout[0].annotations.push({ kind: 'image', x: 0, y: 0, w: 50, h: 50, image: img });
    }, blackImage);
    out = await exportNow(page);
    let m = await analyze(page, out.buffer, 1, { regions: [{ x: 2, y: 2, w: 46, h: 46 }] });
    check('MediaBox con offset: elemento nell\'angolo in alto a sinistra', m.dark[0] > 0.95, `nero ${(m.dark[0] * 100).toFixed(0)}%`);
    for (const rot of [0, 90, 180, 270]) {
      page = await open();
      await load(page, three);
      await page.evaluate(({ img, r }) => {
        state.layout[0].rot = r;
        state.layout[0].annotations.push({ kind: 'image', x: 0, y: 0, w: 50, h: 50, image: img });
      }, { img: blackImage, r: rot });
      out = await exportNow(page);
      m = await analyze(page, out.buffer, 1, { regions: [{ x: 2, y: 2, w: 46, h: 46 }] });
      check(`pagina ruotata a ${rot}°: elemento in alto a sinistra`, m.dark[0] > 0.95, `nero ${(m.dark[0] * 100).toFixed(0)}%`);
    }

    /* 6 — nessun upload dei PDF */
    console.log('\nBUG 6 — i PDF non vengono inviati a nessun server');
    const posts = [];
    page = await open({ onRequest: (req) => { if (req.method() === 'POST') posts.push(req.url()); } });
    await load(page, three);
    await exportNow(page);
    await page.waitForTimeout(400);
    check('nessuna richiesta POST durante l\'esportazione', posts.length === 0, posts.join(', '));

    /* 7 — CSP e banner */
    console.log('\nBUG 7 — nessun errore CSP');
    page = await open();
    await page.waitForTimeout(500);
    check('nessun errore di Content Security Policy', !page.errors.some((e) => /Content Security Policy/.test(e)), page.errors.join(' | '));

    /* 8 — memoria con PDF lunghi */
    console.log('\nBUG 8 — PDF lunghi: rendering pigro');
    page = await open();
    await load(page, big);
    await page.waitForTimeout(800);
    const painted = () => page.evaluate(() => [...document.querySelectorAll('.page-thumb-wrap canvas')].filter((c) => c.width > 0).length);
    const initial = await painted();
    check('pagine disegnate subito: poche, non tutte e 80', initial > 0 && initial < 30, `disegnate: ${initial}`);
    await page.evaluate(() => { document.querySelector('.page-card:last-child').scrollIntoView(); });
    await page.waitForTimeout(1200);
    const lastPainted = await page.evaluate(() => document.querySelector('.page-card:last-child canvas').width > 0);
    const later = await painted();
    check('scorrendo in fondo l\'ultima pagina viene disegnata', lastPainted);
    check('le pagine lontane vengono liberate', later < 30, `disegnate: ${later}`);

    /* 9 — selezione, riordino, ridimensionamento */
    console.log('\nUso — selezione e ridimensionamento');
    page = await open();
    await load(page, three);
    await page.evaluate((img) => {
      state.layout[0].annotations.push({ kind: 'image', x: 100, y: 100, w: 120, h: 90, image: img });
      selectAnnotation(0, 0);
    }, blackImage);
    const draggable = await page.evaluate(() => document.querySelector('.page-card').draggable);
    check('dopo aver selezionato un elemento le pagine restano riordinabili', draggable === true);
    const handle = await page.locator('.resize-handle').first().boundingBox();
    await page.mouse.move(handle.x + 6, handle.y + 6);
    await page.mouse.down();
    await page.mouse.move(handle.x - 34, handle.y - 34, { steps: 5 });
    await page.mouse.up();
    const shrunk = await page.evaluate(() => state.layout[0].annotations[0].w);
    check('trascinando la maniglia verso l\'interno l\'elemento si rimpicciolisce', shrunk < 120, `w=${shrunk.toFixed(1)}`);
    await page.click('.page-card:nth-child(2) .page-overlay', { position: { x: 20, y: 20 } });
    const cleared = await page.evaluate(() => state.selectedAnnotation);
    check('cliccando su un punto vuoto la selezione si toglie', cleared === null);

    /* 10 — caricamento con file rotto */
    console.log('\nUso — un file rotto non blocca gli altri');
    page = await open();
    await page.setInputFiles('#pdfInput', [three, corrupt]);
    await page.waitForSelector('.page-card');
    await page.waitForTimeout(800);
    const loaded = await page.evaluate(() => ({
      pages: state.layout.length, files: state.files.length,
      gridVisible: !document.getElementById('pagesGrid').hidden,
      toast: document.getElementById('toast').textContent,
    }));
    check('il PDF valido è caricato e visibile', loaded.pages === 3 && loaded.files === 1 && loaded.gridVisible, JSON.stringify(loaded));
    check('segnalato il file non valido', /rotto\.pdf/.test(loaded.toast), loaded.toast);

    /* 11 — Dividi */
    console.log('\nNUOVO — Dividi');
    page = await open();
    await load(page, three);
    await page.click('#splitBtn');
    await page.fill('#splitEvery', '1');
    out = await downloadFrom(page, () => page.click('#splitConfirm'));
    let zip = parseZip(out.buffer);
    check('ZIP con 3 PDF (uno per pagina)', zip.names.length === 3, zip.names.join(', '));
    check('ZIP valido: CRC corretti e directory finale', zip.files.every((f) => f.crcOk) && zip.endOk);
    check('ogni file è un PDF di una pagina', (await Promise.all(zip.files.map(async (f) => (await pdfInfo(page, f.data)).length))).every((n) => n === 1));
    check('nome archivio e file', out.name === 'tre-parti.zip' && zip.names[0] === 'tre-parte-1.pdf', `${out.name} / ${zip.names[0]}`);
    await page.click('#splitBtn');
    await page.selectOption('#splitMode', 'ranges');
    await page.fill('#splitRanges', '1-2, 3');
    out = await downloadFrom(page, () => page.click('#splitConfirm'));
    zip = parseZip(out.buffer);
    const partInfo = await pdfInfo(page, zip.files[0].data);
    check('per intervalli "1-2, 3": 2 file, il primo di 2 pagine', zip.names.length === 2 && partInfo.length === 2);
    await page.click('#splitBtn');
    await page.selectOption('#splitMode', 'ranges');
    await page.fill('#splitRanges', '1-9');
    await page.click('#splitConfirm');
    await page.waitForTimeout(300);
    const splitError = await page.evaluate(() => document.getElementById('toast').textContent);
    check('intervallo fuori dalle pagine disponibili: errore chiaro', /fuori/.test(splitError), splitError);

    /* 12 — numeri di pagina */
    console.log('\nNUOVO — Numeri di pagina');
    page = await open();
    await load(page, three);
    await page.click('#numBtn');
    await page.selectOption('#numFormat', 'Pagina {n} di {N}');
    await page.click('#numConfirm');
    await page.waitForTimeout(700);
    const previews = await page.evaluate(() => document.querySelectorAll('.num-preview').length);
    check('anteprima del numero su ogni pagina', previews === 3, `anteprime: ${previews}`);
    out = await exportNow(page);
    info = await pdfInfo(page, out.buffer);
    check('"Pagina 1 di 3", "Pagina 2 di 3", "Pagina 3 di 3"', info.every((p, i) => p.text.includes(`Pagina ${i + 1} di 3`)), info.map((p) => p.text).join(' | '));
    // numero in basso al centro, anche su una pagina ruotata
    await page.evaluate(() => { state.layout[0].rot = 90; });
    out = await exportNow(page);
    m = await analyze(page, out.buffer, 1, {
      regions: [{ x: 300, y: 540, w: 240, h: 40 }, { x: 20, y: 540, w: 200, h: 40 }],
      threshold: 400,
    });
    check('pagina ruotata a 90°: numero in basso al centro e non altrove',
      m.dark[0] > 0.003 && m.dark[1] < 0.001, `centro ${(m.dark[0] * 100).toFixed(2)}%, angolo ${(m.dark[1] * 100).toFixed(2)}%`);

    /* 13 — filigrana */
    console.log('\nNUOVO — Filigrana');
    page = await open();
    await load(page, three);
    await page.click('#wmBtn');
    await page.fill('#wmText', 'RISERVATO');
    await page.click('#wmConfirm');
    await page.waitForTimeout(700);
    check('anteprima filigrana su ogni pagina', (await page.evaluate(() => document.querySelectorAll('.wm-preview').length)) === 3);
    out = await exportNow(page);
    info = await pdfInfo(page, out.buffer);
    check('testo "RISERVATO" su tutte le pagine', info.every((p) => p.text.includes('RISERVATO')));
    for (const n of [1, 2]) {
      m = await analyze(page, out.buffer, n, { gray: true });
      const g = m.gray;
      check(`pagina ${n}: filigrana centrata`, g.n > 500 && Math.abs(g.cx - g.pageCx) < 25 && Math.abs(g.cy - g.pageCy) < 25,
        `centro (${g.cx && g.cx.toFixed(0)},${g.cy && g.cy.toFixed(0)}) vs (${g.pageCx},${g.pageCy})`);
      check(`pagina ${n}: inclinata verso l'alto a destra`, g.cov > 0, `cov=${g.cov && g.cov.toFixed(0)}`);
    }
    await page.evaluate(() => { state.layout[0].rot = 90; });
    out = await exportNow(page);
    m = await analyze(page, out.buffer, 1, { gray: true });
    check('pagina ruotata a 90°: filigrana ancora centrata e diagonale',
      m.gray.n > 500 && Math.abs(m.gray.cx - m.gray.pageCx) < 25 && Math.abs(m.gray.cy - m.gray.pageCy) < 25 && m.gray.cov > 0,
      JSON.stringify(m.gray));

    /* 14 — immagini come pagine */
    console.log('\nNUOVO — Immagini come pagine');
    page = await open();
    await load(page, png);
    const imgState = await page.evaluate(() => ({ pages: state.layout.length, name: state.files[0].name }));
    check('un\'immagine PNG diventa una pagina', imgState.pages === 1 && /immagine\.pdf$/.test(imgState.name), JSON.stringify(imgState));
    out = await exportNow(page);
    info = await pdfInfo(page, out.buffer);
    check('pagina A4 orizzontale (842x595) per un\'immagine larga', info[0].w === 842 && info[0].h === 595, `${info[0].w}x${info[0].h}`);
    m = await analyze(page, out.buffer, 1, { regions: [{ x: 400, y: 280, w: 40, h: 40 }] });
    await page.close();

    /* 15 — modifica del testo già presente */
    console.log('\nNUOVO — Modifica del testo esistente');
    const clickText = async (pg, idx, ptX, ptY) => {
      const sc = await pg.evaluate((i) => Number(document.querySelector(`.page-card[data-index="${i}"] .page-overlay`).dataset.scale), idx);
      await pg.locator(`.page-card[data-index="${idx}"] .page-overlay`).click({ position: { x: ptX * sc, y: ptY * sc } });
    };
    page = await open();
    await load(page, three);
    await page.click('[data-tool="edit"]');
    await clickText(page, 0, 100, 64); // sulla riga "Pagina 1 normale"
    await page.waitForSelector('#textModal:not([hidden])');
    const prefill = await page.evaluate(() => ({
      text: document.getElementById('textValue').value,
      size: document.getElementById('textSize').value,
      title: document.getElementById('textTitle').textContent,
      removeShown: !document.getElementById('textRemoveRow').hidden,
    }));
    check('cliccando sul testo si apre l\'editor con il testo originale', prefill.text === 'Pagina 1 normale' && prefill.removeShown, JSON.stringify(prefill));
    check('dimensione letta dal PDF (24)', Number(prefill.size) === 24, prefill.size);
    await page.fill('#textValue', 'Pagina 1 MODIFICATA');
    await page.click('#textConfirm');
    const annKinds = await page.evaluate(() => state.layout[0].annotations.map((a) => a.kind));
    check('creati riquadro di copertura e nuovo testo', annKinds.join() === 'cover,text', annKinds.join());
    out = await exportNow(page);
    info = await pdfInfo(page, out.buffer);
    check('testo nuovo presente', /MODIFICATA/.test(info[0].text), info[0].text);
    check('testo originale eliminato davvero dal file', !/normale/.test(info[0].text), info[0].text);
    check('le altre pagine restano con il testo selezionabile', /SEGRETO/.test(info[2].text), info[2].text);
    await page.close();

    page = await open();
    await load(page, three);
    await page.click('[data-tool="edit"]');
    await clickText(page, 0, 100, 64);
    await page.waitForSelector('#textModal:not([hidden])');
    await page.fill('#textValue', 'X');
    await page.uncheck('#textRemoveOrig');
    await page.click('#textConfirm');
    out = await exportNow(page);
    info = await pdfInfo(page, out.buffer);
    check('senza "elimina": pagina non appiattita, testo selezionabile', /SEGRETO/.test(info[2].text) && /X/.test(info[0].text));
    m = await analyze(page, out.buffer, 1, { regions: [{ x: 110, y: 50, w: 130, h: 30 }, { x: 72, y: 50, w: 14, h: 30 }] });
    check('il vecchio testo è coperto dal riquadro', m.dark[0] < 0.005, `scuro ${(m.dark[0] * 100).toFixed(1)}%`);
    check('il nuovo testo ("X") è visibile al suo posto', m.dark[1] > 0.02, `scuro ${(m.dark[1] * 100).toFixed(1)}%`);
    await page.close();

    page = await open();
    await load(page, three);
    await page.click('[data-tool="edit"]');
    await clickText(page, 0, 400, 400); // area vuota
    await page.waitForTimeout(400);
    const blank = await page.evaluate(() => ({
      modal: !document.getElementById('textModal').hidden,
      toast: (document.querySelector('.toast') || {}).textContent || '',
    }));
    check('clic su area vuota: nessun editor e messaggio chiaro', !blank.modal && /testo modificabile/.test(blank.toast), JSON.stringify(blank));
    await page.close();

    /* 16 — nome del file scaricato */
    console.log('\nUso — nome del file');
    page = await open();
    await load(page, three);
    out = await exportNow(page);
    check('nome = originale + "-modificato.pdf"', out.name === 'tre-modificato.pdf', out.name);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }

  console.log(`\nRISULTATO: ${passed} pass, ${failed} fail`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('TEST FALLITO:', err);
  process.exit(1);
});
