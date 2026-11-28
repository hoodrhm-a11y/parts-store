import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';

export type Cart = Record<string, number>; // sku -> qty

const MAX_QTY = 20;

export function readCart(c: Context): Cart {
  const raw = getCookie(c, 'cart');
  if (!raw) return {};
  try {
    const parsed = JSON.parse(atob(raw)) as Cart;
    const cart: Cart = {};
    for (const [sku, qty] of Object.entries(parsed)) {
      const n = Math.floor(Number(qty));
      if (/^[A-Z0-9-]{1,40}$/.test(sku) && n > 0) cart[sku] = Math.min(n, MAX_QTY);
    }
    return cart;
  } catch {
    return {};
  }
}

export function writeCart(c: Context, cart: Cart) {
  setCookie(c, 'cart', btoa(JSON.stringify(cart)), {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(c.req.url).protocol === 'https:',
    maxAge: 60 * 60 * 24 * 30,
  });
}

export const cartCount = (cart: Cart) => Object.values(cart).reduce((a, b) => a + b, 0);

export const clampQty = (v: unknown) => Math.max(0, Math.min(MAX_QTY, Math.floor(Number(v) || 0)));
