import type { Child } from 'hono/jsx';
import { DEPARTMENTS } from './types';
import { Ui } from './icons';
import { jsonLd } from './seo';

export type SeoOpts = { canonical?: string; noindex?: boolean; ogImage?: string; ogType?: string; schema?: unknown[] };

/** Hex-nut logo mark: red nut, "KPX" in the hole. */
const HexMark = (p: { dark?: boolean }) => (
  <svg class="logo-mark" width="44" height="47" viewBox="0 0 80 86" aria-hidden="true">
    <polygon points="40,4 76,24 76,62 40,82 4,62 4,24" fill="#D7263D" />
    <circle cx="40" cy="43" r="22" fill={p.dark ? '#16181d' : '#fff'} />
    <text x="40" y="50" text-anchor="middle" font-family="'Space Grotesk', Inter, sans-serif" font-weight="700" font-size="19" fill={p.dark ? '#FFB547' : '#16181D'}>KPX</text>
  </svg>
);

/** "KPX Supply": first word bold, the rest in the accent colour. */
const BrandName = (p: { brand: string }) => {
  const i = p.brand.indexOf(' ');
  return i > 0
    ? <span class="logo-text">{p.brand.slice(0, i)} <span class="logo-accent">{p.brand.slice(i + 1)}</span></span>
    : <span class="logo-text">{p.brand}</span>;
};

export const Layout = (props: { brand: string; theme?: string; title: string; cartCount: number; children: Child; q?: string; description?: string; active?: string } & SeoOpts & { customer?: { email: string; trade_status: string } | null }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{props.title} | {props.brand}</title>
      {props.description ? <meta name="description" content={props.description} /> : null}
      {props.noindex ? <meta name="robots" content="noindex, follow" /> : null}
      {props.canonical ? <link rel="canonical" href={props.canonical} /> : null}
      <meta property="og:site_name" content={props.brand} />
      <meta property="og:title" content={`${props.title} | ${props.brand}`} />
      <meta property="og:type" content={props.ogType ?? 'website'} />
      {props.canonical ? <meta property="og:url" content={props.canonical} /> : null}
      {props.description ? <meta property="og:description" content={props.description} /> : null}
      {props.ogImage ? <meta property="og:image" content={props.ogImage} /> : null}
      <meta name="twitter:card" content={props.ogImage ? 'summary_large_image' : 'summary'} />
      {(props.schema ?? []).map((s) => <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(s) }}></script>)}
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@600;700&display=swap" rel="stylesheet" />
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png" />
      <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      <meta name="theme-color" content="#16181d" />
      <link rel="stylesheet" href="/styles.css" />
      <script src="/app.js" defer></script>
    </head>
    <body data-theme={props.theme ?? 'maple'}>
      <a class="skip" href="#main">Skip to content</a>
      <div class="strip">
        <div class="wrap strip-inner">
          <span class="strip-item"><Ui.maple /> Canadian-owned · ships from Canada</span>
          <span class="strip-item"><Ui.truck /> Free shipping over $99</span>
          <span class="strip-item hide-sm"><Ui.shield /> Fit guarantee on every part</span>
        </div>
      </div>
      <header class="site-header">
        <div class="wrap header-inner">
          <details class="mobile-menu">
            <summary aria-label="Menu"><Ui.menu /></summary>
            <nav class="mobile-nav" aria-label="Mobile">
              {Object.entries(DEPARTMENTS).map(([k, d]) => <a href={`/d/${k}`}>{d.name}</a>)}
              <a href="/pages/trade">Contractors</a>
              <a href="/find">AI part finder</a>
              <a href="/request">Can't find a part?</a>
              <a href="/pages/contact">Contact</a>
            </nav>
          </details>
          <a href="/" class="logo" aria-label={`${props.brand} home`}>
            <HexMark />
            <BrandName brand={props.brand} />
          </a>
          <form class="header-search" action="/search" method="get" role="search">
            <label for="hq" class="sr-only">Search parts</label>
            <span class="search-icon"><Ui.search /></span>
            <input id="hq" name="q" type="search" value={props.q ?? ''} placeholder="Search part #, model # or specs" autocomplete="off" />
            <button type="submit">Search</button>
          </form>
          <div class="header-actions">
            <a href="/account" class="help-link account-link">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
              <span class="hide-sm"><small>{props.customer ? (props.customer.trade_status === 'approved' ? 'Trade account' : 'Signed in') : 'Contractor?'}</small>{props.customer ? 'My account' : 'Sign in'}</span>
            </a>
            <a href="/request" class="help-link hide-md">
              <Ui.chat />
              <span><small>Need help?</small>Find my part</span>
            </a>
            <a href="/cart" class="cart-link" aria-label={`Cart, ${props.cartCount} items`}>
              <Ui.cart />
              {props.cartCount > 0 ? <span class="cart-count" aria-hidden="true">{props.cartCount}</span> : null}
              <span class="hide-sm">Cart</span>
            </a>
          </div>
        </div>
        <nav class="dept-nav" aria-label="Departments">
          <div class="wrap dept-nav-inner">
            {Object.entries(DEPARTMENTS).map(([k, d]) => (
              <a href={`/d/${k}`} class={props.active === k ? 'active' : ''} aria-current={props.active === k ? 'page' : undefined}>{d.name}</a>
            ))}
            <a href="/pages/trade">Contractors</a>
            <a href="/find" class="nav-accent">AI part finder</a>
          </div>
        </nav>
      </header>
      <main id="main">{props.children}</main>
      <footer class="site-footer">
        <div class="wrap footer-top">
          <div class="footer-cta">
            <h2>Can't find your part?</h2>
            <p>Send us the part or model number. We'll track it down and email you.</p>
          </div>
          <a class="btn btn-primary btn-lg" href="/request">Ask a parts expert</a>
        </div>
        <div class="wrap footer-grid">
          <div>
            <div class="footer-brand"><HexMark dark /><BrandName brand={props.brand} /></div>
            <p>HVAC, appliance and auto parts, shipped from Canada.</p>
            <p><a class="footer-email" href="mailto:support@kpxsupply.ca"><Ui.mail /> support@kpxsupply.ca</a></p>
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
        <div class="wrap footer-bottom">
          <span>© {new Date().getFullYear()} {props.brand}. Prices in CAD.</span>
          <span>Secure checkout by Stripe</span>
        </div>
      </footer>
    </body>
  </html>
);
