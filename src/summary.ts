import { money, type Env } from './types';
import { brandHtml, orderNo, sendOutbox } from './orders';

const TZ = 'America/Toronto';

/** UTC "YYYY-MM-DD HH:MM:SS" bounds of a calendar day in Toronto (handles daylight saving). */
export function torontoDay(daysAgo: number, now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const todayLocal = fmt.format(now); // YYYY-MM-DD
  const base = new Date(`${todayLocal}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() - daysAgo);
  const day = base.toISOString().slice(0, 10);
  const offsetAt = (d: Date) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'longOffset' }).formatToParts(d);
    const m = (parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-05:00').match(/GMT([+-])(\d{2}):(\d{2})/);
    return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : -300;
  };
  const startUtc = (local: string) => {
    const guess = new Date(`${local}T00:00:00Z`);
    return new Date(guess.getTime() - offsetAt(guess) * 60000);
  };
  const next = new Date(`${day}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const sql = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');
  return { label: day, from: sql(startUtc(day)), to: sql(startUtc(next.toISOString().slice(0, 10))) };
}

export async function buildSummary(env: Env, daysAgo = 1) {
  const db = env.DB;
  const d = torontoDay(daysAgo);
  const [sales, lines, waiting, late, requests, missed, ai, failed, rets, inbox] = await Promise.all([
    db.prepare("SELECT COUNT(*) n, COALESCE(SUM(total_cents),0) total, COALESCE(SUM(subtotal_cents),0) parts FROM orders WHERE paid_at >= ?1 AND paid_at < ?2 AND status != 'pending'").bind(d.from, d.to).first<any>(),
    db.prepare("SELECT COALESCE(SUM(CASE WHEN oi.cost_cents IS NOT NULL THEN (oi.price_cents - oi.cost_cents) * oi.qty END),0) profit, SUM(CASE WHEN oi.cost_cents IS NULL THEN oi.qty ELSE 0 END) unknown FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.paid_at >= ?1 AND o.paid_at < ?2 AND o.status != 'pending' AND o.status != 'cancelled'").bind(d.from, d.to).first<any>(),
    db.prepare("SELECT id, customer_name, province, total_cents, paid_at FROM orders WHERE status = 'paid' ORDER BY paid_at").all<any>(),
    db.prepare("SELECT id, customer_name, ordered_at FROM orders WHERE status = 'ordered_from_supplier' AND ordered_at < datetime('now','-3 days') ORDER BY ordered_at").all<any>(),
    db.prepare('SELECT part_number, details, customer_type, province FROM part_requests WHERE created_at >= ?1 AND created_at < ?2 ORDER BY id').bind(d.from, d.to).all<any>(),
    db.prepare('SELECT query, COUNT(*) n FROM search_log WHERE results = 0 AND created_at >= ?1 AND created_at < ?2 GROUP BY lower(query) ORDER BY n DESC LIMIT 10').bind(d.from, d.to).all<any>(),
    db.prepare('SELECT COUNT(*) n FROM ai_log WHERE created_at >= ?1 AND created_at < ?2').bind(d.from, d.to).first<any>(),
    db.prepare("SELECT COUNT(*) n FROM email_outbox WHERE status IN ('failed','not_configured') AND kind NOT LIKE 'daily_summary%'").first<any>(),
    db.prepare("SELECT r.id, r.reason, (SELECT COUNT(*) FROM supplier_rmas sr WHERE sr.return_id = r.id AND sr.status = 'needs_contact') manual FROM returns r WHERE r.status NOT IN ('refunded','replaced','denied') ORDER BY r.id").all<any>(),
    db.prepare("SELECT from_email, order_id, note FROM inbound_emails WHERE result = 'needs_you' AND created_at >= ?1 AND created_at < ?2 ORDER BY id").bind(d.from, d.to).all<any>(),
  ]);
  return {
    day: d.label,
    orders: sales?.n ?? 0, revenue: sales?.total ?? 0, partsRevenue: sales?.parts ?? 0,
    profit: lines?.profit ?? 0, unknownCostItems: lines?.unknown ?? 0,
    waiting: waiting.results, late: late.results, requests: requests.results, missed: missed.results,
    aiQuestions: ai?.n ?? 0, failedEmails: failed?.n ?? 0, openReturns: rets.results, supplierEmails: inbox.results,
  };
}

export type Summary = Awaited<ReturnType<typeof buildSummary>>;

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function summaryEmail(env: Env, s: Summary) {
  const admin = `${env.SITE_URL}/admin/`;
  const stat = (label: string, value: string) => `<td style="padding:12px;background:#f5f7fa;border-radius:8px;text-align:center"><div style="font-size:22px;font-weight:bold">${value}</div><div style="font-size:12px;color:#566070">${label}</div></td>`;
  const list = (title: string, items: string[], empty: string) => `<h2 style="font-size:16px;margin:20px 0 6px">${title}</h2>${items.length ? `<ul style="margin:0;padding-left:18px">${items.map((i) => `<li style="margin:3px 0">${i}</li>`).join('')}</ul>` : `<p style="margin:0;color:#566070">${empty}</p>`}`;
  const action = s.waiting.length + s.late.length + s.openReturns.length + s.supplierEmails.length;
  const html = `<!doctype html><html><body style="margin:0;background:#f5f7fa;font-family:Arial,Helvetica,sans-serif;color:#16181d">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:12px">
<tr><td style="background:#16181d;color:#fff;padding:18px 24px;font-size:18px;font-weight:bold">${brandHtml(env.BRAND)} · Daily summary for ${esc(s.day)}</td></tr>
<tr><td style="padding:24px">
${action ? `<p style="background:#fff1d6;color:#7a4b00;padding:12px;border-radius:8px;font-weight:bold;margin:0 0 16px">${action} item(s) need you today.</p>` : `<p style="background:#e7f6ee;color:#0e5a2b;padding:12px;border-radius:8px;font-weight:bold;margin:0 0 16px">Nothing waiting on you.</p>`}
<table role="presentation" width="100%" cellpadding="0" cellspacing="6"><tr>${stat('Orders', String(s.orders))}${stat('Sales (with tax + shipping)', money(s.revenue))}${stat('Profit on parts*', money(s.profit))}</tr></table>
<p style="font-size:12px;color:#566070;margin:6px 0 0">*Selling price minus supplier cost, before card fees and ads.${s.unknownCostItems ? ` ${s.unknownCostItems} item(s) had no cost entered, so they're not counted.` : ''}</p>
${list('Orders to send to the supplier', s.waiting.map((o) => `<a href="${esc(env.SITE_URL)}/admin/orders/${o.id}">${orderNo(o.id)}</a> · ${esc(o.customer_name)} · ${esc(o.province)} · ${money(o.total_cents ?? 0)}`), 'None.')}
${s.late.length ? list('Ordered over 3 days ago but no tracking yet (check the supplier)', s.late.map((o) => `<a href="${esc(env.SITE_URL)}/admin/orders/${o.id}">${orderNo(o.id)}</a> · ${esc(o.customer_name)} · ordered ${esc(o.ordered_at)}`), '') : ''}
${s.openReturns.length ? list('Open returns', s.openReturns.map((r: any) => `<a href="${esc(env.SITE_URL)}/admin/returns/${r.id}">R-${1000 + r.id}</a> · ${esc(r.reason)}${r.manual ? ' · <strong style="color:#9b1c2e">contact supplier manually</strong>' : ''}`), '') : ''}
${s.supplierEmails.length ? list('Supplier emails that need you (no tracking found)', s.supplierEmails.map((m: any) => `${esc(m.from_email)}${m.order_id ? ` · <a href="${esc(env.SITE_URL)}/admin/orders/${m.order_id}">${orderNo(m.order_id)}</a>` : ''} · ${esc(m.note)}`), '') : ''}
${list('New part requests', s.requests.map((r) => `<strong>${esc(r.part_number)}</strong>${r.details ? ` · ${esc(r.details).slice(0, 80)}` : ''} · ${esc(r.customer_type)} · ${esc(r.province ?? '')}`), 'None yesterday.')}
${list('Searches with no results (parts to add)', s.missed.map((m) => `${esc(m.query)} (${m.n}×)`), 'None yesterday.')}
<p style="margin:20px 0 0;color:#566070;font-size:14px">AI part finder questions: ${s.aiQuestions}${s.failedEmails ? ` · <strong style="color:#9b1c2e">${s.failedEmails} customer email(s) not sent</strong>` : ''}</p>
<p style="margin:20px 0 0"><a href="${esc(admin)}" style="display:inline-block;background:#d7263d;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Open dashboard</a></p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [
    `${env.BRAND} daily summary for ${s.day}`,
    action ? `${action} item(s) need you today.` : 'Nothing waiting on you.',
    `Orders: ${s.orders} · Sales: ${money(s.revenue)} · Profit on parts: ${money(s.profit)}${s.unknownCostItems ? ` (${s.unknownCostItems} item(s) without cost not counted)` : ''}`,
    '', 'Orders to send to the supplier:', ...(s.waiting.length ? s.waiting.map((o) => `- ${orderNo(o.id)} ${o.customer_name ?? ''} ${o.province ?? ''}`) : ['- None']),
    ...(s.late.length ? ['', 'Ordered 3+ days ago, no tracking:', ...s.late.map((o) => `- ${orderNo(o.id)} ${o.customer_name ?? ''}`)] : []),
    ...(s.openReturns.length ? ['', 'Open returns:', ...s.openReturns.map((r: any) => `- R-${1000 + r.id} ${r.reason}${r.manual ? ' (contact supplier manually)' : ''}`)] : []),
    ...(s.supplierEmails.length ? ['', 'Supplier emails that need you:', ...s.supplierEmails.map((m: any) => `- ${m.from_email}${m.order_id ? ` ${orderNo(m.order_id)}` : ''}: ${m.note}`)] : []),
    '', 'New part requests:', ...(s.requests.length ? s.requests.map((r) => `- ${r.part_number} (${r.customer_type})`) : ['- None']),
    '', 'Searches with no results:', ...(s.missed.length ? s.missed.map((m) => `- ${m.query} (${m.n}x)`) : ['- None']),
    '', `Dashboard: ${admin}`,
  ].join('\n');
  return { subject: `${env.BRAND} daily summary ${s.day}: ${s.orders} order(s), ${action} need your attention`, html, text };
}

/** Queues and sends the summary once per day. `force` resends (used by the admin "Send now" button). */
export async function sendDailySummary(env: Env, force = false) {
  if (!env.OWNER_EMAIL) return { status: 'skipped', reason: 'OWNER_EMAIL not set' };
  const s = await buildSummary(env, 1);
  const kind = `daily_summary_${s.day}`;
  if (!force) {
    const done = await env.DB.prepare("SELECT 1 FROM email_outbox WHERE kind = ?1 AND status = 'sent'").bind(kind).first();
    if (done) return { status: 'skipped', reason: 'already sent' };
  }
  const e = summaryEmail(env, s);
  const row = await env.DB.prepare('INSERT INTO email_outbox (order_id, kind, to_email, subject, html, text) VALUES (NULL, ?1, ?2, ?3, ?4, ?5) RETURNING id')
    .bind(kind, env.OWNER_EMAIL, e.subject, e.html, e.text)
    .first<{ id: number }>();
  if (row) await sendOutbox(env, env.DB, row.id);
  return { status: 'queued', id: row?.id };
}
