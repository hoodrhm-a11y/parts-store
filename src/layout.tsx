import type { Child } from 'hono/jsx';
import { DEPARTMENTS } from './types';

export const Layout = (props: { brand: string; title: string; cartCount: number; children: Child; q?: string; description?: string }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{props.title} | {props.brand}</title>
      {props.description ? <meta name="description" content={props.description} /> : null}
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@600;700&display=swap" rel="stylesheet" />
      <link rel="stylesheet" href="/styles.css" />
    </head>
    <body>
      <a class="skip" href="#main">Skip to content</a>
      <div class="strip">
        <div class="wrap strip-inner">
          <span>Shipped from Canada · No border fees · Prices in CAD</span>
          <span>Free shipping on orders over $99</span>
        </div>
      </div>
      <header class="site-header">
        <div class="wrap header-inner">
          <a href="/" class="logo">
            <span class="logo-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z" /></svg>
            </span>
            <span class="logo-text">{props.brand}</span>
          </a>
          <form class="header-search" action="/search" method="get" role="search">
            <label for="hq" class="sr-only">Search parts</label>
            <input id="hq" name="q" type="search" value={props.q ?? ''} placeholder="Part #, model #, or specs" />
            <button type="submit">Search</button>
          </form>
          <a href="/cart" class="cart-link" aria-label={`Cart, ${props.cartCount} items`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="20" r="1.5" /><circle cx="18" cy="20" r="1.5" /><path d="M2 3h3l2.7 12.4a2 2 0 0 0 2 1.6h8.6a2 2 0 0 0 2-1.6L22 7H6" /></svg>
            Cart ({props.cartCount})
          </a>
        </div>
        <nav class="wrap dept-nav" aria-label="Departments">
          {Object.entries(DEPARTMENTS).map(([k, d]) => <a href={`/d/${k}`}>{d.name}</a>)}
          <a href="/pages/trade">Contractors</a>
          <a href="/request">Can't find a part?</a>
        </nav>
      </header>
      <main id="main">{props.children}</main>
      <footer class="site-footer">
        <div class="wrap footer-grid">
          <div>
            <div class="footer-brand">{props.brand}</div>
            <p>Canadian parts supply.</p>
            <p class="muted-light">[BUSINESS ADDRESS] · GST/HST [NUMBER]</p>
          </div>
          <div>
            <h2>Shop</h2>
            {Object.entries(DEPARTMENTS).map(([k, d]) => <a href={`/d/${k}`}>{d.name}</a>)}
          </div>
          <div>
            <h2>Help</h2>
            <a href="/pages/shipping">Shipping</a>
            <a href="/pages/returns">Returns &amp; fit guarantee</a>
            <a href="/request">Find a part for me</a>
            <a href="/pages/contact">Contact</a>
          </div>
          <div>
            <h2>Company</h2>
            <a href="/pages/about">About us</a>
            <a href="/pages/trade">Trade accounts</a>
            <a href="/pages/privacy">Privacy policy</a>
          </div>
        </div>
      </footer>
    </body>
  </html>
);
