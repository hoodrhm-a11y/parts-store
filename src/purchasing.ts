import { type Env } from './types';
import { addressLines, loadOrder, orderNo, sendOutbox, type ItemRow, type OrderRow } from './orders';
import { sha256 } from './accounts';

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export type Supplier = { id: number; name: string; orders_email: string | null; account_number: string | null; auto_order: number };
export type PoResult = { supplier: string; status: 'sent' | 'failed' | 'manual'; reason?: string; to?: string };

const randomToken = () => {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** Outbox "kind" for one supplier's purchase order. UNIQUE(order_id, kind) means each supplier is emailed once per order. */
export const poKind = (supplierId: number) => `supplier_po_${supplierId}`;

export function groupBySupplier(items: ItemRow[]) {
  const m = new Map<string, ItemRow[]>();
  for (const i of items) {
    const k = i.supplier || 'UNASSIGNED';
    m.set(k, [...(m.get(k) ?? []), i]);
  }
  return m;
}

/** The purchase order email a supplier receives. No customer prices, no store cost. */
export function poEmail(env: Env, o: OrderRow, s: Supplier, items: ItemRow[], link?: string) {
  const no = orderNo(o.id);
  const ref = `${env.BRAND} ${no}`;
  const ship = addressLines(o);
  const rows = items.map((i) => `<tr><td style="padding:8px;border-bottom:1px solid #e3e7ed;font-weight:bold">${esc(i.supplier_sku || i.mpn || i.sku)}</td><td style="padding:8px;border-bottom:1px solid #e3e7ed;text-align:center">${i.qty}</td><td style="padding:8px;border-bottom:1px solid #e3e7ed">${esc(i.name)}</td></tr>`).join('');
  const html = `<!doctype html><html><body style="margin:0;background:#f5f7fa;font-family:Arial,Helvetica,sans-serif;color:#16181d">
<div style="max-width:640px;margin:24px auto;background:#fff;border-radius:12px;overflow:hidden">
<div style="background:#16181d;color:#fff;padding:16px 22px;font-weight:bold;font-size:18px">Dropship purchase order · ${esc(ref)}</div>
<div style="padding:22px">
<p>Hello ${esc(s.name)} team,</p>
<p>Please ship the following order <strong>directly to our customer</strong>.${s.account_number ? ` Bill to our account <strong>#${esc(s.account_number)}</strong>.` : ''}</p>
<p style="margin:0 0 6px"><strong>PO / reference:</strong> ${esc(ref)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;margin:12px 0">
<tr style="background:#f5f7fa"><th align="left" style="padding:8px">Your part #</th><th style="padding:8px">Qty</th><th align="left" style="padding:8px">Description</th></tr>${rows}</table>
<p style="margin:16px 0 4px"><strong>Ship to:</strong></p>
<p style="margin:0;line-height:1.5">${ship.map(esc).join('<br>')}</p>
<p style="margin:18px 0 0;padding:12px;background:#fff1d6;border-radius:8px"><strong>BLIND SHIP:</strong> no prices, invoices or supplier branding in the box. Packing slip reference: ${esc(ref)}.</p>
${link ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0 6px"><tr>
<td style="padding:0 8px 8px 0"><a href="${esc(link)}#confirm" style="display:inline-block;background:#16181d;color:#fff;padding:14px 20px;border-radius:8px;text-decoration:none;font-weight:bold;font-size:16px">&#10003; Confirm order</a></td>
<td style="padding:0 0 8px 0"><a href="${esc(link)}#tracking" style="display:inline-block;background:#d7263d;color:#fff;padding:14px 20px;border-radius:8px;text-decoration:none;font-weight:bold;font-size:16px">Add tracking number</a></td>
</tr></table>
<p style="margin:0;color:#566070;font-size:13px">One click, no login. Out of stock or price changed? Use the same page to tell us.</p>
<p style="margin:14px 0 0">Or simply <strong>reply to this email</strong> with the tracking number.</p>` : `<p style="margin:18px 0 0"><strong>Please reply to this email</strong> with your order confirmation and the <strong>tracking number</strong> once shipped. If any part is out of stock or the price has changed, reply before shipping.</p>`}
<p style="margin:18px 0 0">Thank you,<br>${esc(env.BRAND)}${env.SUPPORT_EMAIL ? `<br>${esc(env.SUPPORT_EMAIL)}` : ''}</p>
</div></div></body></html>`;
  const text = [
    `DROPSHIP PURCHASE ORDER: ${ref}`,
    s.account_number ? `Bill to our account #${s.account_number}` : '',
    '',
    'PARTS (your part #, qty, description):',
    ...items.map((i) => `${i.supplier_sku || i.mpn || i.sku}  x${i.qty}  ${i.name}`),
    '',
    'SHIP TO (our customer):',
    ...ship,
    '',
    `BLIND SHIP: no prices, invoices or supplier branding in the box. Packing slip reference: ${ref}.`,
    link ? `Confirm the order or add tracking (one click, no login): ${link}` : '',
    'Or reply to this email with the tracking number once shipped.',
    'If any part is out of stock or the price has changed, reply before shipping.',
    '',
    `Thank you, ${env.BRAND}`,
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  return { subject: `Dropship PO ${ref}: ${items.reduce((a, i) => a + i.qty, 0)} item(s), ship to ${o.city ?? ''} ${o.province ?? ''}`.trim(), html, text };
}

/**
 * Emails each supplier on a paid order its own purchase order.
 * - Automatic mode (webhook): only suppliers with "auto_order" on and an orders email.
 * - onlySupplierId (admin button): send to that one supplier even if auto is off.
 * Each supplier is emailed at most once per order. If every supplier on the order was emailed
 * successfully, the order moves to "Ordered from supplier" by itself.
 */
export async function sendSupplierOrders(env: Env, orderId: number, onlySupplierId?: number): Promise<PoResult[]> {
  const db = env.DB;
  const data = await loadOrder(db, orderId);
  if (!data || data.o.status !== 'paid') return [];
  const { o, items } = data;
  const groups = groupBySupplier(items);
  const names = [...groups.keys()];
  const { results: sups } = await db.prepare(`SELECT id, name, orders_email, account_number, auto_order FROM suppliers WHERE name IN (${names.map((_, i) => `?${i + 1}`).join(',')})`).bind(...names).all<Supplier>();
  const byName = new Map(sups.map((s) => [s.name, s]));
  const results: PoResult[] = [];
  for (const [name, list] of groups) {
    const s = byName.get(name);
    if (!s) { results.push({ supplier: name, status: 'manual', reason: 'not set up in Suppliers' }); continue; }
    const already = await db.prepare('SELECT id, status, error FROM email_outbox WHERE order_id = ?1 AND kind = ?2').bind(orderId, poKind(s.id)).first<{ id: number; status: string; error: string | null }>();
    if (already?.status === 'sent') { results.push({ supplier: name, status: 'sent', to: s.orders_email ?? undefined }); continue; }
    const wanted = onlySupplierId ? onlySupplierId === s.id : !!s.auto_order;
    if (!wanted && !already) { results.push({ supplier: name, status: 'manual', reason: 'automatic orders are off' }); continue; }
    if (!wanted) { results.push({ supplier: name, status: already!.status === 'failed' ? 'failed' : 'manual', reason: already!.error ?? undefined }); continue; }
    if (!s.orders_email) { results.push({ supplier: name, status: 'manual', reason: 'no orders email' }); continue; }
    let id = already?.id ?? null;
    if (!id) {
      // Private one-click link for the supplier (confirm / tracking / problem). Only the hash is stored.
      const token = randomToken();
      await db.prepare('INSERT OR REPLACE INTO po_links (token_hash, order_id, supplier_id, supplier) VALUES (?1, ?2, ?3, ?4)').bind(await sha256(token), orderId, s.id, s.name).run();
      const e = poEmail(env, o, s, list, `${env.SITE_URL.replace(/\/$/, '')}/supplier/po/${token}`);
      const row = await db.prepare('INSERT OR IGNORE INTO email_outbox (order_id, kind, to_email, subject, html, text) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id')
        .bind(orderId, poKind(s.id), s.orders_email, e.subject, e.html, e.text).first<{ id: number }>();
      id = row?.id ?? null;
    }
    if (id) await sendOutbox(env, db, id);
    const after = id ? await db.prepare('SELECT status, error FROM email_outbox WHERE id = ?1').bind(id).first<{ status: string; error: string | null }>() : null;
    results.push(after?.status === 'sent'
      ? { supplier: name, status: 'sent', to: s.orders_email }
      : { supplier: name, status: 'failed', reason: after?.error ?? 'could not send', to: s.orders_email });
  }
  if (results.length && results.every((r) => r.status === 'sent')) {
    await db.prepare("UPDATE orders SET status = 'ordered_from_supplier', ordered_at = datetime('now') WHERE id = ?1 AND status = 'paid'").bind(orderId).run();
  }
  return results;
}

/** Status of each supplier's PO email for the admin order page. */
export async function poStatus(db: D1Database, orderId: number, names: string[]) {
  if (!names.length) return new Map<string, { supplier: Supplier | null; email: { id: number; status: string; error: string | null; to_email: string; sent_at: string | null } | null }>();
  const { results: sups } = await db.prepare(`SELECT id, name, orders_email, account_number, auto_order FROM suppliers WHERE name IN (${names.map((_, i) => `?${i + 1}`).join(',')})`).bind(...names).all<Supplier>();
  const out = new Map<string, { supplier: Supplier | null; email: any }>();
  for (const n of names) {
    const s = sups.find((x) => x.name === n) ?? null;
    const email = s ? await db.prepare('SELECT id, status, error, to_email, sent_at FROM email_outbox WHERE order_id = ?1 AND kind = ?2').bind(orderId, poKind(s.id)).first() : null;
    out.set(n, { supplier: s, email });
  }
  return out;
}
