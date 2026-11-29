import PostalMime from 'postal-mime';
import { type Env } from './types';
import { buildEmail, CARRIERS, loadOrder, orderNo, queueEmail, sendOutbox, trackingLink, type ItemRow } from './orders';
import { poKind } from './purchasing';

/** Free email providers: for these, the sender must match the supplier's orders email exactly (not just the domain). */
const FREE_MAIL = /^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|aol|proton|protonmail|gmx|mail)\./i;

/** Keeps only what the supplier wrote: drops quoted lines and our original PO below "On ... wrote:". */
export function newPart(text: string) {
  const out: string[] = [];
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (/^\s*>/.test(line)) continue;
    if (/^\s*On .{3,200}wrote:\s*$/i.test(line) || /^\s*-{2,}\s*(Original|Forwarded) Message/i.test(line) || /^\s*From:\s.+@/i.test(line) || /^_{8,}\s*$/.test(line)) break;
    out.push(line);
  }
  return out.join('\n');
}

/** Our order number from "KPX Supply #1001" (or any "#1001"-style reference). */
export function findOrderId(...texts: string[]) {
  for (const t of texts) {
    const m = t.match(/KPX\s*Supply\s*#\s?(\d{4,7})/i) ?? t.match(/\bPO\b[^#\n]{0,40}#\s?(\d{4,7})/i) ?? t.match(/(?:order|ref(?:erence)?)\s*(?:no\.?|number)?\s*[:#]?\s*#?\s?(1\d{3,6})\b/i);
    if (m) return Number(m[1]) - 1000;
  }
  return null;
}

const CARRIER_WORDS: [string, RegExp][] = [
  ['canada_post', /canada\s*post|postes\s*canada|canadapost/i],
  ['purolator', /purolator/i],
  ['ups', /\bups\b/i],
  ['fedex', /fed\s?ex/i],
  ['dhl', /\bdhl\b/i],
];

/** Finds tracking numbers in what the supplier wrote, and guesses the carrier. */
export function findTracking(text: string): { carrier: string; tracking: string }[] {
  const said = CARRIER_WORDS.filter(([, re]) => re.test(text)).map(([k]) => k);
  const guess = (n: string) => {
    if (/^1Z[0-9A-Z]{16}$/.test(n)) return 'ups';
    if (/^[A-Z]{2}\d{9}CA$/.test(n)) return 'canada_post';
    if (said.length === 1) return said[0];
    if (/^\d{16}$/.test(n) && !said.length) return 'canada_post';
    return said[0] ?? 'other';
  };
  const found: string[] = [];
  const add = (raw: string) => {
    const n = raw.replace(/[\s-]/g, '').toUpperCase();
    if (n.length < 8 || n.length > 30 || (n.match(/\d/g) ?? []).length < 6) return;
    if (/^\+?1?\d{10}$/.test(n)) return; // phone numbers
    if (!found.includes(n)) found.push(n);
  };
  const T = text.toUpperCase();
  // 1) Numbers right after the word "tracking".
  for (const m of T.matchAll(/TRACKING\s*(?:NUMBERS?|NO\.?|NUMS?|#|ID|CODE)?\s*(?:IS|ARE)?\s*[:#-]?\s*([A-Z0-9]{4,30}(?:[ -]\d{2,6}){0,6})/g)) add(m[1]);
  // 2) Well-known formats anywhere.
  for (const m of T.matchAll(/\b1Z[0-9A-Z]{16}\b/g)) add(m[0]);
  for (const m of T.matchAll(/\b[A-Z]{2}\d{9}CA\b/g)) add(m[0]);
  for (const m of T.matchAll(/\b\d{4} ?\d{4} ?\d{4} ?\d{4}\b/g)) add(m[0]); // Canada Post 16 digits
  if (said.length) for (const m of T.matchAll(/\b\d{12}(?:\d{3})?\b/g)) add(m[0]); // Purolator / FedEx when named
  return found.slice(0, 3).map((n) => ({ carrier: guess(n), tracking: n }));
}

/**
 * Records a shipment. The first one marks the order shipped and sends the normal "your order shipped" email.
 * Later ones (another supplier's box) send a short "another package shipped" email. Duplicates do nothing.
 */
export async function recordShipment(env: Env, orderId: number, supplier: string | null, carrier: string, tracking: string, source: 'email' | 'admin' | 'supplier_link') {
  const db = env.DB;
  const ins = await db.prepare('INSERT OR IGNORE INTO shipments (order_id, supplier, carrier, tracking, source) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id')
    .bind(orderId, supplier, carrier, tracking, source).first<{ id: number }>();
  if (!ins) return 'duplicate';
  const moved = await db.prepare("UPDATE orders SET status = 'shipped', carrier = ?1, tracking = ?2, shipped_at = datetime('now'), ordered_at = COALESCE(ordered_at, datetime('now')) WHERE id = ?3 AND status IN ('paid','ordered_from_supplier')")
    .bind(carrier, tracking, orderId).run();
  const data = await loadOrder(db, orderId);
  if (!data || !data.o.email) return 'recorded';
  if (moved.meta.changes > 0) {
    const e = buildEmail('order_shipped', env, data.o, supplier ? data.items.filter((i) => (i.supplier || 'UNASSIGNED') === supplier) : data.items);
    if (e) { const id = await queueEmail(db, orderId, e); if (id) await sendOutbox(env, db, id); }
    return 'shipped';
  }
  if (data.o.status === 'shipped' || data.o.status === 'delivered') {
    const e = extraPackageEmail(env, data.o.id, data.o.customer_name, data.o.email, carrier, tracking, data.items.filter((i) => !supplier || (i.supplier || 'UNASSIGNED') === supplier));
    const id = await queueEmail(db, orderId, { ...e, kind: `order_shipped_extra_${ins.id}` });
    if (id) await sendOutbox(env, db, id);
    return 'extra';
  }
  return 'recorded';
}

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function extraPackageEmail(env: Env, id: number, name: string | null, to: string, carrier: string, tracking: string, items: ItemRow[]) {
  const no = orderNo(id);
  const first = (name ?? '').split(' ')[0] || 'there';
  const link = trackingLink(carrier, tracking);
  const cname = CARRIERS[carrier]?.name ?? 'the carrier';
  const list = items.map((i) => `<li>${i.qty} × ${esc(i.name)}</li>`).join('');
  return {
    kind: '', to,
    subject: `Another package from order ${no} has shipped`,
    html: `<!doctype html><html><body style="margin:0;background:#f5f7fa;font-family:Arial,Helvetica,sans-serif;color:#16181d"><div style="max-width:600px;margin:24px auto;background:#fff;border-radius:12px;padding:24px"><h1 style="font-size:20px;margin:0 0 12px">Another package is on its way</h1><p>Hi ${esc(first)}, more parts from order ${no} shipped with <strong>${esc(cname)}</strong>.</p><p>Tracking number: <strong>${esc(tracking)}</strong></p>${link ? `<p><a href="${esc(link)}" style="display:inline-block;background:#d7263d;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Track this package</a></p>` : ''}${list ? `<ul>${list}</ul>` : ''}<p style="color:#566070;font-size:13px">${esc(env.BRAND)}${env.SUPPORT_EMAIL ? ` · ${esc(env.SUPPORT_EMAIL)}` : ''}</p></div></body></html>`,
    text: `Another package from order ${no} shipped with ${cname}.\nTracking: ${tracking}${link ? `\nTrack: ${link}` : ''}`,
  };
}

type Inbound = { from: string; subject: string; text: string };

/** Decides what to do with one supplier email. Never throws away mail: the caller always forwards a copy to the owner. */
export async function handleSupplierEmail(env: Env, mail: Inbound) {
  const db = env.DB;
  const from = mail.from.trim().toLowerCase();
  const log = (r: { order_id?: number | null; supplier?: string | null; carrier?: string | null; tracking?: string | null; result: string; note: string }) =>
    db.prepare('INSERT INTO inbound_emails (from_email, subject, order_id, supplier, carrier, tracking, result, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
      .bind(from, mail.subject.slice(0, 300), r.order_id ?? null, r.supplier ?? null, r.carrier ?? null, r.tracking ?? null, r.result, r.note).run();

  const orderId = findOrderId(mail.subject, mail.text);
  if (!orderId || orderId < 1) { await log({ result: 'needs_you', note: 'No KPX order number found' }); return 'needs_you'; }
  const data = await loadOrder(db, orderId);
  if (!data) { await log({ order_id: orderId, result: 'needs_you', note: 'Order number not found' }); return 'needs_you'; }

  // Who sent it? Must be a supplier on THIS order that we emailed a purchase order to.
  const names = [...new Set(data.items.map((i) => i.supplier || 'UNASSIGNED'))];
  const { results: sups } = await db.prepare(`SELECT id, name, orders_email FROM suppliers WHERE name IN (${names.map((_, i) => `?${i + 1}`).join(',')})`).bind(...names).all<{ id: number; name: string; orders_email: string | null }>();
  const domain = from.split('@')[1] ?? '';
  const sup = sups.find((s) => s.orders_email?.toLowerCase() === from)
    ?? (FREE_MAIL.test(domain) ? undefined : sups.find((s) => s.orders_email && s.orders_email.toLowerCase().split('@')[1] === domain));
  if (!sup) { await log({ order_id: orderId, result: 'needs_you', note: `Sender is not a supplier on order ${orderNo(orderId)}` }); return 'needs_you'; }
  const po = await db.prepare("SELECT 1 FROM email_outbox WHERE order_id = ?1 AND kind = ?2 AND status = 'sent'").bind(orderId, poKind(sup.id)).first();
  if (!po) { await log({ order_id: orderId, supplier: sup.name, result: 'needs_you', note: 'We never emailed this supplier a purchase order for this order' }); return 'needs_you'; }
  if (data.o.status === 'cancelled') { await log({ order_id: orderId, supplier: sup.name, result: 'needs_you', note: 'Order is cancelled' }); return 'needs_you'; }

  const found = findTracking(newPart(mail.text));
  if (!found.length) { await log({ order_id: orderId, supplier: sup.name, result: 'needs_you', note: 'No tracking number found (maybe a question, out of stock or price change)' }); return 'needs_you'; }
  let applied = 0;
  for (const t of found) {
    const r = await recordShipment(env, orderId, sup.name, t.carrier, t.tracking, 'email');
    if (r !== 'duplicate') applied++;
    await log({ order_id: orderId, supplier: sup.name, carrier: t.carrier, tracking: t.tracking, result: r === 'duplicate' ? 'duplicate' : 'shipped', note: r === 'duplicate' ? 'Tracking already recorded' : 'Customer emailed tracking' });
  }
  return applied ? 'shipped' : 'duplicate';
}

/** Cloudflare Email Routing hands emails sent to orders@ to this function. */
export async function emailHandler(message: ForwardableEmailMessage, env: Env) {
  // 1) Always keep a copy in the owner's inbox first, so nothing is ever lost.
  const fwd = env.OWNER_EMAIL;
  if (fwd) { try { await message.forward(fwd); } catch (err) { console.error('forward failed', err); } }
  // 2) Read it and apply tracking if it's a supplier reply.
  try {
    const raw = await new Response(message.raw).arrayBuffer();
    const p = await PostalMime.parse(raw);
    const text = p.text || (p.html ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
    const result = await handleSupplierEmail(env, { from: p.from?.address || message.from, subject: p.subject ?? '', text });
    console.log('supplier email', message.from, result);
  } catch (err) {
    console.error('supplier email failed', err);
  }
}
