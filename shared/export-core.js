(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PDFMakerCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Caratteri oltre Latin-1 che il set WinAnsi dei font standard PDF sa scrivere
  // (€, virgolette tipografiche, trattini lunghi, puntini di sospensione, ecc.).
  const WINANSI_EXTRA = new Set([
    0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160,
    0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
    0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
  ]);

  const PAGE_NUMBER_POSITIONS = [
    'bottom-center', 'bottom-right', 'bottom-left', 'top-center', 'top-right', 'top-left',
  ];

  function normalizeRotation(rot) {
    return ((Math.round((rot || 0) / 90) * 90 % 360) + 360) % 360;
  }

  function isWinAnsi(cp) {
    return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WINANSI_EXTRA.has(cp);
  }

  // Tiene tutto quello che il PDF sa scrivere; il resto diventa "?".
  // Tab -> 4 spazi; spazio non separabile -> spazio; caratteri di controllo rimossi.
  function sanitizeText(text) {
    const normalized = String(text === undefined || text === null ? '' : text)
      .replace(/\r\n?/g, '\n')
      .replace(/\t/g, '    ');
    let out = '';
    for (const ch of normalized) {
      if (ch === '\n') {
        out += ch;
        continue;
      }
      const cp = ch.codePointAt(0);
      if (cp === 0xa0) {
        out += ' ';
      } else if (cp === 0xad) {
        continue;
      } else {
        out += isWinAnsi(cp) ? ch : '?';
      }
    }
    return out;
  }

  function parseColor(value, rgb) {
    const named = {
      nero: rgb(0, 0, 0),
      bianco: rgb(1, 1, 1),
      rosso: rgb(0.86, 0.11, 0.15),
      verde: rgb(0.13, 0.55, 0.13),
      blu: rgb(0.1, 0.22, 0.75),
    };
    if (value && named[value]) return named[value];
    if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) {
      const n = parseInt(value.slice(1), 16);
      return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
    }
    return named.nero;
  }

  // Area visibile della pagina: CropBox ∩ MediaBox, come fa il visualizzatore.
  // Le coordinate dell'utente sono relative a questa area, non all'origine (0,0).
  function viewBox(page) {
    const mb = page.getMediaBox();
    let cb = mb;
    try {
      cb = page.getCropBox();
    } catch (err) {
      cb = mb;
    }
    const x0 = Math.max(mb.x, cb.x);
    const y0 = Math.max(mb.y, cb.y);
    const x1 = Math.min(mb.x + mb.width, cb.x + cb.width);
    const y1 = Math.min(mb.y + mb.height, cb.y + cb.height);
    if (x1 - x0 < 1 || y1 - y0 < 1) {
      return { x: mb.x, y: mb.y, width: mb.width, height: mb.height };
    }
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }

  // Da coordinate "a schermo" (origine in alto a sinistra della pagina ruotata)
  // a coordinate native del PDF (origine in basso a sinistra, pagina non ruotata).
  function toRawPoint(display, rawW, rawH, rotation, origin) {
    const rot = normalizeRotation(rotation);
    let pt;
    switch (rot) {
      case 90:
        pt = { x: display.y, y: display.x };
        break;
      case 180:
        pt = { x: rawW - display.x, y: display.y };
        break;
      case 270:
        pt = { x: rawW - display.y, y: rawH - display.x };
        break;
      default:
        pt = { x: display.x, y: rawH - display.y };
    }
    if (origin) {
      pt.x += origin.x || 0;
      pt.y += origin.y || 0;
    }
    return pt;
  }

  function dataUrlToBytes(dataUrl) {
    const base64 = String(dataUrl).split(',').pop() || '';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function formatPageNumber(format, n, total) {
    return String(format || '{n}').replace(/\{n\}/g, String(n)).replace(/\{N\}/g, String(total));
  }

  async function buildPdf(pdfLib, spec, fileBuffers) {
    const { PDFDocument, StandardFonts, degrees, rgb } = pdfLib;
    const pages = Array.isArray(spec.pages) ? spec.pages : [];
    const annotations = Array.isArray(spec.annotations) ? spec.annotations : [];

    if (pages.length === 0) {
      throw new Error('Nessuna pagina selezionata');
    }
    const needsSource = pages.some((entry) => !entry.flatten);
    if (needsSource && (!fileBuffers || fileBuffers.length === 0)) {
      throw new Error('Nessun PDF caricato');
    }

    const docs = [];
    for (const buffer of fileBuffers || []) {
      docs.push(await PDFDocument.load(buffer, { ignoreEncryption: true }));
    }

    const out = await PDFDocument.create();
    out.setTitle('PDFMaker');

    const imageCache = new Map();
    async function embedImage(dataUrl) {
      if (imageCache.has(dataUrl)) return imageCache.get(dataUrl);
      const bytes = dataUrlToBytes(dataUrl);
      const img = String(dataUrl).indexOf('data:image/png') === 0
        ? await out.embedPng(bytes)
        : await out.embedJpg(bytes);
      imageCache.set(dataUrl, img);
      return img;
    }

    // Una voce per pagina di uscita: la pagina, la rotazione di visualizzazione
    // e l'area visibile (con la sua origine) in cui vivono le coordinate.
    const outPages = [];
    for (const entry of pages) {
      if (entry.flatten) {
        // Pagina "appiattita" (oscuramento): il contenuto originale è sostituito
        // da un'immagine, quindi il testo coperto non esiste più nel file.
        const f = entry.flatten;
        const width = Number(f.width);
        const height = Number(f.height);
        if (!(width > 0) || !(height > 0)) throw new Error('Pagina appiattita non valida');
        const page = out.addPage([width, height]);
        const img = await embedImage(f.image);
        page.drawImage(img, { x: 0, y: 0, width, height });
        outPages.push({ page, rotation: 0, box: { x: 0, y: 0, width, height }, flat: true });
        continue;
      }

      const src = docs[entry.file];
      if (!src || entry.page == null || entry.page < 0 || entry.page >= src.getPageCount()) {
        throw new Error('Riferimento pagina non valido');
      }
      const [copiedPage] = await out.copyPages(src, [entry.page]);
      const rotation = normalizeRotation(entry.rotation);
      copiedPage.setRotation(degrees(rotation));
      out.addPage(copiedPage);
      outPages.push({ page: copiedPage, rotation, box: viewBox(copiedPage), flat: false });
    }

    const fonts = {
      regular: await out.embedFont(StandardFonts.Helvetica),
      bold: await out.embedFont(StandardFonts.HelveticaBold),
    };

    function displaySize(info) {
      const swap = info.rotation === 90 || info.rotation === 270;
      return {
        w: swap ? info.box.height : info.box.width,
        h: swap ? info.box.width : info.box.height,
      };
    }

    // Scrive una riga di testo con la base all'indirizzo (x, baselineY) dello
    // spazio di visualizzazione; extraAngle è la rotazione visiva in senso antiorario.
    function drawDisplayText(info, text, options) {
      const pt = toRawPoint(
        { x: options.x, y: options.baselineY },
        info.box.width,
        info.box.height,
        info.rotation,
        info.box
      );
      info.page.drawText(text, {
        x: pt.x,
        y: pt.y,
        size: options.size,
        font: options.font,
        color: options.color,
        opacity: options.opacity,
        rotate: degrees(info.rotation + (options.extraAngle || 0)),
      });
    }

    for (const annotation of annotations) {
      const info = outPages[annotation.page];
      if (!info) continue;
      const { rotation, box } = info;
      const W = box.width;
      const H = box.height;

      if (annotation.kind === 'text') {
        const size = Math.min(200, Math.max(4, Number(annotation.size) || 16));
        const color = parseColor(annotation.color, rgb);
        const lines = sanitizeText(annotation.text).split('\n');
        lines.forEach((line, i) => {
          if (!line) return;
          drawDisplayText(info, line, {
            x: annotation.x,
            baselineY: annotation.y + size * 0.85 + i * size * 1.25,
            size,
            font: annotation.bold ? fonts.bold : fonts.regular,
            color,
          });
        });
      } else if (annotation.kind === 'cover') {
        if (info.flat) continue; // già impresso nell'immagine della pagina
        const c1 = toRawPoint({ x: annotation.x, y: annotation.y }, W, H, rotation, box);
        const c2 = toRawPoint(
          { x: annotation.x + Number(annotation.w || 0), y: annotation.y + Number(annotation.h || 0) },
          W,
          H,
          rotation,
          box
        );
        info.page.drawRectangle({
          x: Math.min(c1.x, c2.x),
          y: Math.min(c1.y, c2.y),
          width: Math.abs(c2.x - c1.x),
          height: Math.abs(c2.y - c1.y),
          color: parseColor(annotation.color || '#ffffff', rgb),
        });
      } else if (annotation.kind === 'redact') {
        if (info.flat) continue; // già impresso nell'immagine della pagina
        throw new Error('Oscuramento sicuro non disponibile: la pagina deve essere appiattita');
      } else if (annotation.kind === 'image' && annotation.image) {
        const img = await embedImage(annotation.image);
        const c1 = toRawPoint({ x: annotation.x, y: annotation.y }, W, H, rotation, box);
        const c2 = toRawPoint(
          { x: annotation.x + Number(annotation.w || 0), y: annotation.y + Number(annotation.h || 0) },
          W,
          H,
          rotation,
          box
        );
        const x0 = Math.min(c1.x, c2.x);
        const x1 = Math.max(c1.x, c2.x);
        const y0 = Math.min(c1.y, c2.y);
        const y1 = Math.max(c1.y, c2.y);

        let anchor;
        let drawW;
        let drawH;
        if (rotation === 90) {
          anchor = { x: x1, y: y0 };
          drawW = y1 - y0;
          drawH = x1 - x0;
        } else if (rotation === 180) {
          anchor = { x: x1, y: y1 };
          drawW = x1 - x0;
          drawH = y1 - y0;
        } else if (rotation === 270) {
          anchor = { x: x0, y: y1 };
          drawW = y1 - y0;
          drawH = x1 - x0;
        } else {
          anchor = { x: x0, y: y0 };
          drawW = x1 - x0;
          drawH = y1 - y0;
        }

        info.page.drawImage(img, {
          x: anchor.x,
          y: anchor.y,
          width: drawW,
          height: drawH,
          rotate: degrees(rotation),
        });
      }
    }

    // Filigrana: testo diagonale centrato, sopra il contenuto.
    const wm = spec.watermark;
    if (wm && typeof wm.text === 'string' && wm.text.trim()) {
      const text = sanitizeText(wm.text).replace(/\n/g, ' ');
      const size = Math.min(300, Math.max(8, Number(wm.size) || 60));
      const angle = Number.isFinite(Number(wm.angle)) ? Number(wm.angle) : 45;
      const opacity = Math.min(1, Math.max(0.02, Number(wm.opacity) || 0.2));
      const color = parseColor(wm.color || '#888888', rgb);
      const font = fonts.bold;
      const textW = font.widthOfTextAtSize(text, size);
      const rad = (angle * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const halfH = size * 0.3; // metà altezza ottica delle maiuscole
      for (const info of outPages) {
        const d = displaySize(info);
        // origine del testo (in basso a sinistra) tale che il centro cada al centro pagina
        const startX = d.w / 2 - (textW / 2) * cos + halfH * sin;
        const startYUp = d.h / 2 - (textW / 2) * sin - halfH * cos;
        drawDisplayText(info, text, {
          x: startX,
          baselineY: d.h - startYUp,
          size,
          font,
          color,
          opacity,
          extraAngle: angle,
        });
      }
    }

    // Numeri di pagina.
    const pn = spec.pageNumbers;
    if (pn && typeof pn === 'object') {
      const size = Math.min(48, Math.max(6, Number(pn.size) || 10));
      const margin = Math.min(120, Math.max(8, Number(pn.margin) || 28));
      const start = Number.isFinite(Number(pn.start)) ? Math.round(Number(pn.start)) : 1;
      const position = PAGE_NUMBER_POSITIONS.indexOf(pn.position) >= 0 ? pn.position : 'bottom-center';
      const color = parseColor(pn.color || '#333333', rgb);
      const font = fonts.regular;
      const total = outPages.length;
      outPages.forEach((info, i) => {
        const text = sanitizeText(formatPageNumber(pn.format, start + i, start + total - 1));
        if (!text) return;
        const d = displaySize(info);
        const textW = font.widthOfTextAtSize(text, size);
        const [vertical, horizontal] = position.split('-');
        let x;
        if (horizontal === 'left') x = margin;
        else if (horizontal === 'right') x = d.w - margin - textW;
        else x = (d.w - textW) / 2;
        const baselineY = vertical === 'top' ? margin + size * 0.8 : d.h - margin;
        drawDisplayText(info, text, { x, baselineY, size, font, color });
      });
    }

    return await out.save();
  }

  return {
    buildPdf,
    normalizeRotation,
    sanitizeText,
    parseColor,
    toRawPoint,
    viewBox,
    dataUrlToBytes,
    formatPageNumber,
    PAGE_NUMBER_POSITIONS,
  };
});
