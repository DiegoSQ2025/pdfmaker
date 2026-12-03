(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PDFMakerZip = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Archivio ZIP "store" (senza compressione): i PDF sono già compressi.

  const CRC_TABLE = (function () {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function dosDateTime(date) {
    const year = Math.max(1980, date.getFullYear());
    return {
      time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
      date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    };
  }

  // files: [{ name: string, data: Uint8Array }] -> Uint8Array
  function createZip(files) {
    const encoder = new TextEncoder();
    const stamp = dosDateTime(new Date());
    const chunks = [];
    const central = [];
    let offset = 0;

    files.forEach((file) => {
      const name = encoder.encode(file.name);
      const data = file.data;
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // nomi in UTF-8
      local.setUint16(8, 0, true); // nessuna compressione
      local.setUint16(10, stamp.time, true);
      local.setUint16(12, stamp.date, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);
      chunks.push(new Uint8Array(local.buffer), name, data);

      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      entry.setUint16(6, 20, true);
      entry.setUint16(8, 0x0800, true);
      entry.setUint16(10, 0, true);
      entry.setUint16(12, stamp.time, true);
      entry.setUint16(14, stamp.date, true);
      entry.setUint32(16, crc, true);
      entry.setUint32(20, data.length, true);
      entry.setUint32(24, data.length, true);
      entry.setUint16(28, name.length, true);
      entry.setUint32(42, offset, true);
      central.push(new Uint8Array(entry.buffer), name);

      offset += 30 + name.length + data.length;
    });

    const centralSize = central.reduce((sum, part) => sum + part.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);

    const parts = chunks.concat(central, [new Uint8Array(end.buffer)]);
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const zip = new Uint8Array(total);
    let pos = 0;
    parts.forEach((part) => {
      zip.set(part, pos);
      pos += part.length;
    });
    return zip;
  }

  // "1-3, 5, 7-9" -> [[0,1,2],[4],[6,7,8]] (indici da 0). Lancia Error se non valido.
  function parseRanges(text, pageCount) {
    const parts = String(text || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) throw new Error('Scrivi almeno un intervallo, per esempio 1-3, 5');
    return parts.map((part) => {
      const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
      if (!match) throw new Error(`Intervallo non valido: "${part}"`);
      const from = Number(match[1]);
      const to = match[2] === undefined ? from : Number(match[2]);
      if (from < 1 || to < from || to > pageCount) {
        throw new Error(`Intervallo "${part}" fuori dalle ${pageCount} pagine disponibili`);
      }
      const pages = [];
      for (let p = from; p <= to; p += 1) pages.push(p - 1);
      return pages;
    });
  }

  // Ogni N pagine -> gruppi di indici
  function chunkEvery(n, pageCount) {
    const size = Math.max(1, Math.floor(Number(n) || 1));
    const groups = [];
    for (let start = 0; start < pageCount; start += size) {
      const group = [];
      for (let p = start; p < Math.min(start + size, pageCount); p += 1) group.push(p);
      groups.push(group);
    }
    return groups;
  }

  return { createZip, crc32, parseRanges, chunkEvery };
});
