import { DEPARTMENTS } from './types';

export const COLUMNS = [
  'sku', 'name', 'department', 'category', 'price', 'cost', 'brand', 'mpn', 'replaces', 'fits', 'specs',
  'description', 'oem', 'stock_status', 'ship_days', 'supplier', 'supplier_sku', 'image_url', 'active', 'trade_price', 'trade_only',
] as const;
const REQUIRED = ['sku', 'name', 'department', 'category', 'price'];
export const MAX_ROWS = 5000;

export const COLUMN_HELP: Record<string, string> = {
  sku: 'Your own unique code, e.g. PN-00123 (letters, numbers, dashes). Same SKU = update that product.',
  name: 'Product name customers see.',
  department: 'hvac, appliance, auto or water',
  category: 'e.g. Run capacitor, Condenser fan motor',
  price: 'Selling price in CAD, e.g. 34.99',
  cost: 'Your supplier cost in CAD (private, used for profit). Optional.',
  brand: 'Optional', mpn: 'Manufacturer part number. Optional but important for search.',
  replaces: 'OEM numbers it replaces, separated by commas. Optional.',
  fits: 'Models it fits. Optional.',
  specs: 'Name=value pairs separated by ;  e.g. HP=1/4; Voltage=208-230V; RPM=1075',
  description: 'Optional', oem: 'yes = genuine OEM, no = compatible (default no)',
  stock_status: 'in_stock, backorder or out_of_stock (default in_stock)',
  ship_days: 'e.g. 1-3 (default 1-3)', supplier: 'Which supplier ships it, e.g. Neuco',
  supplier_sku: "The supplier's own part number (used on supplier orders)",
  image_url: 'https:// link to a photo you are allowed to use. Optional.',
  active: 'yes = show on site, no = hide (default yes)',
  trade_price: 'Price for approved trade accounts in CAD (lower than price). Optional.',
  trade_only: 'yes = only approved trade accounts can buy it (e.g. refrigerant, gas valves). Default no.',
};

export type CleanProduct = {
  sku: string; slug: string; name: string; department: string; category: string;
  price_cents: number; cost_cents: number | null; brand: string | null; mpn: string | null;
  replaces: string | null; fits: string | null; specs: string; description: string | null;
  oem: number; stock_status: string; ship_days: string; supplier: string | null;
  supplier_sku: string | null; image_url: string | null; active: number;
  trade_price_cents: number | null; trade_only: number;
};
export type RowError = { line: number; sku: string; errors: string[] };

const unformula = (v: string) => (/^'[=+\-@]/.test(v) ? v.slice(1) : v); // undo our export protection
const yes = (v: string, dflt: boolean) => (v === '' ? dflt : /^(y|yes|true|1)$/i.test(v) ? true : /^(n|no|false|0)$/i.test(v) ? false : null);

function money(v: string): number | null {
  const s = v.replace(/[$\s,]/g, '').replace(/CAD$/i, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

export function slugify(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90);
}

function parseSpecs(v: string): Record<string, string> | null {
  if (!v.trim()) return {};
  const out: Record<string, string> = {};
  for (const part of v.split(';')) {
    if (!part.trim()) continue;
    const i = part.indexOf('=');
    if (i < 1) return null;
    const k = part.slice(0, i).trim().slice(0, 40);
    const val = part.slice(i + 1).trim().slice(0, 80);
    if (!k || !val) return null;
    out[k] = val;
  }
  return out;
}

/** Checks every row. Nothing is written to the database here. */
export function validateRows(rows: string[][]) {
  const errors: RowError[] = [];
  const valid: CleanProduct[] = [];
  if (!rows.length) return { header: [], valid, errors: [{ line: 1, sku: '', errors: ['The file is empty.'] }], unknown: [] };
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const missing = REQUIRED.filter((r) => !header.includes(r));
  const unknown = header.filter((h) => h && !(COLUMNS as readonly string[]).includes(h));
  const dupHeader = header.filter((h, i) => h && header.indexOf(h) !== i);
  if (missing.length || dupHeader.length) {
    return {
      header, valid, unknown,
      errors: [{ line: 1, sku: '', errors: [...(missing.length ? [`Missing required column(s): ${missing.join(', ')}`] : []), ...(dupHeader.length ? [`Column listed twice: ${dupHeader.join(', ')}`] : [])] }],
    };
  }
  if (rows.length - 1 > MAX_ROWS) {
    return { header, valid, unknown, errors: [{ line: 1, sku: '', errors: [`Too many rows (${rows.length - 1}). Upload at most ${MAX_ROWS} per file.`] }] };
  }
  const seen = new Map<string, number>();
  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2;
    const get = (col: string) => {
      const i = header.indexOf(col);
      return i < 0 ? '' : unformula((r[i] ?? '').trim());
    };
    const errs: string[] = [];
    const sku = get('sku').toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(sku)) errs.push('sku must be 2-40 letters, numbers or dashes');
    else if (seen.has(sku)) errs.push(`sku ${sku} is also on line ${seen.get(sku)}`);
    else seen.set(sku, line);
    const name = get('name');
    if (name.length < 3 || name.length > 160) errs.push('name must be 3-160 characters');
    const department = get('department').toLowerCase();
    if (!DEPARTMENTS[department]) errs.push(`department must be one of: ${Object.keys(DEPARTMENTS).join(', ')}`);
    const category = get('category');
    if (category.length < 2 || category.length > 60) errs.push('category must be 2-60 characters');
    const price = money(get('price'));
    if (price === null || price <= 0 || price >= 10_000_000) errs.push('price must be a number like 34.99 (more than 0)');
    const costRaw = get('cost');
    const cost = costRaw === '' ? null : money(costRaw);
    if (costRaw !== '' && (cost === null || cost < 0)) errs.push('cost must be a number like 18.50, or empty');
    if (price !== null && cost !== null && cost > price) errs.push(`cost (${(cost / 100).toFixed(2)}) is higher than price (${(price / 100).toFixed(2)}): you'd lose money`);
    const specs = parseSpecs(get('specs'));
    if (specs === null) errs.push('specs must look like: HP=1/4; Voltage=208-230V');
    const oem = yes(get('oem'), false);
    if (oem === null) errs.push('oem must be yes or no');
    const active = yes(get('active'), true);
    if (active === null) errs.push('active must be yes or no');
    const stock = (get('stock_status') || 'in_stock').toLowerCase();
    if (!['in_stock', 'backorder', 'out_of_stock'].includes(stock)) errs.push('stock_status must be in_stock, backorder or out_of_stock');
    const ship = get('ship_days') || '1-3';
    if (!/^\d{1,2}(-\d{1,2})?$/.test(ship)) errs.push('ship_days must look like 1-3 or 2');
    const tradeRaw = get('trade_price');
    const trade = tradeRaw === '' ? null : money(tradeRaw);
    if (tradeRaw !== '' && (trade === null || trade <= 0)) errs.push('trade_price must be a number like 29.99, or empty');
    if (trade !== null && price !== null && trade > price) errs.push('trade_price is higher than price');
    if (trade !== null && cost !== null && trade < cost) errs.push(`trade_price (${(trade / 100).toFixed(2)}) is below cost (${((cost ?? 0) / 100).toFixed(2)}): you'd lose money`);
    const tradeOnly = yes(get('trade_only'), false);
    if (tradeOnly === null) errs.push('trade_only must be yes or no');
    const image = get('image_url');
    if (image && !/^https:\/\/[^\s"<>]+$/i.test(image)) errs.push('image_url must start with https://');
    if (errs.length) {
      errors.push({ line, sku, errors: errs });
      return;
    }
    const mpn = get('mpn') || null;
    valid.push({
      sku, name, department, category, price_cents: price!, cost_cents: cost,
      slug: slugify(`${name}-${mpn ?? ''}-${sku}`),
      brand: get('brand') || null, mpn, replaces: get('replaces') || null, fits: get('fits') || null,
      specs: JSON.stringify(specs), description: get('description').slice(0, 2000) || null,
      oem: oem ? 1 : 0, stock_status: stock, ship_days: ship, supplier: get('supplier') || null,
      supplier_sku: get('supplier_sku') || null, image_url: image || null, active: active ? 1 : 0,
      trade_price_cents: trade, trade_only: tradeOnly ? 1 : 0,
    });
  });
  return { header, valid, errors, unknown };
}

/** Insert new SKUs, update existing ones. Returns how many were new vs updated. */
export async function upsertProducts(db: D1Database, items: CleanProduct[]) {
  const existing = new Set<string>();
  for (let i = 0; i < items.length; i += 90) {
    const chunk = items.slice(i, i + 90).map((p) => p.sku);
    const { results } = await db.prepare(`SELECT sku FROM products WHERE sku IN (${chunk.map((_, j) => `?${j + 1}`).join(',')})`).bind(...chunk).all<{ sku: string }>();
    results.forEach((r) => existing.add(r.sku));
  }
  const sql = `INSERT INTO products (sku, slug, department, category, name, brand, mpn, replaces, fits, specs, description, oem,
      price_cents, cost_cents, stock_status, ship_days, supplier, supplier_sku, image_url, active, trade_price_cents, trade_only, is_sample, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, 0, datetime('now'))
    ON CONFLICT(sku) DO UPDATE SET department = excluded.department, category = excluded.category, name = excluded.name,
      brand = excluded.brand, mpn = excluded.mpn, replaces = excluded.replaces, fits = excluded.fits, specs = excluded.specs,
      description = excluded.description, oem = excluded.oem, price_cents = excluded.price_cents, cost_cents = excluded.cost_cents,
      stock_status = excluded.stock_status, ship_days = excluded.ship_days, supplier = excluded.supplier,
      supplier_sku = excluded.supplier_sku, image_url = excluded.image_url, active = excluded.active, is_sample = 0,
      trade_price_cents = excluded.trade_price_cents, trade_only = excluded.trade_only,
      updated_at = datetime('now')`;
  for (let i = 0; i < items.length; i += 50) {
    await db.batch(
      items.slice(i, i + 50).map((p) =>
        db.prepare(sql).bind(p.sku, p.slug, p.department, p.category, p.name, p.brand, p.mpn, p.replaces, p.fits, p.specs,
          p.description, p.oem, p.price_cents, p.cost_cents, p.stock_status, p.ship_days, p.supplier, p.supplier_sku, p.image_url, p.active,
          p.trade_price_cents, p.trade_only),
      ),
    );
  }
  return { added: items.filter((p) => !existing.has(p.sku)).length, updated: items.filter((p) => existing.has(p.sku)).length };
}

/** Rebuilds the search index, adding glued part numbers so "P291 4554" finds "P291-4554RS". */
export async function reindexAll(db: D1Database) {
  const { results } = await db.prepare('SELECT id, sku, name, brand, mpn, replaces, fits, category, specs FROM products').all<any>();
  const glue = (s: string) => s.split(/[,\s]+/).filter((w) => /\d/.test(w)).map((w) => w.replace(/[^A-Za-z0-9]/g, '')).join(' ');
  const stmts = [db.prepare('DELETE FROM products_fts')];
  for (const p of results) {
    let specsText = '';
    try {
      specsText = Object.entries(JSON.parse(p.specs || '{}')).map(([k, v]) => `${k} ${v}`).join(' ');
    } catch {}
    stmts.push(
      db.prepare('INSERT INTO products_fts (rowid, sku, name, brand, mpn, replaces, fits, category, specs_text) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)').bind(
        p.id, p.sku, p.name, p.brand ?? '', `${p.mpn ?? ''} ${glue(p.mpn ?? '')}`, `${p.replaces ?? ''} ${glue(p.replaces ?? '')}`, p.fits ?? '', p.category, specsText,
      ),
    );
  }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return results.length;
}

export async function exportRows(db: D1Database) {
  const { results } = await db.prepare('SELECT * FROM products ORDER BY department, category, sku').all<any>();
  const specsOut = (s: string) => {
    try {
      return Object.entries(JSON.parse(s || '{}')).map(([k, v]) => `${k}=${v}`).join('; ');
    } catch {
      return '';
    }
  };
  return [
    [...COLUMNS],
    ...results.map((p) => [
      p.sku, p.name, p.department, p.category, (p.price_cents / 100).toFixed(2), p.cost_cents == null ? '' : (p.cost_cents / 100).toFixed(2),
      p.brand, p.mpn, p.replaces, p.fits, specsOut(p.specs), p.description, p.oem ? 'yes' : 'no', p.stock_status, p.ship_days,
      p.supplier, p.supplier_sku, p.image_url, p.active ? 'yes' : 'no',
      p.trade_price_cents == null ? '' : (p.trade_price_cents / 100).toFixed(2), p.trade_only ? 'yes' : 'no',
    ]),
  ];
}
