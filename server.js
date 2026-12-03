'use strict';

const express = require('express');
const multer = require('multer');
const path = require('path');
const pdfLib = require('pdf-lib');
const core = require('./shared/export-core');

const MAX_FILES = 20;
const MAX_PAGES = 2000;
const MAX_ANNOTATIONS = 1000;
const MAX_TEXT_LENGTH = 5000;
const MAX_IMAGE_DATA_LENGTH = 8 * 1024 * 1024;
const MAX_FLATTEN_DATA_LENGTH = 40 * 1024 * 1024;
const IMAGE_TYPES = ['data:image/png;base64,', 'data:image/jpeg;base64,'];
const PUBLIC_DIRS = ['css', 'js', 'shared', 'vendor'];

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
};

class ValidationError extends Error {}

function expectInt(value, field, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n)) {
    throw new ValidationError(`Campo ${field} non valido`);
  }
  return expectNumber(n, field, min, max);
}

function expectNumber(value, field, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new ValidationError(`Campo ${field} non valido`);
  }
  if (n < min) {
    throw new ValidationError(`Campo ${field} sotto il minimo`);
  }
  if (n > max) {
    throw new ValidationError(`Campo ${field} oltre il massimo`);
  }
  return n;
}

function validateSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new ValidationError('Spec non valida');
  }
  if (!Array.isArray(spec.pages)) {
    throw new ValidationError('Campo pages mancante o non valido');
  }
  if (spec.pages.length === 0) {
    throw new ValidationError('Nessuna pagina selezionata');
  }
  if (spec.pages.length > MAX_PAGES) {
    throw new ValidationError('Troppe pagine richieste');
  }

  spec.pages.forEach((entry, i) => {
    if (!entry || typeof entry !== 'object') {
      throw new ValidationError(`Pagina ${i} non valida`);
    }
    expectInt(entry.file, `pages[${i}].file`, 0, 1000);
    expectInt(entry.page, `pages[${i}].page`, 0, 100000);
    expectInt(entry.rotation, `pages[${i}].rotation`, 0, 359);
    if (entry.flatten !== undefined) {
      const f = entry.flatten;
      if (!f || typeof f !== 'object') {
        throw new ValidationError(`pages[${i}].flatten non valido`);
      }
      expectNumber(f.width, `pages[${i}].flatten.width`, 1, 14400);
      expectNumber(f.height, `pages[${i}].flatten.height`, 1, 14400);
      if (typeof f.image !== 'string' || f.image.length > MAX_FLATTEN_DATA_LENGTH
        || !IMAGE_TYPES.some((prefix) => f.image.indexOf(prefix) === 0)) {
        throw new ValidationError(`pages[${i}].flatten.image non valida`);
      }
    }
  });

  if (spec.watermark !== undefined) {
    const wm = spec.watermark;
    if (!wm || typeof wm !== 'object' || typeof wm.text !== 'string' || wm.text.length > 200) {
      throw new ValidationError('Filigrana non valida');
    }
    if (wm.size !== undefined) expectNumber(wm.size, 'watermark.size', 8, 300);
    if (wm.opacity !== undefined) expectNumber(wm.opacity, 'watermark.opacity', 0, 1);
    if (wm.angle !== undefined) expectNumber(wm.angle, 'watermark.angle', -360, 360);
  }
  if (spec.pageNumbers !== undefined) {
    const pn = spec.pageNumbers;
    if (!pn || typeof pn !== 'object') {
      throw new ValidationError('Numeri di pagina non validi');
    }
    if (pn.size !== undefined) expectNumber(pn.size, 'pageNumbers.size', 6, 48);
    if (pn.start !== undefined) expectNumber(pn.start, 'pageNumbers.start', -9999, 99999);
    if (pn.format !== undefined && (typeof pn.format !== 'string' || pn.format.length > 100)) {
      throw new ValidationError('Formato dei numeri di pagina non valido');
    }
  }

  if (spec.annotations === undefined) {
    spec.annotations = [];
  }
  if (!Array.isArray(spec.annotations)) {
    throw new ValidationError('Campo annotations non valido');
  }
  if (spec.annotations.length > MAX_ANNOTATIONS) {
    throw new ValidationError('Troppe annotazioni');
  }

  spec.annotations.forEach((annotation, i) => {
    if (!annotation || typeof annotation !== 'object') {
      throw new ValidationError(`Annotazione ${i} non valida`);
    }
    expectInt(annotation.page, `annotations[${i}].page`, 0, spec.pages.length - 1);

    if (annotation.kind === 'text') {
      expectNumber(annotation.size, `annotations[${i}].size`, 4, 200);
      expectNumber(annotation.x, `annotations[${i}].x`, 0, 100000);
      expectNumber(annotation.y, `annotations[${i}].y`, 0, 100000);
      if (typeof annotation.text !== 'string' || annotation.text.length === 0) {
        throw new ValidationError(`Annotazione ${i}: testo mancante`);
      }
      if (annotation.text.length > MAX_TEXT_LENGTH) {
        throw new ValidationError(`Annotazione ${i}: testo troppo lungo (max ${MAX_TEXT_LENGTH} caratteri)`);
      }
      if (typeof annotation.color !== 'undefined' && typeof annotation.color !== 'string') {
        throw new ValidationError(`Annotazione ${i}: colore non valido`);
      }
    } else if (annotation.kind === 'cover') {
      if (annotation.remove && !spec.pages[annotation.page].flatten) {
        throw new ValidationError(
          `Annotazione ${i}: eliminare il testo originale richiede la pagina appiattita (pages[].flatten)`
        );
      }
      expectNumber(annotation.x, `annotations[${i}].x`, 0, 100000);
      expectNumber(annotation.y, `annotations[${i}].y`, 0, 100000);
      expectNumber(annotation.w, `annotations[${i}].w`, 1, 5000);
      expectNumber(annotation.h, `annotations[${i}].h`, 1, 5000);
      if (typeof annotation.color !== 'undefined' && typeof annotation.color !== 'string') {
        throw new ValidationError(`Annotazione ${i}: colore non valido`);
      }
    } else if (annotation.kind === 'redact') {
      // Una casella nera sopra il testo non lo elimina: l'oscuramento è accettato
      // solo se la pagina arriva già appiattita (immagine con le caselle impresse).
      if (!spec.pages[annotation.page].flatten) {
        throw new ValidationError(
          `Annotazione ${i}: l'oscuramento richiede la pagina appiattita (pages[].flatten); `
          + 'senza, il testo sotto resterebbe leggibile'
        );
      }
      expectNumber(annotation.x, `annotations[${i}].x`, 0, 100000);
      expectNumber(annotation.y, `annotations[${i}].y`, 0, 100000);
      expectNumber(annotation.w, `annotations[${i}].w`, 1, 5000);
      expectNumber(annotation.h, `annotations[${i}].h`, 1, 5000);
    } else if (annotation.kind === 'image') {
      expectNumber(annotation.x, `annotations[${i}].x`, 0, 100000);
      expectNumber(annotation.y, `annotations[${i}].y`, 0, 100000);
      expectNumber(annotation.w, `annotations[${i}].w`, 1, 5000);
      expectNumber(annotation.h, `annotations[${i}].h`, 1, 5000);
      if (typeof annotation.image !== 'string') {
        throw new ValidationError(`Annotazione ${i}: immagine mancante`);
      }
      if (annotation.image.length > MAX_IMAGE_DATA_LENGTH) {
        throw new ValidationError(`Annotazione ${i}: immagine troppo grande`);
      }
      if (!IMAGE_TYPES.some((prefix) => annotation.image.indexOf(prefix) === 0)) {
        throw new ValidationError(`Annotazione ${i}: formato immagine non supportato (PNG o JPEG)`);
      }
    } else {
      throw new ValidationError(`Annotazione ${i}: tipo non valido`);
    }
  });

  return spec;
}

const app = express();
Object.entries(SECURITY_HEADERS).forEach(([header, value]) => {
  app.use((req, res, next) => {
    res.setHeader(header, value);
    next();
  });
});
app.use(express.json({ limit: '30mb' }));
// Pubblica solo l'interfaccia, non server.js, package.json, script di test o node_modules.
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/index.html', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
PUBLIC_DIRS.forEach((dir) => {
  app.use(`/${dir}`, express.static(path.join(__dirname, dir)));
});

const upload = multer({
  storage: multer.memoryStorage(),
  // fieldSize: il campo "spec" può contenere immagini in base64 (default 1 MB: troppo poco)
  limits: { fileSize: 30 * 1024 * 1024, files: MAX_FILES, fieldSize: 60 * 1024 * 1024 },
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

app.post('/api/export', upload.array('files'), async (req, res) => {
  try {
    let spec;
    try {
      spec = JSON.parse(req.body.spec || '{}');
    } catch (err) {
      throw new ValidationError('Spec JSON non leggibile');
    }
    validateSpec(spec);

    const bytes = await core.buildPdf(pdfLib, spec, req.files.map((f) => f.buffer));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="pdfmaker.pdf"');
    res.send(Buffer.from(bytes));
  } catch (err) {
    if (err instanceof ValidationError) {
      res.status(400).json({ error: err.message });
    } else {
      console.error('[export] errore:', err.message);
      res.status(500).json({ error: 'Elaborazione PDF non riuscita' });
    }
  }
});

// Errori di upload (file troppo grande, troppi file...): risposta chiara invece di una pagina HTML.
app.use((err, req, res, next) => {
  if (err && err.name === 'MulterError') {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    res.status(status).json({ error: `Upload non valido: ${err.message}` });
    return;
  }
  next(err);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`PDFMaker in ascolto su http://localhost:${PORT}`);
});
