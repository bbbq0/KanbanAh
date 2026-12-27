// Minimal read-only SQLite reader: ordinary (rowid) tables, overflow pages,
// UTF-8/UTF-16 text, and an optional write-ahead log. Runs entirely on-device.
// Format reference: https://www.sqlite.org/fileformat2.html

export class SqliteFile {
  constructor(buffer, walBuffer = null) {
    this.bytes = new Uint8Array(buffer);
    const magic = new TextDecoder().decode(this.bytes.subarray(0, 16));
    if (magic !== 'SQLite format 3\0') throw new Error('This is not a SQLite database file.');
    const dv = new DataView(buffer);
    const size = dv.getUint16(16);
    this.pageSize = size === 1 ? 65536 : size;
    if (this.pageSize < 512 || (this.pageSize & (this.pageSize - 1))) throw new Error('The database header is damaged.');
    this.wal = walBuffer?.byteLength ? readWal(walBuffer, this.pageSize) : new Map();
    // The write-ahead log may hold a newer page 1 than the main file.
    const p1 = this.page(1);
    this.usable = this.pageSize - p1[20];
    this.decoder = new TextDecoder({ 2: 'utf-16le', 3: 'utf-16be' }[view(p1).getUint32(56)] ?? 'utf-8');
    this.schema = new Map();
    for (const { values: [type, name, , root, sql] } of this.scan(1)) {
      if (type === 'table') this.schema.set(String(name).toLowerCase(), { root, sql });
    }
  }

  page(n) {
    const w = this.wal.get(n);
    if (w) return w;
    const start = (n - 1) * this.pageSize;
    if (n < 1 || start + this.pageSize > this.bytes.length) throw new Error('The database file is truncated or damaged.');
    return this.bytes.subarray(start, start + this.pageSize);
  }

  has(table) { return this.schema.has(table.toLowerCase()); }

  /** All rows as objects keyed by lower-case column name. */
  rows(table) {
    const t = this.schema.get(table.toLowerCase());
    if (!t) return [];
    if (/\)\s*(strict\s*,\s*)?without\s+rowid/i.test(t.sql)) throw new Error(`Table ${table} uses an unsupported layout.`);
    const cols = parseColumns(t.sql);
    return this.scan(t.root).map(({ rowid, values }) => {
      const row = {};
      // A NULL in an INTEGER PRIMARY KEY column means "same as the row id".
      cols.forEach((c, i) => { row[c.name] = c.rowid ? rowid : values[i] ?? null; });
      return row;
    });
  }

  scan(root) {
    const out = [], seen = new Set(), stack = [root];
    while (stack.length) {
      const n = stack.pop();
      if (seen.has(n)) throw new Error('The database file is damaged (page loop).');
      seen.add(n);
      const pg = this.page(n), dv = view(pg), h = n === 1 ? 100 : 0;
      const type = pg[h], cells = dv.getUint16(h + 3);
      if (type === 0x05) {
        const kids = [];
        for (let i = 0; i < cells; i++) kids.push(dv.getUint32(dv.getUint16(h + 12 + i * 2)));
        kids.push(dv.getUint32(h + 8));
        stack.push(...kids.reverse());
      } else if (type === 0x0d) {
        for (let i = 0; i < cells; i++) out.push(this.cell(pg, dv.getUint16(h + 8 + i * 2)));
      } else {
        throw new Error('The database file is damaged (unexpected page type).');
      }
    }
    return out;
  }

  cell(pg, at) {
    let size, rowid;
    [size, at] = varint(pg, at);
    [rowid, at] = varint(pg, at);
    const U = this.usable, max = U - 35;
    if (size <= max) return { rowid, values: this.record(pg.subarray(at, at + size)) };

    const min = Math.floor((U - 12) * 32 / 255) - 23;
    const k = min + (size - min) % (U - 4);
    const local = k <= max ? k : min;
    if (size > this.pageSize * (this.bytes.length / this.pageSize + this.wal.size)) throw new Error('The database file is damaged.');
    const payload = new Uint8Array(size);
    payload.set(pg.subarray(at, at + local));
    let filled = local, next = view(pg).getUint32(at + local);
    while (filled < size) {
      const ov = this.page(next), n = Math.min(U - 4, size - filled);
      payload.set(ov.subarray(4, 4 + n), filled);
      filled += n;
      next = view(ov).getUint32(0);
    }
    return { rowid, values: this.record(payload) };
  }

  record(p) {
    const dv = view(p), values = [];
    let [headerSize, h] = varint(p, 0), at = headerSize;
    while (h < headerSize) {
      let t;
      [t, h] = varint(p, h);
      const len = t >= 12 ? (t - (t % 2 ? 13 : 12)) / 2 : [0, 1, 2, 3, 4, 6, 8, 8, 0, 0][t];
      if (len === undefined || at + len > p.length) throw new Error('The database file is damaged (bad record).');
      if (t === 0) values.push(null);
      else if (t === 7) values.push(dv.getFloat64(at));
      else if (t === 8 || t === 9) values.push(t - 8);
      else if (t < 7) {
        let n = dv.getInt8(at);
        for (let i = 1; i < len; i++) n = n * 256 + p[at + i];
        values.push(n);
      } else values.push(t % 2 ? this.decoder.decode(p.subarray(at, at + len)) : p.slice(at, at + len));
      at += len;
    }
    return values;
  }
}

const view = u8 => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

function varint(b, at) {
  let n = 0;
  for (let i = 0; i < 8; i++) {
    const c = b[at++];
    if (c === undefined) throw new Error('The database file is damaged.');
    n = n * 128 + (c & 127);
    if (c < 128) return [n, at];
  }
  return [n * 256 + b[at++], at];
}

/** Column names from a CREATE TABLE statement, in storage order. */
export function parseColumns(sql) {
  const src = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const parts = [];
  let depth = 0, quote = '', cur = '';
  for (const ch of src.slice(src.indexOf('('))) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '[') quote = ']';
    else if (ch === '(') { if (depth++ === 0) continue; }
    else if (ch === ')') { if (--depth === 0) break; }
    else if (ch === ',' && depth === 1) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);

  const cols = [];
  let pk = null;
  for (const raw of parts) {
    const s = raw.trim();
    const key = s.match(/^(?:constraint\s+\S+\s+)?primary\s+key\s*\(\s*["'`[]?([^"'`\]),]+)["'`\]]?\s*(?:asc|autoincrement|\s)*\)/i);
    if (key) { pk = key[1].trim().toLowerCase(); continue; }
    if (/^(constraint|primary|unique|check|foreign)\b/i.test(s)) continue;
    const m = s.match(/^(?:"([^"]+)"|'([^']+)'|`([^`]+)`|\[([^\]]+)\]|(\S+))\s*([\s\S]*)$/);
    if (!m) continue;
    const isInt = /^integer\b/i.test(m[6]);
    cols.push({ name: (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]).toLowerCase(), isInt, rowid: isInt && /primary\s+key/i.test(m[6]) });
  }
  for (const c of cols) if (c.name === pk && c.isInt) c.rowid = true;
  return cols;
}

/** Committed pages from a write-ahead log. Stops at the first invalid frame, as SQLite does. */
function readWal(buffer, pageSize) {
  const dv = new DataView(buffer), pages = new Map();
  if (buffer.byteLength < 32) return pages;
  const magic = dv.getUint32(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) throw new Error('The -wal file is not a SQLite write-ahead log.');
  if (dv.getUint32(8) !== pageSize) throw new Error('The -wal file does not belong to this database.');
  const little = magic === 0x377f0682;
  let s0 = 0, s1 = 0;
  const sum = (from, len) => {
    for (let i = from; i < from + len; i += 8) {
      s0 = (s0 + dv.getUint32(i, little) + s1) >>> 0;
      s1 = (s1 + dv.getUint32(i + 4, little) + s0) >>> 0;
    }
  };
  sum(0, 24);
  if (s0 !== dv.getUint32(24) || s1 !== dv.getUint32(28)) return pages;
  let pending = new Map();
  for (let at = 32; at + 24 + pageSize <= buffer.byteLength; at += 24 + pageSize) {
    if (dv.getUint32(at + 8) !== dv.getUint32(16) || dv.getUint32(at + 12) !== dv.getUint32(20)) break;
    sum(at, 8);
    sum(at + 24, pageSize);
    if (s0 !== dv.getUint32(at + 16) || s1 !== dv.getUint32(at + 20)) break;
    pending.set(dv.getUint32(at), new Uint8Array(buffer, at + 24, pageSize));
    if (dv.getUint32(at + 4)) {
      for (const [n, p] of pending) pages.set(n, p);
      pending = new Map();
    }
  }
  return pages;
}
