import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Env, Product } from './types';
import { sendOutbox } from './orders';

export type Customer = {
  id: number; email: string; name: string | null; company: string | null; phone: string | null;
  business_number: string | null; licence: string | null; trade_type: string | null; province: string | null;
  trade_status: 'none' | 'pending' | 'approved' | 'rejected'; trade_note: string | null;
  applied_at: string | null; decided_at: string | null; created_at: string;
};

export const SESSION_COOKIE = 'sid';
const SESSION_DAYS = 30;
const LINK_MINUTES = 20;
const LINKS_PER_HOUR = 5;

const enc = new TextEncoder();
export async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const randomToken = () => {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const sqlTime = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');

export const normEmail = (e: unknown) => String(e ?? '').trim().toLowerCase().slice(0, 200);
export const validEmail = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(e);

export const isTrade = (c: Context<any>) => (c.get('customer') as Customer | null)?.trade_status === 'approved';

/** Price this viewer pays. The ONLY place prices are decided (cards, cart and checkout all use it). */
export const unitPrice = (p: Pick<Product, 'price_cents'> & { trade_price_cents?: number | null }, trade: boolean) =>
  trade && p.trade_price_cents != null && p.trade_price_cents > 0 && p.trade_price_cents < p.price_cents ? p.trade_price_cents : p.price_cents;

export async function loadCustomer(c: Context<any>): Promise<Customer | null> {
  const raw = getCookie(c, SESSION_COOKIE);
  if (!raw || raw.length > 100) return null;
  return (c.env as Env).DB.prepare(
    "SELECT cu.* FROM sessions s JOIN customers cu ON cu.id = s.customer_id WHERE s.session_hash = ?1 AND s.expires_at > datetime('now')",
  ).bind(await sha256(raw)).first<Customer>();
}

/** Creates a one-time login link and emails it. Always behaves the same whether or not the email exists. */
export async function requestLoginLink(env: Env, email: string): Promise<'sent' | 'limited' | 'not_configured'> {
  const recent = await env.DB.prepare("SELECT COUNT(*) n FROM login_tokens WHERE email = ?1 AND created_at > datetime('now','-1 hour')").bind(email).first<{ n: number }>();
  if ((recent?.n ?? 0) >= LINKS_PER_HOUR) return 'limited';
  const token = randomToken();
  await env.DB.prepare('INSERT INTO login_tokens (token_hash, email, expires_at) VALUES (?1, ?2, ?3)')
    .bind(await sha256(token), email, sqlTime(new Date(Date.now() + LINK_MINUTES * 60000))).run();
  const link = `${env.SITE_URL.replace(/\/$/, '')}/account/verify?token=${encodeURIComponent(token)}`;
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;background:#f5f7fa;padding:24px"><div style="max-width:520px;margin:auto;background:#fff;border-radius:12px;padding:24px"><h1 style="font-size:20px;margin:0 0 12px">Sign in to ${env.BRAND}</h1><p>Click the button to sign in. The link works once and expires in ${LINK_MINUTES} minutes.</p><p><a href="${link}" style="display:inline-block;background:#d7263d;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Sign in</a></p><p style="color:#566070;font-size:13px">If you didn't ask for this, ignore this email. Nobody can sign in without the link.</p></div></body></html>`;
  const row = await env.DB.prepare('INSERT INTO email_outbox (order_id, kind, to_email, subject, html, text) VALUES (NULL, ?1, ?2, ?3, ?4, ?5) RETURNING id')
    .bind('login_link', email, `Your sign-in link for ${env.BRAND}`, html, `Sign in to ${env.BRAND}: ${link}\nThe link works once and expires in ${LINK_MINUTES} minutes.`)
    .first<{ id: number }>();
  if (row) await sendOutbox(env, env.DB, row.id);
  const st = row ? await env.DB.prepare('SELECT status FROM email_outbox WHERE id = ?1').bind(row.id).first<{ status: string }>() : null;
  return st?.status === 'not_configured' ? 'not_configured' : 'sent';
}

/** Uses a login link: single use, not expired. Creates the account on first sign-in and starts a session. */
export async function verifyLoginLink(c: Context<any>, token: string): Promise<Customer | null> {
  if (!token || token.length > 100) return null;
  const hash = await sha256(token);
  const used = await (c.env as Env).DB.prepare("UPDATE login_tokens SET used_at = datetime('now') WHERE token_hash = ?1 AND used_at IS NULL AND expires_at > datetime('now') RETURNING email")
    .bind(hash).first<{ email: string }>();
  if (!used) return null;
  return startSession(c, used.email);
}

/** Creates the account on first sign-in (if needed) and starts a 30-day session. */
export async function startSession(c: Context<any>, email: string): Promise<Customer | null> {
  await (c.env as Env).DB.prepare('INSERT INTO customers (email) VALUES (?1) ON CONFLICT(email) DO NOTHING').bind(email).run();
  const cust = await (c.env as Env).DB.prepare("UPDATE customers SET last_login_at = datetime('now') WHERE email = ?1 RETURNING *").bind(email).first<Customer>();
  if (!cust) return null;
  const sid = randomToken();
  await (c.env as Env).DB.prepare('INSERT INTO sessions (session_hash, customer_id, expires_at) VALUES (?1, ?2, ?3)')
    .bind(await sha256(sid), cust.id, sqlTime(new Date(Date.now() + SESSION_DAYS * 86400000))).run();
  setCookie(c, SESSION_COOKIE, sid, {
    path: '/', httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:', maxAge: SESSION_DAYS * 86400,
  });
  return cust;
}

export async function signOut(c: Context<any>) {
  const raw = getCookie(c, SESSION_COOKIE);
  if (raw) await (c.env as Env).DB.prepare('DELETE FROM sessions WHERE session_hash = ?1').bind(await sha256(raw)).run();
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

/** Emails tied to a customer (trade decisions). Queued in the outbox like order emails. */
export async function emailCustomer(env: Env, cust: Customer, kind: string, subject: string, bodyHtml: string, text: string) {
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;background:#f5f7fa;padding:24px"><div style="max-width:560px;margin:auto;background:#fff;border-radius:12px;padding:24px">${bodyHtml}</div></body></html>`;
  const row = await env.DB.prepare('INSERT INTO email_outbox (order_id, customer_id, kind, to_email, subject, html, text) VALUES (NULL, ?1, ?2, ?3, ?4, ?5, ?6) RETURNING id')
    .bind(cust.id, kind, cust.email, subject, html, text).first<{ id: number }>();
  if (row) await sendOutbox(env, env.DB, row.id);
}

/** Constant-time string comparison (password checks). */
export async function sameSecret(a: string, b: string) {
  const [x, y] = await Promise.all([sha256(`k:${a}`), sha256(`k:${b}`)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}
