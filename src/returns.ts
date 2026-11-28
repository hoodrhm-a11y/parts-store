import { money, type Env } from './types';
import { brandHtml, orderNo, sendOutbox, type OrderRow } from './orders';
import { stripePost } from './stripe';

export const REASONS: Record<string, string> = {
  damaged: 'Arrived damaged',
  defective: "Defective / doesn't work",
  wrong_part: 'Wrong part received',
  changed_mind: "Changed my mind / don't need it",
};
/** Reasons where the supplier is at fault: they are contacted automatically, right away. */
export const AUTO_REASONS = ['damaged', 'defective', 'wrong_part'];
export const RETURN_WINDOW_DAYS = 30;
export const MAX_PHOTOS = 3;
export const MAX_PHOTO_BYTES = 1_500_000;

export const RETURN_STATUS: Record<string, string> = {
  requested: 'Received, being reviewed',
  sent_to_supplier: 'Sent to supplier',
  approved: 'Approved',
  replaced: 'Replacement sent',
  refunded: 'Refunded',
  denied: 'Not approved',
};

export const returnNo = (id: number) => `R-${1000 + id}`;

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Checks the file really is a JPEG/PNG/WebP (by its first bytes, not just its name). */
export function photoMime(b: Uint8Array): string | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

export const photoToken = () => {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
};

async function sendMail(env: Env, kind: string, to: string, subject: string, bodyHtml: string, text: string, customerId: number | null = null) {
  const html = `<!doctype html><html><body style="margin:0;background:#f5f7fa;font-family:Arial,Helvetica,sans-serif;color:#16181d"><div style="max-width:600px;margin:24px auto;background:#fff;border-radius:12px;overflow:hidden"><div style="background:#16181d;color:#fff;padding:16px 22px;font-weight:bold;font-size:18px">${brandHtml(env.BRAND)}</div><div style="padding:22px">${bodyHtml}</div></div></body></html>`;
  const row = await env.DB.prepare('INSERT INTO email_outbox (order_id, customer_id, kind, to_email, subject, html, text) VALUES (NULL, ?1, ?2, ?3, ?4, ?5, ?6) RETURNING id')
    .bind(customerId, kind, to, subject, html, text).first<{ id: number }>();
  if (row) await sendOutbox(env, env.DB, row.id);
  return row?.id ?? null;
}

type RetRow = { id: number; order_id: number; customer_id: number | null; email: string; reason: string; details: string | null; wants: string; status: string; refund_cents: number; resolution_note: string | null };
type RetItem = { id: number; order_item_id: number; sku: string; name: string; qty: number; price_cents: number; supplier: string | null };

export async function loadReturn(db: D1Database, id: number) {
  const r = await db.prepare('SELECT * FROM returns WHERE id = ?1').bind(id).first<RetRow>();
  if (!r) return null;
  const [items, photos, rmas, order] = await Promise.all([
    db.prepare('SELECT ri.*, p.supplier_sku, p.mpn FROM return_items ri LEFT JOIN order_items oi ON oi.id = ri.order_item_id LEFT JOIN products p ON p.id = oi.product_id WHERE ri.return_id = ?1 ORDER BY ri.id').bind(id).all<RetItem & { supplier_sku: string | null; mpn: string | null }>(),
    db.prepare('SELECT id, token, mime, size FROM return_photos WHERE return_id = ?1 ORDER BY id').bind(id).all<{ id: number; token: string; mime: string; size: number }>(),
    db.prepare('SELECT * FROM supplier_rmas WHERE return_id = ?1 ORDER BY id').bind(id).all<any>(),
    db.prepare('SELECT * FROM orders WHERE id = ?1').bind(r.order_id).first<OrderRow & { payment_intent: string | null; refunded_cents: number }>(),
  ]);
  return { r, items: items.results, photos: photos.results, rmas: rmas.results, order: order! };
}

/** Emails the exact supplier(s) who shipped the returned parts. `force` = admin pressed "contact supplier". */
export async function contactSuppliers(env: Env, returnId: number, force = false) {
  const data = await loadReturn(env.DB, returnId);
  if (!data) return { emailed: 0, manual: [] as string[] };
  const { r, items, photos, order } = data;
  const site = env.SITE_URL.replace(/\/$/, '');
  const groups = new Map<string, typeof items>();
  for (const i of items) {
    const k = i.supplier || 'UNASSIGNED';
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  let emailed = 0;
  const manual: string[] = [];
  for (const [supplier, list] of groups) {
    await env.DB.prepare('INSERT OR IGNORE INTO supplier_rmas (return_id, supplier) VALUES (?1, ?2)').bind(returnId, supplier).run();
    const rma = await env.DB.prepare('SELECT * FROM supplier_rmas WHERE return_id = ?1 AND supplier = ?2').bind(returnId, supplier).first<any>();
    if (!force && rma?.status !== 'needs_contact') continue; // already contacted: never email twice automatically
    const s = await env.DB.prepare('SELECT * FROM suppliers WHERE name = ?1').bind(supplier).first<any>();
    if (!s?.returns_email || (!force && !s.auto_rma)) {
      manual.push(supplier);
      continue;
    }
    const shipTo = [order.customer_name, order.address_line1, order.address_line2, [order.city, order.province, order.postal_code].filter(Boolean).join(' '), 'Canada'].filter(Boolean);
    const partsHtml = list.map((i) => `<li>${i.qty} × <strong>${esc(i.supplier_sku || i.mpn || i.sku)}</strong> (${esc(i.name)})</li>`).join('');
    const partsText = list.map((i) => `- ${i.qty} x ${i.supplier_sku || i.mpn || i.sku} (${i.name})`).join('\n');
    const photoLinks = photos.map((p, n) => `${site}/return-photo/${p.token}`);
    const fix = r.reason === 'changed_mind' ? 'a return authorization (RMA) and return instructions for an unused part' : r.wants === 'replacement' ? 'a REPLACEMENT shipped blind to the customer (address below), or a credit' : 'a credit or refund for the part(s), and return instructions if you need the part back';
    const subject = `Return request ${returnNo(r.id)}: ${REASONS[r.reason]} · ${env.BRAND} order ${orderNo(order.id)}${order.supplier_ref ? ` / your order ${order.supplier_ref}` : ''}`;
    const html = `<p>Hello ${esc(supplier)} returns team,</p>
<p>We need help with a dropship order you shipped for us.</p>
<table cellpadding="4" style="font-size:14px">
<tr><td><strong>Our account #</strong></td><td>${esc(s.account_number ?? '—')}</td></tr>
<tr><td><strong>Your order #</strong></td><td>${esc(order.supplier_ref ?? '—')}</td></tr>
<tr><td><strong>Our reference</strong></td><td>${esc(env.BRAND)} ${orderNo(order.id)} · return ${returnNo(r.id)}</td></tr>
<tr><td><strong>Problem</strong></td><td>${esc(REASONS[r.reason])}</td></tr>
${order.tracking ? `<tr><td><strong>Original tracking</strong></td><td>${esc(order.tracking)}</td></tr>` : ''}
</table>
<p><strong>Parts:</strong></p><ul>${partsHtml}</ul>
${r.details ? `<p><strong>Customer's description:</strong> ${esc(r.details)}</p>` : ''}
${photoLinks.length ? `<p><strong>Photos:</strong> ${photoLinks.map((l, n) => `<a href="${esc(l)}">photo ${n + 1}</a>`).join(' · ')}</p>` : ''}
<p><strong>We're asking for:</strong> ${fix}.</p>
<p><strong>Ship-to (customer, blind ship, no prices or branding):</strong><br>${shipTo.map(esc).join('<br>')}</p>
<p>Please reply with the <strong>RMA number</strong> and next steps. Thank you.</p>`;
    const text = `Return request ${returnNo(r.id)} - ${REASONS[r.reason]}\nOur account #: ${s.account_number ?? '-'}\nYour order #: ${order.supplier_ref ?? '-'}\nOur reference: ${env.BRAND} ${orderNo(order.id)} / ${returnNo(r.id)}\n\nParts:\n${partsText}\n${r.details ? `\nCustomer's description: ${r.details}\n` : ''}${photoLinks.length ? `\nPhotos:\n${photoLinks.join('\n')}\n` : ''}\nWe're asking for: ${fix}.\n\nShip-to (blind):\n${shipTo.join('\n')}\n\nPlease reply with the RMA number and next steps.`;
    const outboxId = await sendMail(env, `supplier_rma_${r.id}_${s.id}_${Date.now()}`, s.returns_email, subject, html, text);
    await env.DB.prepare("UPDATE supplier_rmas SET status = 'emailed', outbox_id = ?1, emailed_at = datetime('now') WHERE return_id = ?2 AND supplier = ?3")
      .bind(outboxId, returnId, supplier).run();
    emailed++;
  }
  if (emailed) await env.DB.prepare("UPDATE returns SET status = 'sent_to_supplier', updated_at = datetime('now') WHERE id = ?1 AND status IN ('requested','approved')").bind(returnId).run();
  return { emailed, manual };
}

export async function notifyNewReturn(env: Env, returnId: number) {
  const data = await loadReturn(env.DB, returnId);
  if (!data) return;
  const { r, items, order } = data;
  const list = items.map((i) => `<li>${i.qty} × ${esc(i.name)} (${esc(i.sku)})</li>`).join('');
  const auto = AUTO_REASONS.includes(r.reason);
  await sendMail(env, `return_received_${r.id}`, r.email, `We received your return request ${returnNo(r.id)}`,
    `<h1 style="font-size:20px;margin:0 0 10px">We received your request ${returnNo(r.id)}</h1><p>Order ${orderNo(order.id)} · ${esc(REASONS[r.reason])} · you asked for a <strong>${r.wants === 'refund' ? 'refund' : 'replacement'}</strong>.</p><ul>${list}</ul><p>${auto ? "We've already contacted our supplier to fix this. We'll email you as soon as it's resolved, usually within 1–3 business days." : "We'll review it and email you return instructions within 1 business day."}</p><p style="color:#566070;font-size:13px">Please keep the part and its packaging until we tell you what to do with it.</p>`,
    `We received your return request ${returnNo(r.id)} for order ${orderNo(order.id)} (${REASONS[r.reason]}). ${auto ? "We've already contacted our supplier." : "We'll email you return instructions within 1 business day."} Please keep the part and packaging for now.`, r.customer_id);
  if (env.OWNER_EMAIL) {
    const rmas = await env.DB.prepare('SELECT supplier, status FROM supplier_rmas WHERE return_id = ?1').bind(r.id).all<any>();
    const sup = rmas.results.map((x) => `${esc(x.supplier)}: ${x.status === 'emailed' ? 'emailed automatically' : '<strong style="color:#9b1c2e">CONTACT MANUALLY</strong>'}`).join('<br>') || (auto ? '' : 'Waiting for your approval (changed mind)');
    await sendMail(env, `owner_return_${r.id}`, env.OWNER_EMAIL, `Return ${returnNo(r.id)}: ${REASONS[r.reason]} (order ${orderNo(order.id)})`,
      `<h1 style="font-size:20px;margin:0 0 10px">Return ${returnNo(r.id)}</h1><p>${esc(r.email)} · order ${orderNo(order.id)} · ${esc(REASONS[r.reason])} · wants ${r.wants}</p><ul>${list}</ul><p>${sup}</p><p><a href="${env.SITE_URL}/admin/returns/${r.id}">Open the return</a></p>`,
      `Return ${returnNo(r.id)} from ${r.email}, order ${orderNo(order.id)}: ${REASONS[r.reason]}. Open: ${env.SITE_URL}/admin/returns/${r.id}`);
  }
}

export async function emailCustomerResolution(env: Env, r: RetRow, kind: 'approved' | 'replaced' | 'refunded' | 'denied', note: string, amountCents = 0) {
  const map = {
    approved: [`Your return ${returnNo(r.id)} is approved`, `<p>Your return is approved. ${esc(note)}</p><p>Please don't ship anything until you have the instructions above.</p>`],
    replaced: [`Your replacement for ${returnNo(r.id)} is on the way`, `<p>Good news: a replacement is being sent to you. ${esc(note)}</p><p>You'll get tracking as soon as it ships.</p>`],
    refunded: [`Refund issued for ${returnNo(r.id)}`, `<p>We refunded <strong>${money(amountCents)}</strong> to your original payment method. Banks usually show it within 5–10 business days. ${esc(note)}</p>`],
    denied: [`About your return request ${returnNo(r.id)}`, `<p>We couldn't approve this return. ${esc(note)}</p><p>Reply to this email if you have questions.</p>`],
  } as const;
  const [subject, body] = map[kind];
  await sendMail(env, `return_${kind}_${r.id}_${Date.now()}`, r.email, subject, `<h1 style="font-size:20px;margin:0 0 10px">${subject}</h1>${body}`, `${subject}. ${note}`, r.customer_id);
}

/** Refunds through Stripe. Never more than what was paid minus earlier refunds. */
export async function refundOrder(env: Env, orderId: number, amountCents: number) {
  const o = await env.DB.prepare('SELECT total_cents, refunded_cents, payment_intent FROM orders WHERE id = ?1').bind(orderId).first<{ total_cents: number | null; refunded_cents: number; payment_intent: string | null }>();
  if (!o || o.total_cents == null) throw new Error('Order has no payment to refund.');
  if (!o.payment_intent) throw new Error('No Stripe payment on this order. Refund it in the Stripe dashboard.');
  const left = o.total_cents - o.refunded_cents;
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error('Enter a refund amount above $0.');
  if (amountCents > left) throw new Error(`You can refund at most ${money(left)} (already refunded ${money(o.refunded_cents)}).`);
  if (!env.STRIPE_SECRET_KEY) throw new Error('Stripe is not set up.');
  // Reserve the amount first so two clicks can't refund twice.
  const reserve = await env.DB.prepare('UPDATE orders SET refunded_cents = refunded_cents + ?1 WHERE id = ?2 AND refunded_cents + ?1 <= total_cents').bind(amountCents, orderId).run();
  if (!reserve.meta.changes) throw new Error('Refund would exceed the amount paid.');
  try {
    const refund = await stripePost<{ id: string }>(env.STRIPE_SECRET_KEY, 'refunds', { payment_intent: o.payment_intent, amount: amountCents }, env.STRIPE_API_BASE || undefined);
    return refund.id;
  } catch (e) {
    await env.DB.prepare('UPDATE orders SET refunded_cents = refunded_cents - ?1 WHERE id = ?2').bind(amountCents, orderId).run();
    throw e;
  }
}
