import { money, type Env } from './types';

// ---------- Order statuses and allowed moves ----------
export const STATUSES = ['pending', 'paid', 'ordered_from_supplier', 'shipped', 'delivered', 'cancelled'] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<Status, string> = {
  pending: 'Awaiting payment',
  paid: 'Paid: order from supplier',
  ordered_from_supplier: 'Ordered from supplier',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

const NEXT: Record<Status, Status[]> = {
  pending: ['cancelled'],
  paid: ['ordered_from_supplier', 'cancelled'],
  ordered_from_supplier: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};

export const canMove = (from: string, to: string) => (NEXT[from as Status] ?? []).includes(to as Status);
export const nextSteps = (from: string): Status[] => NEXT[from as Status] ?? [];

// ---------- Carriers ----------
export const CARRIERS: Record<string, { name: string; url: (n: string) => string }> = {
  canada_post: { name: 'Canada Post', url: (n) => `https://www.canadapost-postescanada.ca/track-reperage/en#/details/${encodeURIComponent(n)}` },
  purolator: { name: 'Purolator', url: (n) => `https://www.purolator.com/en/shipping/tracker?pin=${encodeURIComponent(n)}` },
  ups: { name: 'UPS', url: (n) => `https://www.ups.com/track?tracknum=${encodeURIComponent(n)}` },
  fedex: { name: 'FedEx', url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}` },
  dhl: { name: 'DHL', url: (n) => `https://www.dhl.com/ca-en/home/tracking.html?tracking-id=${encodeURIComponent(n)}` },
  other: { name: 'Other carrier', url: () => '' },
};

export const trackingLink = (carrier: string | null, tracking: string | null) =>
  carrier && tracking && CARRIERS[carrier] ? CARRIERS[carrier].url(tracking) : '';

// ---------- Order data ----------
export type OrderRow = {
  id: number;
  status: string;
  email: string | null;
  customer_name: string | null;
  customer_type: string | null;
  phone: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  province: string | null;
  postal_code: string | null;
  subtotal_cents: number;
  shipping_cents: number;
  tax_cents: number;
  total_cents: number | null;
  tracking: string | null;
  carrier: string | null;
  supplier_ref: string | null;
  created_at: string;
  paid_at: string | null;
  ordered_at: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
};
export type ItemRow = { sku: string; name: string; qty: number; price_cents: number; supplier: string | null; mpn?: string | null; supplier_sku?: string | null };

export const orderNo = (id: number) => `#${1000 + id}`;

export const addressLines = (o: OrderRow) =>
  [o.customer_name, o.address_line1, o.address_line2, [o.city, o.province, o.postal_code].filter(Boolean).join(' '), 'Canada', o.phone ? `Phone: ${o.phone}` : null].filter(Boolean) as string[];

/** Plain text to paste into a supplier's portal or email, one block per supplier. */
export function supplierOrderText(o: OrderRow, items: ItemRow[], supplier: string, brand: string) {
  const lines = items.map((i) => `${i.qty} x ${i.supplier_sku || i.mpn || i.sku}  (${i.name})`);
  return [
    `DROPSHIP ORDER: ${brand} order ${orderNo(o.id)}`,
    `Supplier: ${supplier}`,
    '',
    'PARTS:',
    ...lines,
    '',
    'SHIP TO (customer):',
    ...addressLines(o),
    '',
    'BLIND SHIP: no prices, invoices or supplier branding in the box.',
    `Reference on packing slip: ${brand} ${orderNo(o.id)}`,
  ].join('\n');
}

// ---------- Emails ----------
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Email header brand: "KPX" white, "Supply" gold (plain text, works when images are blocked). */
export function brandHtml(brand: string) {
  const i = brand.indexOf(' ');
  return i > 0 ? `${esc(brand.slice(0, i))} <span style="color:#FFB547;font-weight:normal">${esc(brand.slice(i + 1))}</span>` : esc(brand);
}

function shell(brand: string, title: string, bodyHtml: string, support: string) {
  return `<!doctype html><html><body style="margin:0;background:#f5f7fa;font-family:Arial,Helvetica,sans-serif;color:#16181d">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#16181d;color:#ffffff;padding:18px 24px;font-size:20px;font-weight:bold">${brandHtml(brand)}</td></tr>
<tr><td style="padding:24px"><h1 style="font-size:22px;margin:0 0 12px">${esc(title)}</h1>${bodyHtml}</td></tr>
<tr><td style="padding:16px 24px;background:#f5f7fa;font-size:13px;color:#566070">Questions? Reply to this email${support ? ` or write to ${esc(support)}` : ''}. Shipped from Canada · Prices in CAD.</td></tr>
</table></td></tr></table></body></html>`;
}

function itemsHtml(items: ItemRow[]) {
  return `<table role="presentation" width="100%" cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:14px;margin:12px 0">${items
    .map((i) => `<tr><td style="border-bottom:1px solid #e3e7ed">${i.qty} × ${esc(i.name)}<br><span style="color:#566070">${esc(i.sku)}</span></td><td align="right" style="border-bottom:1px solid #e3e7ed">${money(i.price_cents * i.qty)}</td></tr>`)
    .join('')}</table>`;
}

const itemsText = (items: ItemRow[]) => items.map((i) => `- ${i.qty} x ${i.name} (${i.sku})  ${money(i.price_cents * i.qty)}`).join('\n');

function totalsHtml(o: OrderRow) {
  const row = (l: string, v: string, b = false) => `<tr><td>${l}</td><td align="right"${b ? ' style="font-weight:bold"' : ''}>${v}</td></tr>`;
  return `<table role="presentation" width="100%" cellpadding="4" cellspacing="0" style="font-size:14px">${row('Subtotal', money(o.subtotal_cents))}${row('Shipping', o.shipping_cents ? money(o.shipping_cents) : 'Free')}${row('Tax', money(o.tax_cents))}${o.total_cents != null ? row('Total', money(o.total_cents), true) : ''}</table>`;
}

export type Email = { kind: string; to: string; subject: string; html: string; text: string };

export function buildEmail(kind: string, env: Env, o: OrderRow, items: ItemRow[]): Email | null {
  const brand = env.BRAND;
  const support = env.SUPPORT_EMAIL ?? '';
  const no = orderNo(o.id);
  const first = (o.customer_name ?? '').split(' ')[0] || 'there';
  if (kind === 'owner_new_order') {
    if (!env.OWNER_EMAIL) return null;
    const admin = `${env.SITE_URL}/admin/orders/${o.id}`;
    const suppliers = [...new Set(items.map((i) => i.supplier || 'UNASSIGNED'))].join(', ');
    const auto = o.status === 'ordered_from_supplier'; // every supplier was emailed automatically
    return {
      kind, to: env.OWNER_EMAIL,
      subject: `New paid order ${no}: ${o.total_cents != null ? money(o.total_cents) : ''} (${o.province ?? '?'})`,
      html: shell(brand, `New paid order ${no}`, `<p>Order from <strong>${esc(o.customer_name)}</strong> (${esc(o.email)}), ${esc(o.city)}, ${esc(o.province)}. Supplier(s): <strong>${esc(suppliers)}</strong>.</p>${auto ? '<p style="background:#e7f6ee;color:#0e5a2b;padding:12px;border-radius:8px;font-weight:bold">Already emailed to the supplier automatically. Nothing to do until they send tracking.</p>' : ''}${itemsHtml(items)}${totalsHtml(o)}<p><a href="${esc(admin)}" style="display:inline-block;background:#d7263d;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">${auto ? 'Open order' : 'Open order and send to supplier'}</a></p>`, support),
      text: `New paid order ${no}\n${o.customer_name} (${o.email}), ${o.city}, ${o.province}\nSupplier(s): ${suppliers}\n${auto ? 'Already emailed to the supplier automatically.\n' : ''}\n${itemsText(items)}\n\nOpen: ${admin}`,
    };
  }
  if (!o.email) return null;
  if (kind === 'order_received') {
    return {
      kind, to: o.email,
      subject: `We got your order ${no}`,
      html: shell(brand, `Thanks ${esc(first)}, we got your order ${no}`, `<p>We're preparing your parts now. You'll get another email with tracking as soon as your order ships.</p>${itemsHtml(items)}${totalsHtml(o)}<p style="color:#566070;font-size:14px">Shipping to: ${addressLines(o).slice(0, 4).map(esc).join(', ')}</p>`, support),
      text: `Thanks ${first}, we got your order ${no}.\nWe'll email tracking as soon as it ships.\n\n${itemsText(items)}\n\nShipping to: ${addressLines(o).slice(0, 4).join(', ')}`,
    };
  }
  if (kind === 'order_shipped') {
    const link = trackingLink(o.carrier, o.tracking);
    const carrier = o.carrier && CARRIERS[o.carrier] ? CARRIERS[o.carrier].name : 'the carrier';
    return {
      kind, to: o.email,
      subject: `Your order ${no} has shipped`,
      html: shell(brand, `Your order ${no} is on its way`, `<p>Good news ${esc(first)}, your parts shipped with <strong>${esc(carrier)}</strong>.</p><p>Tracking number: <strong>${esc(o.tracking)}</strong></p>${link ? `<p><a href="${esc(link)}" style="display:inline-block;background:#d7263d;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Track your package</a></p>` : ''}${itemsHtml(items)}`, support),
      text: `Your order ${no} shipped with ${carrier}.\nTracking: ${o.tracking}${link ? `\nTrack: ${link}` : ''}\n\n${itemsText(items)}`,
    };
  }
  if (kind === 'order_delivered') {
    return {
      kind, to: o.email,
      subject: `Your order ${no} was delivered`,
      html: shell(brand, `Your order ${no} was delivered`, `<p>Hi ${esc(first)}, your parts were delivered. If anything is wrong or doesn't fit, reply to this email and we'll make it right.</p>`, support),
      text: `Your order ${no} was delivered. If anything is wrong or doesn't fit, reply to this email.`,
    };
  }
  if (kind === 'order_cancelled') {
    return {
      kind, to: o.email,
      subject: `Your order ${no} was cancelled`,
      html: shell(brand, `Your order ${no} was cancelled`, `<p>Hi ${esc(first)}, your order was cancelled. If you were charged, your refund is being processed to your original payment method.</p>`, support),
      text: `Your order ${no} was cancelled. If you were charged, your refund is being processed to your original payment method.`,
    };
  }
  return null;
}

/** Stores the email (once per order+kind) so nothing is lost even if sending fails. Returns the outbox id. */
export async function queueEmail(db: D1Database, orderId: number, e: Email): Promise<number | null> {
  const r = await db
    .prepare('INSERT OR IGNORE INTO email_outbox (order_id, kind, to_email, subject, html, text) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id')
    .bind(orderId, e.kind, e.to, e.subject, e.html, e.text)
    .first<{ id: number }>();
  return r?.id ?? null;
}

/** Sends one outbox email through Resend. Without an API key it is kept as "not_configured". */
export async function sendOutbox(env: Env, db: D1Database, id: number) {
  const m = await db.prepare("SELECT * FROM email_outbox WHERE id = ?1 AND status != 'sent'").bind(id).first<any>();
  if (!m) return;
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) {
    await db.prepare("UPDATE email_outbox SET status = 'not_configured', error = 'Email sending not set up yet (RESEND_API_KEY / EMAIL_FROM)' WHERE id = ?1").bind(id).run();
    return;
  }
  try {
    const res = await fetch(env.RESEND_API_URL || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      // Supplier POs: replies go to orders@ (the From address), where the store reads tracking numbers.
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [m.to_email], subject: m.subject, html: m.html, text: m.text, reply_to: String(m.kind).startsWith('supplier_po_') ? undefined : env.SUPPORT_EMAIL || undefined }),
    });
    if (res.ok) {
      await db.prepare("UPDATE email_outbox SET status = 'sent', sent_at = datetime('now'), error = NULL, attempts = attempts + 1 WHERE id = ?1").bind(id).run();
    } else {
      const body = (await res.text()).slice(0, 300);
      await db.prepare("UPDATE email_outbox SET status = 'failed', error = ?2, attempts = attempts + 1 WHERE id = ?1").bind(id, `HTTP ${res.status}: ${body}`).run();
    }
  } catch (err) {
    await db.prepare("UPDATE email_outbox SET status = 'failed', error = ?2, attempts = attempts + 1 WHERE id = ?1").bind(id, String(err).slice(0, 300)).run();
  }
}

/** Queue + send in one step. */
export async function notify(env: Env, db: D1Database, kind: string, o: OrderRow, items: ItemRow[]) {
  const e = buildEmail(kind, env, o, items);
  if (!e) return;
  const id = await queueEmail(db, o.id, e);
  if (id) await sendOutbox(env, db, id);
}

export async function loadOrder(db: D1Database, id: number) {
  const o = await db.prepare('SELECT * FROM orders WHERE id = ?1').bind(id).first<OrderRow>();
  if (!o) return null;
  const { results: items } = await db
    .prepare('SELECT oi.sku, oi.name, oi.qty, oi.price_cents, oi.supplier, p.mpn, p.supplier_sku FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ?1 ORDER BY oi.id')
    .bind(id)
    .all<ItemRow>();
  return { o, items };
}
