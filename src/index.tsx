import { Hono } from 'hono';
import type { Context } from 'hono';
import { basicAuth } from 'hono/basic-auth';
import { Layout, type SeoOpts } from './layout';
import { abs, breadcrumbSchema, merchantFeed, oemNumbers, productSchema, productsReplacing, robotsTxt, siteSchema, sitemapIndexXml, sitemapUrls, sitemapXml, SITEMAP_CHUNK } from './seo';
import { DEPARTMENTS, money, type Env, type Product } from './types';
import { searchProducts, logSearch } from './search';
import { readCart, writeCart, cartCount, clampQty, type Cart } from './cart';
import { sendSupplierOrders, poStatus } from './purchasing';
import { emailHandler, recordShipment } from './inbound';
import { stripePost, verifyStripeSignature } from './stripe';
import { ContentPage, PAGES } from './pages';
import { PartIcon, DEPT_TINT, Ui } from './icons';
import { diagnose, readLabel, labelQuery } from './ai';
import { EQUIPMENT, EquipmentArt } from './equipment';
import { COLUMNS, COLUMN_HELP, MAX_ROWS, exportRows, reindexAll, upsertProducts, validateRows } from './catalog';
import { parseCsv, toCsv } from './csv';
import { buildSummary, sendDailySummary, summaryEmail } from './summary';
import { AUTO_REASONS, MAX_PHOTOS, MAX_PHOTO_BYTES, REASONS, RETURN_STATUS, RETURN_WINDOW_DAYS, contactSuppliers, emailCustomerResolution, loadReturn, notifyNewReturn, photoMime, photoToken, refundOrder, returnNo } from './returns';
import { emailCustomer, isTrade, loadCustomer, normEmail, requestLoginLink, sameSecret, sha256, signOut, startSession, unitPrice, validEmail, verifyLoginLink, type Customer } from './accounts';
import { CARRIERS, STATUS_LABEL, addressLines, canMove, loadOrder, nextSteps, notify, orderNo, sendOutbox, supplierOrderText, trackingLink, type ItemRow } from './orders';

type AppEnv = { Bindings: Env; Variables: { customer: Customer | null } };
const app = new Hono<AppEnv>();

// One address only: www.<domain> and the old *.workers.dev address send visitors (and Google)
// to SITE_URL with a permanent redirect. POSTs (e.g. Stripe webhooks) are never redirected.
app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  const home = new URL(c.env.SITE_URL);
  const m = c.req.method;
  if ((m === 'GET' || m === 'HEAD') && url.host !== home.host && (url.host === `www.${home.host}` || url.host.endsWith('.workers.dev')) && !home.host.endsWith('.workers.dev')) {
    return c.redirect(`${home.origin}${url.pathname}${url.search}`, 301);
  }
  await next();
});

// Who is signed in (if anyone). One small lookup, only when a session cookie is present.
app.use('*', async (c, next) => {
  c.set('customer', await loadCustomer(c));
  await next();
});

const PRIVATE_PATHS = /^\/(admin|cart|checkout|search|request|order|supplier|find\/photo)(\/|$)/;

const page = (c: Context<AppEnv>, title: string, body: any, opts: { q?: string; description?: string; active?: string; cartCount?: number } & SeoOpts = {}) => {
  // Never index private pages, form results (POST) or filtered views.
  const noindex = opts.noindex || c.req.method !== 'GET' || PRIVATE_PATHS.test(new URL(c.req.url).pathname);
  return c.html(
    <Layout brand={c.env.BRAND} theme={c.env.THEME} title={title} cartCount={opts.cartCount ?? cartCount(readCart(c))} q={opts.q} description={opts.description} active={opts.active} customer={c.get('customer')}
      canonical={noindex ? undefined : opts.canonical} noindex={noindex} ogImage={opts.ogImage} ogType={opts.ogType} schema={noindex ? [] : opts.schema}>
      {body}
    </Layout>,
  );
};

/** "Order today, ships by Tue, Dec 2" from a range like "1-3" business days. */
function shipBy(range: string, from = new Date()) {
  let days = Number(range.split('-').pop()) || 3;
  const d = new Date(from);
  while (days > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) days--;
  }
  return d.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

const PartImage = ({ p, size }: { p: Product; size?: number }) =>
  p.image_url ? <img src={p.image_url} alt="" loading="lazy" /> : <span class={`part-art ${DEPT_TINT[p.department] ?? ''}`}><PartIcon category={p.category} size={size ?? 72} /></span>;

const specsOf = (p: Product): Record<string, string> => {
  try {
    return JSON.parse(p.specs);
  } catch {
    return {};
  }
};

const stockLabel = (p: Product) =>
  p.stock_status === 'in_stock' ? `In stock · ships in ${p.ship_days} days` : p.stock_status === 'backorder' ? 'Backorder' : 'Out of stock';

const ProductCard = ({ p, trade }: { p: Product; trade?: boolean }) => (
  <article class="product-card">
    <a href={`/p/${p.slug}`} class="product-img" aria-hidden="true" tabindex={-1}>
      <PartImage p={p} />
      <span class={p.oem ? 'tag tag-oem' : 'tag tag-compat'}>{p.oem ? 'Genuine OEM' : 'Compatible'}</span>
    </a>
    <div class="product-body">
      <p class="product-meta">{p.brand}{p.mpn ? ` · ${p.mpn}` : ''}</p>
      <h3><a href={`/p/${p.slug}`}>{p.name}</a></h3>
      {p.replaces ? <p class="replaces">Replaces {p.replaces}</p> : null}
      <div class="product-foot">
        <div>
          <div class="price">{money(unitPrice(p, !!trade))}</div>
          {trade && unitPrice(p, true) < p.price_cents ? <div class="trade-note">Trade price · retail {money(p.price_cents)}</div> : null}
          <div class={p.stock_status === 'in_stock' ? 'stock ok' : 'stock'}><span class="dot" aria-hidden="true"></span>{p.stock_status === 'in_stock' ? 'In stock' : stockLabel(p)}</div>
        </div>
        {p.trade_only && !trade ? (
          <a class="btn btn-icon trade-lock" href="/pages/trade" title="Sold to approved trade accounts only">Trade only</a>
        ) : (
          <form method="post" action="/cart/add">
            <input type="hidden" name="sku" value={p.sku} />
            <button class="btn btn-primary btn-icon" type="submit" disabled={p.stock_status === 'out_of_stock'} aria-label={`Add ${p.name} to cart`}>
              <Ui.cart /> <span>Add</span>
            </button>
          </form>
        )}
      </div>
    </div>
  </article>
);

const SampleNotice = () => (
  <div class="notice" role="note">
    <strong>Demo catalog.</strong> Products and prices are samples for testing and will be replaced by supplier feeds before launch.
  </div>
);

// ---------- Home ----------
app.get('/', async (c) => {
  const { results: featured } = await c.env.DB.prepare(
    "SELECT * FROM products WHERE active = 1 AND department = 'hvac' ORDER BY id LIMIT 4",
  ).all<Product>();
  const { results: types } = await c.env.DB.prepare(
    'SELECT department, category, COUNT(*) n FROM products WHERE active = 1 GROUP BY department, category ORDER BY department, n DESC',
  ).all<{ department: string; category: string; n: number }>();
  const tabs = [
    { id: 'part', label: 'Part number', ph: 'e.g. 3203HS, P291-4554RS, WR55X10942' },
    { id: 'model', label: 'Equipment model', ph: 'e.g. your furnace, AC, dryer or fridge model number' },
    { id: 'spec', label: 'Specs', ph: 'e.g. 45+5 capacitor, 1/4 hp condenser motor 230v' },
  ];
  const popular = ['45+5 capacitor', '1/4 hp condenser motor', 'contactor 30a', 'defrost board', 'dryer element', 'LT1000P filter'];
  return page(
    c,
    'HVAC, appliance and auto parts shipped from Canada',
    <>
      <section class="hero">
        <div class="wrap hero-grid">
          <div>
            <p class="eyebrow"><Ui.maple /> Canadian parts supply</p>
            <h1>The right part, <span class="hl">shipped from Canada.</span></h1>
            <p class="lead">HVAC, appliance and auto parts. Search the way you know it: part number, model number or the specs on the old part.</p>
          </div>
          <div class="search-panel">
            <div class="search-tabs" role="tablist" aria-label="Search by">
              {tabs.map((t, i) => (
                <button type="button" role="tab" aria-selected={i === 0 ? 'true' : 'false'} data-search-tab={t.id} data-placeholder={t.ph}>{t.label}</button>
              ))}
            </div>
            <form class="hero-search" action="/search" method="get" role="search">
              <input type="hidden" id="mode" name="mode" value="part" />
              <label for="q" class="sr-only">Search parts</label>
              <span class="search-icon"><Ui.search /></span>
              <input id="q" name="q" type="search" required placeholder={tabs[0].ph} autocomplete="off" />
              <button class="btn btn-primary btn-lg" type="submit">Find part</button>
            </form>
            <div class="ai-entry">
              <a href="/find"><Ui.chat /> Describe the problem</a>
              <a href="/find#photo"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg> Snap the label</a>
              <span class="ai-new">New · AI</span>
            </div>
            <div class="popular">
              <span>Popular:</span>
              {popular.map((p) => <a href={`/search?q=${encodeURIComponent(p)}`}>{p}</a>)}
            </div>
          </div>
        </div>
      </section>
      <section class="trust">
        <div class="wrap trust-grid">
          <div class="trust-item"><span class="trust-ic"><Ui.maple /></span><div><strong>Ships from Canada</strong><span>No duty or border fees</span></div></div>
          <div class="trust-item"><span class="trust-ic"><Ui.truck /></span><div><strong>Free over $99</strong><span>Fast tracked delivery</span></div></div>
          <div class="trust-item"><span class="trust-ic"><Ui.shield /></span><div><strong>Fit guarantee</strong><span>Wrong part? We swap it</span></div></div>
          <div class="trust-item"><span class="trust-ic"><Ui.chat /></span><div><strong>Parts experts</strong><span>We'll find it for you</span></div></div>
        </div>
      </section>

      <section class="wrap section">
        <div class="section-head"><h2>Shop by equipment</h2><a href="/find">Not sure? Ask our AI →</a></div>
        <div class="eq-grid">
          {Object.entries(EQUIPMENT).map(([slug, e]) => (
            <a class="eq-tile" href={`/e/${slug}`}>
              <span class="eq-art"><EquipmentArt slug={slug} size={84} /></span>
              <span class="eq-name">{e.name}</span>
            </a>
          ))}
        </div>
      </section>

      <section class="wrap section">
        <div class="section-head"><h2>Shop by department</h2></div>
        <div class="dept-grid">
          {Object.entries(DEPARTMENTS).map(([k, d]) => {
            const cats = types.filter((t) => t.department === k).slice(0, 4);
            return (
              <div class={`dept-card ${DEPT_TINT[k]}`}>
                <a class="dept-top" href={`/d/${k}`}>
                  <span class="dept-art"><PartIcon category={cats[0]?.category ?? ''} size={48} /></span>
                  <span class="dept-name">{d.name}</span>
                </a>
                <ul class="dept-links">
                  {cats.map((t) => <li><a href={`/d/${k}?cat=${encodeURIComponent(t.category)}`}>{t.category}</a></li>)}
                </ul>
                <a class="dept-all" href={`/d/${k}`}>Shop all {d.name} →</a>
              </div>
            );
          })}
        </div>
      </section>

      <section class="section-alt"><div class="wrap section">
        <div class="section-head"><h2>Shop by part type</h2><a href="/d/hvac">See all HVAC →</a></div>
        <div class="type-grid">
          {types.filter((t) => t.department === 'hvac').slice(0, 12).map((t) => (
            <a class="type-tile" href={`/d/hvac?cat=${encodeURIComponent(t.category)}`}>
              <span class="type-art tint-blue"><PartIcon category={t.category} size={40} /></span>
              <span>{t.category}</span>
            </a>
          ))}
        </div>
      </div></section>

      <section class="wrap section">
        <div class="section-head"><h2>Popular HVAC parts</h2><a href="/d/hvac">View all →</a></div>
        {featured.some((x) => x.is_sample) ? <SampleNotice /> : null}
        <div class="grid grid-4">{featured.map((p) => <ProductCard p={p} trade={isTrade(c)} />)}</div>
      </section>

      <section class="wrap section">
        <h2 class="center">How it works</h2>
        <ol class="steps">
          <li><span class="step-n">1</span><strong>Search your way</strong><span>Part number, model number or specs. Typos are fine.</span></li>
          <li><span class="step-n">2</span><strong>Check the fit</strong><span>Every part lists specs, what it replaces and what it fits.</span></li>
          <li><span class="step-n">3</span><strong>Get it fast</strong><span>Ships from Canada with tracking. No surprise fees.</span></li>
        </ol>
      </section>

      <section class="band">
        <div class="wrap band-inner">
          <div>
            <p class="eyebrow light">For HVAC, appliance &amp; auto techs</p>
            <h2>Trade pricing for contractors.</h2>
            <p>Apply online in 2 minutes. Approved techs see trade prices and trade-only parts.</p>
          </div>
          <a class="btn btn-light btn-lg" href="/account">Apply for a trade account</a>
        </div>
      </section>

      <section class="wrap section narrow">
        <h2 class="center">Questions</h2>
        <div class="faq">
          <details><summary>Do you charge duty or border fees?</summary><p>No. We ship from Canada, prices are in CAD, and sales tax is shown at checkout.</p></details>
          <details><summary>How do I know the part fits?</summary><p>Match the part number or the specs printed on your old part. Each product lists what it replaces and fits. Not sure? Send us the model number and we'll confirm.</p></details>
          <details><summary>What's the difference between OEM and compatible?</summary><p>Genuine OEM is made by the original brand. Compatible parts match the same specs and usually cost less.</p></details>
          <details><summary>How fast is shipping?</summary><p>Most in-stock parts ship in 1-3 business days. Every product shows its estimated ship date.</p></details>
        </div>
      </section>
    </>,
    { description: 'HVAC, appliance, auto parts and water filters shipped from Canada. Search by part number, model number or specs.', canonical: abs(c.env, '/'), schema: siteSchema(c.env) },
  );
});

// ---------- Department ----------
app.get('/d/:dept', async (c) => {
  const key = c.req.param('dept');
  const dept = DEPARTMENTS[key];
  if (!dept) return c.notFound();
  const cat = c.req.query('cat') ?? '';
  const { results: cats } = await c.env.DB.prepare(
    'SELECT category, COUNT(*) AS n FROM products WHERE active = 1 AND department = ?1 GROUP BY category ORDER BY category',
  )
    .bind(key)
    .all<{ category: string; n: number }>();
  const { results: all } = await (cat
    ? c.env.DB.prepare('SELECT * FROM products WHERE active = 1 AND department = ?1 AND category = ?2').bind(key, cat)
    : c.env.DB.prepare('SELECT * FROM products WHERE active = 1 AND department = ?1').bind(key)
  ).all<Product>();

  // Spec filters built from the products shown (e.g. HP, Voltage, uF).
  const facets: Record<string, Set<string>> = {};
  for (const p of all) for (const [k, v] of Object.entries(specsOf(p))) (facets[k] ??= new Set()).add(v);
  const chosen: Record<string, string[]> = {};
  for (const k of Object.keys(facets)) {
    const vals = c.req.queries(`f_${k}`) ?? [];
    if (vals.length) chosen[k] = vals;
  }
  const inStockOnly = c.req.query('stock') === '1';
  let products = all.filter((p) => {
    const s = specsOf(p);
    if (inStockOnly && p.stock_status !== 'in_stock') return false;
    return Object.entries(chosen).every(([k, vals]) => vals.includes(s[k]));
  });
  const sort = c.req.query('sort') ?? 'relevance';
  if (sort === 'price_asc') products = products.sort((a, b) => a.price_cents - b.price_cents);
  else if (sort === 'price_desc') products = products.sort((a, b) => b.price_cents - a.price_cents);
  else products = products.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  const facetList = Object.entries(facets).filter(([, v]) => v.size > 1 || cat);
  const activeChips = Object.entries(chosen).flatMap(([k, vals]) => vals.map((v) => `${k}: ${v}`));

  return page(
    c,
    cat ? `${cat} | ${dept.name}` : dept.name,
    <div class="wrap section">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span><a href={`/d/${key}`}>{dept.name}</a>{cat ? <><span>/</span>{cat}</> : null}</nav>
      <div class="page-head">
        <div>
          <h1>{cat || dept.name}</h1>
          <p class="muted">{dept.blurb}</p>
        </div>
      </div>
      <div class="chip-row" aria-label="Categories">
        <a href={`/d/${key}`} class={!cat ? 'chip active' : 'chip'}>All</a>
        {cats.map((x) => (
          <a href={`/d/${key}?cat=${encodeURIComponent(x.category)}`} class={cat === x.category ? 'chip active' : 'chip'}>
            {x.category} <span class="chip-n">{x.n}</span>
          </a>
        ))}
      </div>
      <div class="layout-side">
        <form class="filters" method="get" action={`/d/${key}`} aria-label="Filters">
          {cat ? <input type="hidden" name="cat" value={cat} /> : null}
          <input type="hidden" name="sort" value={sort} />
          <div class="filters-head"><h2>Filters</h2><a href={cat ? `/d/${key}?cat=${encodeURIComponent(cat)}` : `/d/${key}`}>Clear</a></div>
          <label class="check"><input type="checkbox" name="stock" value="1" checked={inStockOnly} /> In stock only</label>
          {facetList.map(([k, vals]) => (
            <fieldset class="facet">
              <legend>{k}</legend>
              {[...vals].sort().map((v) => (
                <label class="check"><input type="checkbox" name={`f_${k}`} value={v} checked={chosen[k]?.includes(v) ?? false} /> {v}</label>
              ))}
            </fieldset>
          ))}
          <button class="btn btn-dark" type="submit">Apply filters</button>
        </form>
        <div class="side-main">
          <div class="results-bar">
            <span><strong>{products.length}</strong> part{products.length === 1 ? '' : 's'}{activeChips.length ? ` · ${activeChips.join(', ')}` : ''}</span>
            <form method="get" action={`/d/${key}`} class="sort-form">
              {cat ? <input type="hidden" name="cat" value={cat} /> : null}
              {Object.entries(chosen).flatMap(([k, vals]) => vals.map((v) => <input type="hidden" name={`f_${k}`} value={v} />))}
              {inStockOnly ? <input type="hidden" name="stock" value="1" /> : null}
              <label for="sort">Sort</label>
              <select id="sort" name="sort" onchange="this.form.submit()">
                <option value="relevance" selected={sort === 'relevance'}>Best match</option>
                <option value="price_asc" selected={sort === 'price_asc'}>Price: low to high</option>
                <option value="price_desc" selected={sort === 'price_desc'}>Price: high to low</option>
              </select>
              <noscript><button class="btn" type="submit">Sort</button></noscript>
            </form>
          </div>
          {products.some((x) => x.is_sample) ? <SampleNotice /> : null}
          {products.length ? (
            <div class="grid grid-3">{products.map((p) => <ProductCard p={p} trade={isTrade(c)} />)}</div>
          ) : (
            <div class="empty-box"><h2>No parts match those filters.</h2><p>Clear a filter, or <a href="/request">ask us to find it</a>.</p></div>
          )}
        </div>
      </div>
    </div>,
    {
      active: key,
      description: `${cat || dept.name} parts shipped from Canada. ${dept.blurb}`,
      canonical: abs(c.env, cat ? `/d/${key}?cat=${encodeURIComponent(cat)}` : `/d/${key}`),
      noindex: Object.keys(chosen).length > 0 || inStockOnly || sort !== 'relevance',
      schema: [breadcrumbSchema(c.env, [['Home', '/'], [dept.name, `/d/${key}`], ...(cat ? [[cat, `/d/${key}?cat=${encodeURIComponent(cat)}`] as [string, string]] : [])])],
    },
  );
});

// ---------- Shop by equipment ----------
app.get('/e/:slug', async (c) => {
  const slug = c.req.param('slug');
  const e = EQUIPMENT[slug];
  if (!e) return c.notFound();
  const ph = e.categories.map((_, i) => `?${i + 1}`).join(',');
  const { results } = await c.env.DB.prepare(`SELECT * FROM products WHERE active = 1 AND category IN (${ph}) ORDER BY category, price_cents`).bind(...e.categories).all<Product>();
  const dept = DEPARTMENTS[e.dept];
  return page(
    c,
    `${e.name} parts`,
    <div class="wrap section">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span><a href={`/d/${e.dept}`}>{dept?.name}</a><span>/</span>{e.name}</nav>
      <div class="eq-hero">
        <span class="eq-art eq-art-lg"><EquipmentArt slug={slug} size={120} /></span>
        <div>
          <h1>{e.name} parts</h1>
          <p class="muted">The parts that fail most often on a {e.name.toLowerCase()}. Search your model number for an exact match.</p>
          <form class="inline-search" action="/search" method="get" role="search">
            <input type="hidden" name="d" value={e.dept} />
            <label for="eq-q" class="sr-only">Model or part number</label>
            <input id="eq-q" name="q" placeholder={`Your ${e.name.toLowerCase()} model or part number`} required />
            <button class="btn btn-primary" type="submit">Search</button>
          </form>
        </div>
      </div>
      <div class="chip-row">{e.categories.map((cat) => <a class="chip" href={`/d/${e.dept}?cat=${encodeURIComponent(cat)}`}>{cat}</a>)}</div>
      {results.some((x) => x.is_sample) ? <SampleNotice /> : null}
      <div class="grid grid-4">{results.map((p) => <ProductCard p={p} trade={isTrade(c)} />)}</div>
      <div class="empty-box" style="margin-top:28px"><h2>Something else is wrong with your {e.name.toLowerCase()}?</h2><p>Describe the problem and our AI suggests the likely parts.</p><a class="btn btn-primary" href="/find">Open the AI part finder</a></div>
    </div>,
    {
      active: e.dept,
      description: `${e.name} replacement parts shipped from Canada: ${e.categories.join(', ')}.`,
      canonical: abs(c.env, `/e/${slug}`),
      schema: [breadcrumbSchema(c.env, [['Home', '/'], [dept?.name ?? e.dept, `/d/${e.dept}`], [e.name, `/e/${slug}`]])],
    },
  );
});

// ---------- SEO: replacement pages, sitemap, robots, Google Shopping feed ----------
app.get('/replacement/:oem', async (c) => {
  const oem = decodeURIComponent(c.req.param('oem')).toUpperCase();
  if (!/^[A-Z0-9-]{4,40}$/.test(oem)) return c.notFound();
  const results = await productsReplacing(c.env.DB, oem);
  if (!results.length) return c.notFound(); // no thin, empty pages for Google
  const brands = [...new Set(results.map((p) => (p.replaces ?? '').split(/[,;]/).find((x) => x.toUpperCase().includes(oem))?.trim().split(/\s+/)[0]).filter(Boolean))];
  const lead = brands.length && !/\d/.test(brands[0]!) ? `${brands[0]} ` : '';
  return page(
    c,
    `${oem} replacement`,
    <div class="wrap section">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span>{oem} replacement</nav>
      <div class="page-head">
        <h1>{lead}{oem} replacement</h1>
        <p class="muted">{results.length} part{results.length === 1 ? '' : 's'} that replace{results.length === 1 ? 's' : ''} {oem}. Shipped from Canada, no border fees. Always compare the specs on your old part.</p>
      </div>
      <div class="grid grid-4" style="margin-top:20px">{results.map((p) => <ProductCard p={p} trade={isTrade(c)} />)}</div>
      <div class="empty-box" style="margin-top:28px"><h2>Not sure it's the right one?</h2><p>Send us your equipment's model number and we'll confirm the fit.</p><a class="btn btn-primary" href={`/request?part=${encodeURIComponent(oem)}`}>Ask a parts expert</a></div>
    </div>,
    {
      description: `Replacement for ${lead}${oem}: ${results.slice(0, 3).map((p) => p.name).join('; ')}. Ships from Canada, no border fees.`.slice(0, 300),
      canonical: abs(c.env, `/replacement/${encodeURIComponent(oem)}`),
      schema: [
        breadcrumbSchema(c.env, [['Home', '/'], [`${oem} replacement`, `/replacement/${encodeURIComponent(oem)}`]]),
        { '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: results.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: abs(c.env, `/p/${p.slug}`) })) },
      ],
    },
  );
});

app.get('/robots.txt', (c) => c.text(robotsTxt(c.env)));

async function allSitemapUrls(env: Env) {
  return sitemapUrls(env, Object.keys(EQUIPMENT), Object.keys(PAGES));
}

app.get('/sitemap.xml', async (c) => {
  const urls = await allSitemapUrls(c.env);
  c.header('Content-Type', 'application/xml; charset=utf-8');
  if (urls.length <= SITEMAP_CHUNK) return c.body(sitemapXml(urls));
  return c.body(sitemapIndexXml(c.env, Math.ceil(urls.length / SITEMAP_CHUNK)));
});

app.get('/:file{sitemap-[0-9]+\\.xml}', async (c) => {
  const n = Number(c.req.param('file').replace(/\D/g, ''));
  const urls = await allSitemapUrls(c.env);
  const part = urls.slice((n - 1) * SITEMAP_CHUNK, n * SITEMAP_CHUNK);
  if (n < 1 || !part.length) return c.notFound();
  c.header('Content-Type', 'application/xml; charset=utf-8');
  return c.body(sitemapXml(part));
});

app.get('/feeds/google-shopping.xml', async (c) => {
  c.header('Content-Type', 'application/xml; charset=utf-8');
  return c.body(await merchantFeed(c.env));
});

// ---------- Search (every query is logged, including ones with no results) ----------
app.get('/search', async (c) => {
  const q = (c.req.query('q') ?? '').trim().slice(0, 120);
  const d = c.req.query('d');
  const dept = d && DEPARTMENTS[d] ? d : undefined;
  const results = q ? await searchProducts(c.env.DB, q, dept) : [];
  if (q) c.executionCtx.waitUntil(logSearch(c.env.DB, q, results.length, dept));
  return page(
    c,
    q ? `Results for ${q}` : 'Search',
    <div class="wrap section">
      <h1>{q ? `${results.length} result${results.length === 1 ? '' : 's'} for "${q}"` : 'Search parts'}</h1>
      {results.length ? (
        <>
          {results.some((x) => x.is_sample) ? <SampleNotice /> : null}
          <div class="grid grid-3">{results.map((p) => <ProductCard p={p} trade={isTrade(c)} />)}</div>
        </>
      ) : q ? (
        <div class="card empty">
          <h2>We don't list that part yet, but we can probably get it.</h2>
          <p>Send us the part or model number and we'll reply by email.</p>
          <a class="btn btn-primary" href={`/request?part=${encodeURIComponent(q)}`}>Request this part</a>
        </div>
      ) : null}
    </div>,
    { q },
  );
});

// ---------- Product ----------
app.get('/p/:slug', async (c) => {
  const p = await c.env.DB.prepare('SELECT * FROM products WHERE slug = ?1 AND active = 1').bind(c.req.param('slug')).first<Product>();
  if (!p) return c.notFound();
  const specs = specsOf(p);
  const dept = DEPARTMENTS[p.department];
  // Suggestions: parts from other categories in the same department (e.g. a capacitor with a motor).
  const { results: related } = await c.env.DB.prepare(
    'SELECT * FROM products WHERE active = 1 AND department = ?1 AND category != ?2 ORDER BY (price_cents < 6000) DESC, id LIMIT 4',
  )
    .bind(p.department, p.category)
    .all<Product>();
  const inStock = p.stock_status === 'in_stock';
  const oems = oemNumbers(p.replaces);
  const metaDesc = `${p.name}${p.mpn ? ` (part # ${p.mpn})` : ''}. ${p.replaces ? `Replaces ${p.replaces}. ` : ''}${inStock ? 'In stock, ships' : 'Ships'} from Canada, no border fees.`.slice(0, 300);
  return page(
    c,
    `${p.mpn && !p.name.includes(p.mpn) ? `${p.mpn} ` : ''}${p.name}`,
    <div class="wrap section">
      <nav class="crumbs" aria-label="Breadcrumb">
        <a href="/">Home</a><span>/</span><a href={`/d/${p.department}`}>{dept?.name}</a><span>/</span><a href={`/d/${p.department}?cat=${encodeURIComponent(p.category)}`}>{p.category}</a>
      </nav>
      {p.is_sample ? <SampleNotice /> : null}
      <div class="product-page">
        <div class="gallery">
          <div class="gallery-main"><PartImage p={p} size={160} /></div>
          <p class="small muted center">Photo from supplier feed coming soon</p>
        </div>
        <div class="buybox">
          <span class={p.oem ? 'tag tag-oem' : 'tag tag-compat'}>{p.oem ? 'Genuine OEM' : 'Compatible replacement'}</span>
          <h1 class="product-title">{p.name}</h1>
          <p class="product-ids">{p.brand}{p.mpn ? <> · Part # <strong>{p.mpn}</strong></> : null} · SKU {p.sku}</p>
          <div class="price price-lg">{money(unitPrice(p, isTrade(c)))}</div>
          {isTrade(c) && unitPrice(p, true) < p.price_cents ? <p class="trade-note">Your trade price · retail {money(p.price_cents)}</p> : null}
          {p.trade_only ? <p class="trade-only-box"><strong>Trade only.</strong> Sold to approved trade accounts (licensed technicians). {isTrade(c) ? '' : <a href="/account">Sign in or apply</a>}</p> : null}
          <div class="ship-box">
            <p class={inStock ? 'stock ok' : 'stock'}><span class="dot" aria-hidden="true"></span>{inStock ? 'In stock' : stockLabel(p)}</p>
            {inStock ? <p>Order today, ships by <strong>{shipBy(p.ship_days)}</strong></p> : null}
            <p class="small muted">{p.price_cents >= Number(c.env.FREE_SHIPPING_MIN_CENTS) ? 'This part ships free.' : 'Free shipping on orders over $99.'}</p>
          </div>
          <form method="post" action="/cart/add" class="buy-row">
            <input type="hidden" name="sku" value={p.sku} />
            <div class="stepper">
              <button type="button" data-step="-1" data-target="qty" aria-label="Decrease quantity">−</button>
              <label for="qty" class="sr-only">Quantity</label>
              <input id="qty" name="qty" type="number" min="1" max="20" value="1" />
              <button type="button" data-step="1" data-target="qty" aria-label="Increase quantity">+</button>
            </div>
            <button class="btn btn-primary btn-lg grow" type="submit" disabled={p.stock_status === 'out_of_stock' || (!!p.trade_only && !isTrade(c))}><Ui.cart /> Add to cart</button>
          </form>
          <ul class="perks">
            <li><Ui.maple /> Ships from Canada, no border fees</li>
            <li><Ui.shield /> Fit guarantee: wrong part, we swap it</li>
            <li><Ui.chat /> <a href={`/request?part=${encodeURIComponent(p.mpn ?? p.name)}`}>Not sure it fits? Ask us</a></li>
          </ul>
        </div>
      </div>

      <div class="detail-grid">
        <section class="panel">
          <h2>Specifications</h2>
          <table class="specs">
            <tbody>
              {p.brand ? <tr><th scope="row">Brand</th><td>{p.brand}</td></tr> : null}
              {p.mpn ? <tr><th scope="row">Part number</th><td>{p.mpn}</td></tr> : null}
              {Object.entries(specs).map(([k, v]) => <tr><th scope="row">{k}</th><td>{v}</td></tr>)}
            </tbody>
          </table>
        </section>
        <section class="panel">
          <h2>Compatibility</h2>
          {p.replaces ? <><h3>Replaces</h3><p>{p.replaces}</p></> : null}
          {oems.length && !p.is_sample ? <p class="oem-links">{oems.map((o) => <a class="chip" href={`/replacement/${encodeURIComponent(o)}`}>{o} replacement</a>)}</p> : null}
          {p.fits ? <><h3>Fits</h3><p>{p.fits}</p></> : null}
          <p class="small muted">Always compare the specs printed on your old part before ordering.</p>
        </section>
      </div>

      {related.length ? (
        <section class="section-tight">
          <div class="section-head"><h2>Often bought together</h2></div>
          <div class="grid grid-4">{related.map((r) => <ProductCard p={r} trade={isTrade(c)} />)}</div>
        </section>
      ) : null}
    </div>,
    {
      description: metaDesc,
      active: p.department,
      canonical: abs(c.env, `/p/${p.slug}`),
      noindex: p.is_sample === 1, // demo products stay out of Google
      ogImage: p.image_url ?? undefined,
      ogType: 'product',
      schema: [
        productSchema(c.env, p, specs),
        breadcrumbSchema(c.env, [['Home', '/'], [dept?.name ?? p.department, `/d/${p.department}`], [p.category, `/d/${p.department}?cat=${encodeURIComponent(p.category)}`], [p.name, `/p/${p.slug}`]]),
      ],
    },
  );
});

// ---------- Cart ----------
async function cartLines(db: D1Database, cart: Cart, trade: boolean) {
  const skus = Object.keys(cart);
  if (!skus.length) return [];
  const placeholders = skus.map((_, i) => `?${i + 1}`).join(',');
  const { results } = await db.prepare(`SELECT * FROM products WHERE active = 1 AND sku IN (${placeholders})`).bind(...skus).all<Product>();
  return results
    .filter((p) => trade || !p.trade_only) // trade-only parts can never be bought without an approved trade account
    .map((p) => {
      const unit = unitPrice(p, trade);
      return { p, qty: cart[p.sku], unit, line: unit * cart[p.sku] };
    });
}

const shippingFor = (env: Env, subtotal: number) =>
  subtotal >= Number(env.FREE_SHIPPING_MIN_CENTS) ? 0 : Number(env.FLAT_SHIPPING_CENTS);

app.post('/cart/add', async (c) => {
  const form = await c.req.parseBody();
  const sku = String(form.sku ?? '');
  const qty = clampQty(form.qty ?? 1) || 1;
  const exists = await c.env.DB.prepare("SELECT 1 FROM products WHERE sku = ?1 AND active = 1 AND stock_status != 'out_of_stock' AND (trade_only = 0 OR ?2 = 1)").bind(sku, isTrade(c) ? 1 : 0).first();
  if (exists) {
    const cart = readCart(c);
    cart[sku] = Math.min(20, (cart[sku] ?? 0) + qty);
    writeCart(c, cart);
  }
  return c.redirect('/cart', 303);
});

app.post('/cart/update', async (c) => {
  const form = await c.req.parseBody();
  const cart = readCart(c);
  const sku = String(form.sku ?? '');
  const qty = clampQty(form.qty);
  if (sku in cart) {
    if (qty === 0) delete cart[sku];
    else cart[sku] = qty;
    writeCart(c, cart);
  }
  return c.redirect('/cart', 303);
});

app.get('/cart', async (c) => {
  const lines = await cartLines(c.env.DB, readCart(c), isTrade(c));
  const subtotal = lines.reduce((a, l) => a + l.line, 0);
  const shipping = lines.length ? shippingFor(c.env, subtotal) : 0;
  const toFree = Number(c.env.FREE_SHIPPING_MIN_CENTS) - subtotal;
  return page(
    c,
    'Your cart',
    <div class="wrap section narrow">
      <h1>Your cart</h1>
      {!lines.length ? (
        <div class="card empty"><p>Your cart is empty.</p><a class="btn btn-primary" href="/">Find parts</a></div>
      ) : (
        <>
          <div class="card">
            {lines.map((l) => (
              <div class="cart-line">
                <div class="cart-name">
                  <a href={`/p/${l.p.slug}`}>{l.p.name}</a>
                  <span class="muted small">{l.p.sku} · {money(l.unit)} each{l.unit < l.p.price_cents ? ' (trade price)' : ''}</span>
                </div>
                <form method="post" action="/cart/update" class="cart-qty">
                  <input type="hidden" name="sku" value={l.p.sku} />
                  <label class="sr-only" for={`q-${l.p.sku}`}>Quantity for {l.p.name}</label>
                  <input id={`q-${l.p.sku}`} type="number" name="qty" min="0" max="20" value={String(l.qty)} class="qty" />
                  <button class="btn" type="submit">Update</button>
                </form>
                <div class="cart-total">{money(l.line)}</div>
              </div>
            ))}
          </div>
          <div class="card totals">
            <div><span>Subtotal</span><span>{money(subtotal)}</span></div>
            <div><span>Shipping</span><span>{shipping === 0 ? 'Free' : money(shipping)}</span></div>
            <div class="ship-progress" aria-label="Free shipping progress">
              <div class="bar"><span style={`width:${Math.min(100, Math.round((subtotal / Number(c.env.FREE_SHIPPING_MIN_CENTS)) * 100))}%`}></span></div>
              <p class="small">{toFree > 0 ? <>Add <strong>{money(toFree)}</strong> more for <strong>free shipping</strong>.</> : <>You've got <strong>free shipping</strong>.</>}</p>
            </div>
            <p class="small muted">GST/HST/PST is calculated at checkout from your shipping address.</p>
            <form method="post" action="/checkout" class="checkout-form">
              <fieldset>
                <legend>I'm buying as a</legend>
                <label><input type="radio" name="customer_type" value="diy" checked /> Homeowner / DIY</label>
                <label><input type="radio" name="customer_type" value="contractor" /> Contractor / technician</label>
              </fieldset>
              <label class="check"><input type="checkbox" name="marketing_ok" value="1" /> Email me deals and restock alerts (optional)</label>
              <button class="btn btn-primary btn-lg" type="submit">Secure checkout</button>
            </form>
          </div>
        </>
      )}
    </div>,
  );
});

// ---------- Checkout (Stripe Checkout, CAD, Canada-only shipping, optional Stripe Tax) ----------
app.post('/checkout', async (c) => {
  if (!c.env.STRIPE_SECRET_KEY) return c.text('Checkout is not configured yet (missing STRIPE_SECRET_KEY).', 503);
  const form = await c.req.parseBody();
  const lines = await cartLines(c.env.DB, readCart(c), isTrade(c));
  if (!lines.length) return c.redirect('/cart', 303);
  const subtotal = lines.reduce((a, l) => a + l.line, 0);
  const shipping = shippingFor(c.env, subtotal);
  const cust = c.get('customer');
  const trade = isTrade(c);
  const customerType = trade || form.customer_type === 'contractor' ? 'contractor' : 'diy';
  const marketingOk = form.marketing_ok === '1' ? 1 : 0;

  const order = await c.env.DB.prepare(
    'INSERT INTO orders (subtotal_cents, shipping_cents, customer_type, marketing_ok, customer_id, is_trade) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id',
  )
    .bind(subtotal, shipping, customerType, marketingOk, cust?.id ?? null, trade ? 1 : 0)
    .first<{ id: number }>();
  if (!order) return c.text('Could not create order', 500);
  await c.env.DB.batch(
    lines.map((l) =>
      c.env.DB.prepare('INSERT INTO order_items (order_id, product_id, sku, name, qty, price_cents, supplier, cost_cents) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)').bind(
        order.id, l.p.id, l.p.sku, l.p.name, l.qty, l.unit, l.p.supplier, l.p.cost_cents ?? null,
      ),
    ),
  );

  const lineItems: Record<string, unknown> = {};
  lines.forEach((l, i) => {
    lineItems[i] = {
      quantity: l.qty,
      price_data: { currency: 'cad', unit_amount: l.unit, tax_behavior: 'exclusive', product_data: { name: l.p.name, metadata: { sku: l.p.sku } } },
    };
  });
  const tax = c.env.STRIPE_AUTOMATIC_TAX === 'true';
  const session = await stripePost<{ id: string; url: string }>(c.env.STRIPE_SECRET_KEY, 'checkout/sessions', {
    mode: 'payment',
    customer_email: c.get('customer')?.email,
    line_items: lineItems,
    success_url: `${c.env.SITE_URL}/order/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${c.env.SITE_URL}/cart`,
    client_reference_id: String(order.id),
    metadata: { order_id: String(order.id), customer_type: customerType },
    shipping_address_collection: { allowed_countries: { 0: 'CA' } },
    phone_number_collection: { enabled: 'true' },
    shipping_options: {
      0: {
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: shipping === 0 ? 'Free shipping (orders over $99)' : 'Standard shipping',
          fixed_amount: { amount: shipping, currency: 'cad' },
          tax_behavior: 'exclusive',
          delivery_estimate: { minimum: { unit: 'business_day', value: 2 }, maximum: { unit: 'business_day', value: 7 } },
        },
      },
    },
    automatic_tax: tax ? { enabled: 'true' } : undefined,
  }, c.env.STRIPE_API_BASE || undefined);
  await c.env.DB.prepare('UPDATE orders SET stripe_session_id = ?1 WHERE id = ?2').bind(session.id, order.id).run();
  return c.redirect(session.url, 303);
});

app.get('/order/success', (c) => {
  writeCart(c, {});
  return page(
    c,
    'Thank you',
    <div class="wrap section narrow">
      <div class="card empty">
        <h1>Thank you, your order is in.</h1>
        <p>We're emailing your order confirmation now. You'll get another email with tracking as soon as your parts ship.</p>
        <p class="muted">Questions? Write to <a href="mailto:support@kpxsupply.ca">support@kpxsupply.ca</a>.</p>
        <a class="btn btn-primary" href="/">Back to the store</a>
      </div>
    </div>,
    { cartCount: 0 }, // the cart cookie was just emptied; show 0 now, not on the next page
  );
});

// Stripe calls this after payment. The signature check stops anyone faking a "paid" order.
app.post('/webhooks/stripe', async (c) => {
  const secret = c.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return c.text('Webhook not configured', 503);
  const payload = await c.req.text();
  if (!(await verifyStripeSignature(payload, c.req.header('stripe-signature'), secret))) return c.text('Bad signature', 400);
  const event = JSON.parse(payload) as { type: string; data: { object: any } };
  if (event.type === 'checkout.session.completed' && event.data.object?.payment_status !== 'unpaid') {
    const s = event.data.object;
    // Newer Stripe API versions put the shipping address under collected_information.
    const ship = s.collected_information?.shipping_details ?? s.shipping_details ?? null;
    const addr = ship?.address ?? s.customer_details?.address ?? {};
    const res = await c.env.DB.prepare(
      `UPDATE orders SET status = 'paid', email = ?1, customer_name = ?2, province = ?3, city = ?4,
         shipping_cents = ?5, tax_cents = ?6, total_cents = ?7, phone = ?8, address_line1 = ?9,
         address_line2 = ?10, postal_code = ?11, payment_intent = ?13, paid_at = datetime('now')
       WHERE stripe_session_id = ?12 AND status = 'pending'`,
    )
      .bind(
        s.customer_details?.email ?? null,
        ship?.name ?? s.customer_details?.name ?? null,
        addr.state ?? null,
        addr.city ?? null,
        s.total_details?.amount_shipping ?? 0,
        s.total_details?.amount_tax ?? 0,
        s.amount_total ?? null,
        s.customer_details?.phone ?? null,
        addr.line1 ?? null,
        addr.line2 ?? null,
        addr.postal_code ?? null,
        s.id,
        typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id ?? null,
      )
      .run();
    // Only the first delivery of this event changes the row, so emails go out exactly once.
    if (res.meta.changes > 0) {
      const row = await c.env.DB.prepare('SELECT id FROM orders WHERE stripe_session_id = ?1').bind(s.id).first<{ id: number }>();
      if (row) {
        c.executionCtx.waitUntil(
          (async () => {
            // 1) Email the order to each supplier that has automatic orders on.
            try { await sendSupplierOrders(c.env, row.id); } catch (err) { console.error('supplier PO failed', err); }
            // 2) Then tell the owner (the email says whether suppliers were already emailed) and the customer.
            const data = await loadOrder(c.env.DB, row.id);
            if (!data) return;
            await notify(c.env, c.env.DB, 'owner_new_order', data.o, data.items);
            await notify(c.env, c.env.DB, 'order_received', data.o, data.items);
          })(),
        );
      }
    }
  }
  return c.json({ received: true });
});

// ---------- Supplier one-click page (link in each purchase order email; no login) ----------
async function poLink(c: Context<AppEnv>) {
  const token = c.req.param('token') ?? '';
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const l = await c.env.DB.prepare("SELECT * FROM po_links WHERE token_hash = ?1 AND created_at > datetime('now','-120 days')").bind(await sha256(token)).first<any>();
  if (!l) return null;
  const data = await loadOrder(c.env.DB, l.order_id);
  if (!data) return null;
  const items = data.items.filter((i) => (i.supplier || 'UNASSIGNED') === l.supplier);
  return { l, o: data.o, items, token };
}
const poGone = (c: Context<AppEnv>) => page(c, 'Link not valid', <div class="wrap section narrow"><div class="card empty"><h1>This link is not valid</h1><p>It may be old or mistyped. Please reply to our purchase order email instead.</p></div></div>);

app.get('/supplier/po/:token', async (c) => {
  const x = await poLink(c);
  if (!x) return poGone(c);
  const { l, o, items, token } = x;
  c.header('Referrer-Policy', 'no-referrer');
  const { results: pkgs } = await c.env.DB.prepare('SELECT carrier, tracking, created_at FROM shipments WHERE order_id = ?1 AND (supplier = ?2 OR supplier IS NULL) ORDER BY id').bind(o.id, l.supplier).all<any>();
  const msg = c.req.query('msg');
  const ref = `${c.env.BRAND} ${orderNo(o.id)}`;
  const closed = o.status === 'cancelled';
  return page(
    c,
    `Purchase order ${ref}`,
    <div class="wrap section narrow supplier-po">
      <p class="eyebrow-dark">Dropship purchase order for {l.supplier}</p>
      <h1>{ref}</h1>
      {msg ? <p class="flash ok" role="status">{msg}</p> : null}
      {closed ? <p class="flash bad">This order was cancelled. Please do not ship it.</p> : null}
      <section class="panel">
        <h2>Parts</h2>
        <table class="data"><thead><tr><th scope="col">Your part #</th><th scope="col">Qty</th><th scope="col">Description</th></tr></thead>
          <tbody>{items.map((i) => <tr><td><strong>{i.supplier_sku || i.mpn || i.sku}</strong></td><td>{i.qty}</td><td>{i.name}</td></tr>)}</tbody></table>
        <h2 class="sub-h">Ship to</h2>
        <p>{addressLines(o).map((a) => <>{a}<br /></>)}</p>
        <p class="notice"><strong>Blind ship:</strong> no prices, invoices or supplier branding in the box. Packing slip reference: {ref}.</p>
      </section>

      {!closed ? (
        <>
          <section class="panel" id="confirm">
            <h2>1. Confirm the order</h2>
            {l.confirmed_at ? <p class="po-line po-sent">✓ Confirmed {l.confirmed_at}. Thank you.</p> : (
              <form method="post" action={`/supplier/po/${token}/confirm`}><button class="btn btn-dark btn-lg" type="submit">✓ Confirm: we're processing this order</button></form>
            )}
          </section>

          <section class="panel" id="tracking">
            <h2>2. Add the tracking number</h2>
            {pkgs.length ? <p class="po-line po-sent">✓ Tracking received: {pkgs.map((p) => `${CARRIERS[p.carrier]?.name ?? p.carrier} ${p.tracking}`).join(', ')}. You can add another box below.</p> : null}
            <form method="post" action={`/supplier/po/${token}/tracking`} class="form tight">
              <label>Carrier
                <select name="carrier" required>
                  <option value="">Choose carrier</option>
                  {Object.entries(CARRIERS).map(([k, v]) => <option value={k}>{v.name}</option>)}
                </select>
              </label>
              <label>Tracking number <input name="tracking" required maxlength={60} autocomplete="off" pattern="[A-Za-z0-9 -]{6,60}" title="Letters, numbers, spaces or dashes" /></label>
              <button class="btn btn-primary btn-lg" type="submit">Send tracking</button>
            </form>
          </section>

          <section class="panel">
            <h2>Problem with this order?</h2>
            {l.problem ? <p class="po-line po-manual">We got your message: "{l.problem}". We'll reply by email.</p> : null}
            <form method="post" action={`/supplier/po/${token}/problem`} class="form tight">
              <label>Out of stock, price changed, or a question <textarea name="note" rows={3} required maxlength={1000} placeholder="e.g. Back in stock Dec 15, or new price $102.50"></textarea></label>
              <button class="btn" type="submit">Send to {c.env.BRAND}</button>
            </form>
          </section>
        </>
      ) : null}
    </div>,
  );
});

app.post('/supplier/po/:token/:action', async (c) => {
  const x = await poLink(c);
  if (!x) return poGone(c);
  const { l, o, token } = x;
  const action = c.req.param('action');
  const back = (m: string) => c.redirect(`/supplier/po/${token}?msg=${encodeURIComponent(m)}`, 303);
  if (o.status === 'cancelled') return back('This order was cancelled. Please do not ship it.');
  const f = await c.req.parseBody();
  const ownerMail = async (subject: string, html: string, text: string) => {
    if (!c.env.OWNER_EMAIL) return;
    const r = await c.env.DB.prepare('INSERT INTO email_outbox (order_id, kind, to_email, subject, html, text) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id')
      .bind(o.id, `supplier_note_${Date.now()}`, c.env.OWNER_EMAIL, subject, html, text).first<{ id: number }>();
    if (r) await sendOutbox(c.env, c.env.DB, r.id);
  };
  if (action === 'confirm') {
    await c.env.DB.prepare("UPDATE po_links SET confirmed_at = COALESCE(confirmed_at, datetime('now')) WHERE token_hash = ?1").bind(l.token_hash).run();
    await c.env.DB.prepare("INSERT INTO inbound_emails (from_email, subject, order_id, supplier, result, note) VALUES (?1, 'Order confirmed (supplier page)', ?2, ?1, 'confirmed', 'Supplier confirmed the order')").bind(l.supplier, o.id).run();
    return back('Thank you, order confirmed. Add the tracking number below when it ships.');
  }
  if (action === 'tracking') {
    const carrier = String(f.carrier ?? '');
    const tracking = String(f.tracking ?? '').trim().toUpperCase().replace(/[\s-]/g, '');
    if (!CARRIERS[carrier]) return back('Please choose the carrier.');
    if (!/^[A-Z0-9]{6,40}$/.test(tracking)) return back('That tracking number looks wrong. Use letters and numbers only.');
    const r = await recordShipment(c.env, o.id, l.supplier, carrier, tracking, 'supplier_link');
    await c.env.DB.prepare("UPDATE po_links SET confirmed_at = COALESCE(confirmed_at, datetime('now')) WHERE token_hash = ?1").bind(l.token_hash).run();
    if (r !== 'duplicate') await c.env.DB.prepare("INSERT INTO inbound_emails (from_email, subject, order_id, supplier, carrier, tracking, result, note) VALUES (?1, 'Tracking (supplier page)', ?2, ?1, ?3, ?4, 'shipped', 'Customer emailed tracking')").bind(l.supplier, o.id, carrier, tracking).run();
    return back(r === 'duplicate' ? 'We already have that tracking number. Thank you.' : 'Thank you! Tracking sent to the customer.');
  }
  if (action === 'problem') {
    const note = String(f.note ?? '').trim().slice(0, 1000);
    if (note.length < 3) return back('Please write a short message.');
    await c.env.DB.prepare('UPDATE po_links SET problem = ?1 WHERE token_hash = ?2').bind(note, l.token_hash).run();
    await c.env.DB.prepare("INSERT INTO inbound_emails (from_email, subject, order_id, supplier, result, note) VALUES (?1, 'Problem (supplier page)', ?2, ?1, 'needs_you', ?3)").bind(l.supplier, o.id, `Supplier says: ${note}`).run();
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    await ownerMail(`${l.supplier} has a problem with order ${orderNo(o.id)}`, `<p><strong>${esc(l.supplier)}</strong> wrote about order <a href="${c.env.SITE_URL}/admin/orders/${o.id}">${orderNo(o.id)}</a>:</p><blockquote>${esc(note)}</blockquote>`, `${l.supplier} wrote about order ${orderNo(o.id)}:\n\n${note}\n\n${c.env.SITE_URL}/admin/orders/${o.id}`);
    return back(`Thank you, ${c.env.BRAND} has your message and will reply by email.`);
  }
  return c.notFound();
});

// ---------- AI part finder + photo label reader ----------
const AI_LIMIT_PER_HOUR = 12;

async function clientHash(c: Context<AppEnv>) {
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  const day = new Date().toISOString().slice(0, 10);
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${ip}|${day}`));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function overAiLimit(c: Context<AppEnv>, hash: string) {
  const row = await c.env.DB.prepare("SELECT COUNT(*) n FROM ai_log WHERE client_hash = ?1 AND created_at > datetime('now','-1 hour')").bind(hash).first<{ n: number }>();
  return (row?.n ?? 0) >= AI_LIMIT_PER_HOUR;
}

async function productsFor(db: D1Database, category: string, search: string) {
  const hits = (await searchProducts(db, search)).filter((p) => p.category.toLowerCase() === category.toLowerCase());
  if (hits.length) return hits.slice(0, 3);
  const { results } = await db.prepare('SELECT * FROM products WHERE active = 1 AND category = ?1 ORDER BY price_cents LIMIT 3').bind(category).all<Product>();
  return results;
}

const FinderForms = (props: { problem?: string; model?: string }) => (
  <div class="finder-grid">
    <form class="finder-card" method="post" action="/find">
      <div class="finder-head"><span class="finder-ic"><Ui.chat /></span><div><h2>Describe the problem</h2><p class="muted">Our AI suggests the parts that usually fix it.</p></div></div>
      <label for="problem">What's happening?</label>
      <textarea id="problem" name="problem" rows={4} required maxlength={600} placeholder="e.g. My outdoor AC unit hums but the fan won't spin">{props.problem ?? ''}</textarea>
      <label for="model">Equipment model number <span class="muted">(optional)</span></label>
      <input id="model" name="model" maxlength={60} value={props.model ?? ''} placeholder="e.g. GSX140361" />
      <button class="btn btn-primary btn-lg" type="submit">Find my parts</button>
    </form>
    <form class="finder-card" method="post" action="/find/photo" enctype="multipart/form-data">
      <div class="finder-head"><span class="finder-ic"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg></span><div><h2>Snap the label</h2><p class="muted">Photo of the sticker on your old part. We read it and match it.</p></div></div>
      <label class="dropzone" for="photo">
        <strong>Take or upload a photo</strong>
        <span class="muted small">JPG or PNG, up to 5 MB. Get close so the numbers are sharp.</span>
        <input id="photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" required />
      </label>
      <p class="small muted">Your photo is only used to read the label. We don't store it.</p>
      <button class="btn btn-dark btn-lg" type="submit">Read my label</button>
    </form>
  </div>
);

app.get('/find', (c) =>
  page(
    c,
    'AI part finder',
    <div class="wrap section">
      <div class="page-head center-head">
        <p class="eyebrow dark">AI part finder</p>
        <h1>Not sure which part you need?</h1>
        <p class="muted">Describe the problem or snap the label. We'll point you to the right part.</p>
      </div>
      <FinderForms />
    </div>,
    { description: 'Describe your HVAC, appliance or auto problem, or upload a photo of the part label, and get the matching replacement parts.', canonical: abs(c.env, '/find') },
  ),
);

app.post('/find', async (c) => {
  const f = await c.req.parseBody();
  const problem = String(f.problem ?? '').trim().slice(0, 600);
  const model = String(f.model ?? '').trim().slice(0, 60);
  if (problem.length < 5) return c.redirect('/find', 303);
  const hash = await clientHash(c);
  if (await overAiLimit(c, hash)) return page(c, 'Slow down', <div class="wrap section narrow"><div class="empty-box"><h1>Too many requests</h1><p>Please try again in an hour, or <a href="/request">send us your part number</a>.</p></div></div>);
  const { results: cats } = await c.env.DB.prepare('SELECT DISTINCT category FROM products WHERE active = 1').all<{ category: string }>();
  let dx = null;
  try {
    dx = await diagnose(c.env, problem, model, cats.map((x) => x.category));
  } catch (e) {
    console.error('diagnose failed', e);
  }
  const groups = dx ? await Promise.all(dx.parts.map(async (p) => ({ ...p, products: await productsFor(c.env.DB, p.category, p.search) }))) : [];
  c.executionCtx.waitUntil(
    c.env.DB.prepare('INSERT INTO ai_log (kind, input, output, matched, client_hash) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind('diagnose', `${problem} | model: ${model}`, JSON.stringify(dx), groups.reduce((a, g) => a + g.products.length, 0), hash)
      .run(),
  );
  return page(
    c,
    'Suggested parts',
    <div class="wrap section">
      <p><a href="/find">← New search</a></p>
      <div class="ai-answer">
        <span class="ai-badge">AI suggestion</span>
        <h1>{dx?.summary ?? "We couldn't work that out automatically."}</h1>
        <p class="muted small">You said: “{problem}”{model ? ` · Model ${model}` : ''}</p>
        {dx?.safety ? <p class="safety"><Ui.shield /> {dx.safety}</p> : null}
        {dx?.ask ? <p class="ask">{dx.ask}</p> : null}
      </div>
      {groups.map((g, i) => (
        <section class="dx-group">
          <div class="dx-head"><span class="step-n">{i + 1}</span><div><h2>{g.category}</h2><p class="muted">{g.why}</p></div></div>
          {g.products.length ? <div class="grid grid-3">{g.products.map((p) => <ProductCard p={p} trade={isTrade(c)} />)}</div> : <p class="muted">We don't list this part yet. <a href={`/request?part=${encodeURIComponent(g.category + ' ' + model)}`}>Ask us to find it</a>.</p>}
        </section>
      ))}
      <div class="empty-box">
        <h2>Want a human to confirm?</h2>
        <p>Send us your model number and we'll check the exact part for you.</p>
        <a class="btn btn-primary" href={`/request?part=${encodeURIComponent(model || problem.slice(0, 80))}`}>Ask a parts expert</a>
      </div>
      <p class="small muted center">AI suggestions can be wrong. Always compare the specs on your old part before ordering.</p>
    </div>,
  );
});

app.post('/find/photo', async (c) => {
  const f = await c.req.parseBody();
  const file = f.photo;
  if (!(file instanceof File) || !file.size) return c.redirect('/find', 303);
  if (file.size > 5 * 1024 * 1024 || !/^image\/(jpeg|png|webp)$/.test(file.type)) {
    return page(c, 'Photo not accepted', <div class="wrap section narrow"><div class="empty-box"><h1>That photo didn't work</h1><p>Use a JPG, PNG or WebP under 5 MB.</p><a class="btn btn-primary" href="/find">Try again</a></div></div>);
  }
  const hash = await clientHash(c);
  if (await overAiLimit(c, hash)) return page(c, 'Slow down', <div class="wrap section narrow"><div class="empty-box"><h1>Too many requests</h1><p>Please try again in an hour.</p></div></div>);
  let label = null;
  try {
    label = await readLabel(c.env, new Uint8Array(await file.arrayBuffer()));
  } catch (e) {
    console.error('label read failed', e);
  }
  const q = label ? labelQuery(label) : '';
  const results = q ? await searchProducts(c.env.DB, q) : [];
  c.executionCtx.waitUntil(
    c.env.DB.prepare('INSERT INTO ai_log (kind, input, output, matched, client_hash) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind('label', q, JSON.stringify(label), results.length, hash)
      .run(),
  );
  const specs = Object.entries(label?.specs ?? {});
  return page(
    c,
    'Label results',
    <div class="wrap section">
      <p><a href="/find">← Try another photo</a></p>
      <div class="ai-answer">
        <span class="ai-badge">We read your label</span>
        {label && (label.part_number || specs.length) ? (
          <>
            <h1>{[label.brand, label.part_type].filter(Boolean).join(' ') || 'Part found'}</h1>
            <table class="specs read-table">
              <tbody>
                {label.part_number ? <tr><th scope="row">Part number</th><td>{label.part_number}</td></tr> : null}
                {specs.map(([k, v]) => <tr><th scope="row">{k}</th><td>{v}</td></tr>)}
              </tbody>
            </table>
            {label.confidence === 'low' ? <p class="ask">The photo was hard to read. Please check these numbers against your label.</p> : null}
          </>
        ) : (
          <><h1>We couldn't read that label.</h1><p class="muted">Try a closer, sharper photo in good light, or type the part number instead.</p></>
        )}
      </div>
      {results.length ? (
        <section class="dx-group"><h2>Matching parts</h2><div class="grid grid-3">{results.slice(0, 6).map((p) => <ProductCard p={p} trade={isTrade(c)} />)}</div></section>
      ) : (
        <div class="empty-box">
          <h2>No exact match in our catalog yet</h2>
          <p>We'll find it for you.</p>
          <a class="btn btn-primary" href={`/request?part=${encodeURIComponent(q || 'part from photo')}`}>Request this part</a>
        </div>
      )}
    </div>,
  );
});

// ---------- Customer accounts + trade applications ----------
const PROVINCES = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'];
const TRADE_TYPES: Record<string, string> = { hvac: 'HVAC / refrigeration', appliance: 'Appliance repair', auto: 'Auto repair', other: 'Other trade' };

// Account forms only accept posts made from this site.
app.use('/account/*', async (c, next) => {
  if (c.req.method === 'POST') {
    const origin = c.req.header('origin') ?? c.req.header('referer') ?? '';
    let same = false;
    try {
      same = new URL(origin).host === new URL(c.req.url).host;
    } catch {}
    if (!same) return c.text('Blocked: form must be sent from this site.', 403);
  }
  await next();
});

const SignInForm = (props: { note?: string }) => (
  <form method="post" action="/account/login" class="finder-card narrow-card">
    <div class="finder-head"><span class="finder-ic"><Ui.chat /></span><div><h2>Sign in</h2><p class="muted">No password. We email you a one-time sign-in link.</p></div></div>
    {props.note ? <p class="flash ok" role="status">{props.note}</p> : null}
    <label for="login-email">Email</label>
    <input id="login-email" name="email" type="email" required maxlength={200} autocomplete="email" />
    <button class="btn btn-primary btn-lg" type="submit">Email me a sign-in link</button>
    <p class="small muted">Contractors: sign in, then apply for a trade account to unlock trade pricing.</p>
  </form>
);

app.get('/account', async (c) => {
  const cust = c.get('customer');
  if (!cust) {
    return page(c, 'Sign in', <div class="wrap section"><div class="page-head center-head"><h1>Your account</h1><p class="muted">Track orders and, for contractors, get trade pricing.</p></div><SignInForm note={c.req.query('sent') ? 'Check your email for the sign-in link (it expires in 20 minutes).' : c.req.query('admin') ? 'Admin: sign in with your owner email. You will stay signed in for 30 days.' : undefined} /><p class="center small muted" style="margin-top:14px">Store owner? <a href="/admin/login">Sign in with password</a></p></div>);
  }
  const { results: orders } = await c.env.DB.prepare(
    "SELECT id, status, total_cents, subtotal_cents, shipping_cents, created_at, tracking, carrier, shipped_at FROM orders WHERE (customer_id = ?1 OR email = ?2) AND status != 'pending' ORDER BY id DESC LIMIT 50",
  ).bind(cust.id, cust.email).all<any>();
  const { results: myReturns } = await c.env.DB.prepare('SELECT id, order_id, reason, status, created_at FROM returns WHERE customer_id = ?1 OR email = ?2 ORDER BY id DESC LIMIT 50').bind(cust.id, cust.email).all<any>();
  const msg = c.req.query('msg');
  const statusBox: Record<string, any> = {
    approved: <p class="flash ok"><strong>Trade account approved.</strong> You now see trade prices and trade-only parts across the site.</p>,
    pending: <p class="flash pending"><strong>Trade application received.</strong> We'll email you when it's reviewed (usually within one business day).</p>,
    rejected: <p class="flash bad"><strong>Trade application not approved.</strong> {cust.trade_note ?? ''} You can update your details and apply again.</p>,
    none: null,
  };
  return page(
    c,
    'My account',
    <div class="wrap section">
      <div class="order-head"><h1>My account</h1>{cust.trade_status === 'approved' ? <span class="status-pill st-delivered">Trade account</span> : null}</div>
      <p class="muted">{cust.email}</p>
      {isAdmin(c) ? <p><a class="btn btn-primary" href="/admin/">Open admin dashboard</a></p> : null}
      {msg ? <p class="flash ok" role="status">{msg}</p> : null}
      {statusBox[cust.trade_status]}
      <div class="detail-grid">
        <section class="panel">
          <h2>My orders</h2>
          {orders.length ? (
            <table class="specs"><tbody>
              {orders.map((o) => {
                const link = trackingLink(o.carrier, o.tracking);
                return <tr><th scope="row">{orderNo(o.id)}<div class="small muted">{String(o.created_at).slice(0, 10)}</div></th><td>{STATUS_LABEL[o.status as keyof typeof STATUS_LABEL]?.replace('Paid: order from supplier', 'Processing') ?? o.status} · {money(o.total_cents ?? o.subtotal_cents + o.shipping_cents)}{link ? <div><a href={link} target="_blank" rel="noopener">Track package</a></div> : null}{returnable(o) ? <div><a href={`/account/returns/new?order=${o.id}`}>Report a problem / return</a></div> : null}</td></tr>;
              })}
            </tbody></table>
          ) : <p class="muted">No orders yet.</p>}
        </section>
        {cust.trade_status === 'approved' ? (
          <section class="panel">
            <h2>Trade account</h2>
            <p><strong>{cust.company}</strong></p>
            <p class="muted">{TRADE_TYPES[cust.trade_type ?? ''] ?? ''} · {cust.province}</p>
            <ul class="perks"><li><Ui.check /> Trade prices shown everywhere while signed in</li><li><Ui.check /> Trade-only parts unlocked</li><li><Ui.check /> Blind shipping on request (no prices in the box)</li></ul>
          </section>
        ) : cust.trade_status === 'pending' ? null : (
          <form method="post" action="/account/trade-apply" class="panel form tight">
            <h2>Apply for a trade account</h2>
            <p class="muted">For licensed technicians and repair companies. We check your business details before approving.</p>
            <label>Your name <input name="name" required maxlength={100} value={cust.name ?? ''} /></label>
            <label>Company name <input name="company" required maxlength={120} value={cust.company ?? ''} /></label>
            <label>Business number (CRA BN, 9 digits) <input name="business_number" required maxlength={20} pattern="[0-9 ]{9,15}[A-Za-z0-9 ]*" value={cust.business_number ?? ''} /></label>
            <label>Trade licence / certificate number <span class="muted">(e.g. gas technician, refrigeration)</span><input name="licence" maxlength={60} value={cust.licence ?? ''} /></label>
            <label>Phone <input name="phone" required maxlength={30} type="tel" value={cust.phone ?? ''} /></label>
            <label>Trade
              <select name="trade_type" required>{Object.entries(TRADE_TYPES).map(([k, v]) => <option value={k} selected={cust.trade_type === k}>{v}</option>)}</select>
            </label>
            <label>Province
              <select name="province" required><option value="">Select</option>{PROVINCES.map((p) => <option selected={cust.province === p}>{p}</option>)}</select>
            </label>
            <label class="check"><input type="checkbox" name="agree" value="yes" required /> The details are correct and I'm buying for my business.</label>
            <button class="btn btn-primary btn-lg" type="submit">Send application</button>
          </form>
        )}
      </div>
      {myReturns.length ? (
        <section class="panel" style="margin-top:20px">
          <h2>My returns</h2>
          <table class="specs"><tbody>{myReturns.map((r) => <tr><th scope="row">{returnNo(r.id)}<div class="small muted">{String(r.created_at).slice(0, 10)} · order {orderNo(r.order_id)}</div></th><td>{REASONS[r.reason]}<div><span class={`status-pill rt-${r.status}`}>{RETURN_STATUS[r.status] ?? r.status}</span></div></td></tr>)}</tbody></table>
        </section>
      ) : null}
      <form method="post" action="/account/logout" style="margin-top:24px"><button class="btn" type="submit">Sign out</button></form>
    </div>,
  );
});

app.post('/account/login', async (c) => {
  const f = await c.req.parseBody();
  const email = normEmail(f.email);
  if (!validEmail(email)) return page(c, 'Sign in', <div class="wrap section"><SignInForm note="Please enter a valid email address." /></div>);
  const r = await requestLoginLink(c.env, email);
  if (r === 'not_configured') {
    return page(c, 'Sign in', <div class="wrap section narrow"><div class="flash bad">Sign-in emails aren't set up on this store yet. Please try again later or contact us.</div></div>);
  }
  // Same answer whether or not the email has an account, so nobody can probe for customers.
  return c.redirect('/account?sent=1', 303);
});

app.get('/account/verify', async (c) => {
  const cust = await verifyLoginLink(c, c.req.query('token') ?? '');
  if (!cust) {
    return page(c, 'Link expired', <div class="wrap section"><div class="page-head center-head"><h1>That sign-in link didn't work</h1><p class="muted">Links work once and expire after 20 minutes. Get a new one below.</p></div><SignInForm /></div>);
  }
  // The owner lands straight in the admin dashboard.
  return c.redirect(adminEmails(c.env).includes(cust.email.toLowerCase()) ? '/admin/' : '/account', 303);
});

app.post('/account/logout', async (c) => {
  await signOut(c);
  return c.redirect('/', 303);
});

app.post('/account/trade-apply', async (c) => {
  const cust = c.get('customer');
  if (!cust) return c.redirect('/account', 303);
  if (cust.trade_status === 'approved' || cust.trade_status === 'pending') return c.redirect('/account', 303);
  const f = await c.req.parseBody();
  const s = (k: string, n: number) => String(f[k] ?? '').trim().slice(0, n);
  const bn = s('business_number', 20).replace(/\s/g, '');
  const errs: string[] = [];
  if (s('name', 100).length < 2) errs.push('name');
  if (s('company', 120).length < 2) errs.push('company name');
  if (!/^\d{9}([A-Za-z]{2}\d{4})?$/.test(bn)) errs.push('business number (9 digits, e.g. 123456789 or 123456789RT0001)');
  if (s('phone', 30).replace(/\D/g, '').length < 10) errs.push('phone (10 digits)');
  if (!TRADE_TYPES[s('trade_type', 20)]) errs.push('trade');
  if (!PROVINCES.includes(s('province', 2))) errs.push('province');
  if (f.agree !== 'yes') errs.push('confirmation tick');
  if (errs.length) return c.redirect(`/account?msg=${encodeURIComponent(`Please check: ${errs.join(', ')}.`)}`, 303);
  await c.env.DB.prepare(
    "UPDATE customers SET name = ?1, company = ?2, business_number = ?3, licence = ?4, phone = ?5, trade_type = ?6, province = ?7, trade_status = 'pending', trade_note = NULL, applied_at = datetime('now') WHERE id = ?8 AND trade_status IN ('none','rejected')",
  ).bind(s('name', 100), s('company', 120), bn, s('licence', 60) || null, s('phone', 30), s('trade_type', 20), s('province', 2), cust.id).run();
  if (c.env.OWNER_EMAIL) {
    const owner = { ...cust, email: c.env.OWNER_EMAIL } as Customer;
    c.executionCtx.waitUntil(emailCustomer(c.env, owner, 'owner_trade_application', `New trade application: ${s('company', 120)}`,
      `<h1 style="font-size:20px">New trade application</h1><p><strong>${s('company', 120).replace(/</g, '&lt;')}</strong> (${cust.email}) · ${s('province', 2)}</p><p><a href="${c.env.SITE_URL}/admin/trade">Review it</a></p>`,
      `New trade application from ${s('company', 120)} (${cust.email}). Review: ${c.env.SITE_URL}/admin/trade`));
  }
  return c.redirect(`/account?msg=${encodeURIComponent('Application sent. We will email you when it is reviewed.')}`, 303);
});

// ---------- Returns: customer side ----------
const daysSince = (sqlTime: string | null) => (sqlTime ? (Date.now() - new Date(sqlTime.replace(' ', 'T') + 'Z').getTime()) / 86400000 : Infinity);
/** Shipped or delivered, and shipped within the return window. */
const returnable = (o: { status: string; shipped_at?: string | null }) => ['shipped', 'delivered'].includes(o.status) && daysSince(o.shipped_at ?? null) <= RETURN_WINDOW_DAYS;

async function myOrder(c: Context<AppEnv>, orderId: number) {
  const cust = c.get('customer');
  if (!cust || !Number.isInteger(orderId)) return null;
  const o = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?1 AND (customer_id = ?2 OR email = ?3)').bind(orderId, cust.id, cust.email).first<any>();
  if (!o) return null;
  const { results: items } = await c.env.DB.prepare(
    `SELECT oi.id, oi.sku, oi.name, oi.qty, oi.price_cents, oi.supplier,
       oi.qty - COALESCE((SELECT SUM(ri.qty) FROM return_items ri JOIN returns r ON r.id = ri.return_id WHERE ri.order_item_id = oi.id AND r.status != 'denied'), 0) AS left_qty
     FROM order_items oi WHERE oi.order_id = ?1 ORDER BY oi.id`,
  ).bind(orderId).all<any>();
  return { o, items };
}

app.get('/account/returns/new', async (c) => {
  if (!c.get('customer')) return c.redirect('/account', 303);
  const data = await myOrder(c, Number(c.req.query('order')));
  if (!data) return c.notFound();
  const { o, items } = data;
  const err = c.req.query('err');
  if (!returnable(o)) return page(c, 'Return', <div class="wrap section narrow"><p><a href="/account">← My account</a></p><div class="flash bad">This order can't be returned online (returns are open for {RETURN_WINDOW_DAYS} days after shipping). Please <a href="/pages/contact">contact us</a>.</div></div>);
  const open = items.filter((i: any) => i.left_qty > 0);
  return page(
    c,
    'Report a problem',
    <div class="wrap section narrow">
      <p><a href="/account">← My account</a></p>
      <h1>Report a problem with order {orderNo(o.id)}</h1>
      {err ? <p class="flash bad" role="alert">{err}</p> : null}
      {open.length ? (
        <form method="post" action="/account/returns" enctype="multipart/form-data" class="panel form tight return-form">
          <input type="hidden" name="order" value={String(o.id)} />
          <fieldset class="stacked">
            <legend>Which parts?</legend>
            {open.map((i: any) => (
              <label class="return-item"><span><strong>{i.name}</strong><span class="small muted"> · {i.sku}</span></span>
                <select name={`qty_${i.id}`} aria-label={`Quantity to return for ${i.name}`}>
                  <option value="0">0</option>
                  {Array.from({ length: i.left_qty }, (_, n) => <option value={String(n + 1)} selected={n + 1 === i.left_qty && open.length === 1}>{n + 1}</option>)}
                </select>
              </label>
            ))}
          </fieldset>
          <fieldset class="stacked">
            <legend>What happened?</legend>
            {Object.entries(REASONS).map(([k, v]) => <label class="check"><input type="radio" name="reason" value={k} required /> {v}</label>)}
          </fieldset>
          <label>Tell us more <textarea name="details" rows={3} maxlength={1000} placeholder="e.g. box was crushed, motor hums but won't spin, received 35+5 instead of 45+5"></textarea></label>
          <label>Photos (needed for damaged, defective or wrong parts, up to {MAX_PHOTOS})
            <input type="file" name="photos" accept="image/jpeg,image/png,image/webp" multiple data-compress="1" />
          </label>
          <p class="small muted">Photograph the part, its label and the box. Photos are only shared with the supplier handling your claim.</p>
          <fieldset class="stacked">
            <legend>What would you like?</legend>
            <label class="check"><input type="radio" name="wants" value="replacement" checked /> A replacement</label>
            <label class="check"><input type="radio" name="wants" value="refund" /> A refund</label>
          </fieldset>
          <button class="btn btn-primary btn-lg" type="submit">Send request</button>
        </form>
      ) : <p class="flash ok">Every part on this order already has a return request.</p>}
    </div>,
  );
});

app.post('/account/returns', async (c) => {
  if (!c.get('customer')) return c.redirect('/account', 303);
  const f = await c.req.parseBody({ all: true });
  const one = (k: string) => (Array.isArray(f[k]) ? (f[k] as any[])[0] : f[k]);
  const orderId = Number(one('order'));
  const data = await myOrder(c, orderId);
  if (!data) return c.notFound();
  const back = (m: string) => c.redirect(`/account/returns/new?order=${orderId}&err=${encodeURIComponent(m)}`, 303);
  if (!returnable(data.o)) return back('This order is outside the return window.');
  const reason = String(one('reason') ?? '');
  const wants = one('wants') === 'refund' ? 'refund' : 'replacement';
  if (!REASONS[reason]) return back('Choose what happened.');
  const chosen = data.items
    .map((i: any) => ({ ...i, want: Math.floor(Number(one(`qty_${i.id}`) ?? 0)) }))
    .filter((i: any) => i.want > 0);
  if (!chosen.length) return back('Choose at least one part and quantity.');
  if (chosen.some((i: any) => i.want > i.left_qty)) return back('Quantity is more than you can return.');
  const files = ([] as unknown[]).concat(f.photos ?? []).filter((x): x is File => x instanceof File && x.size > 0);
  if (files.length > MAX_PHOTOS) return back(`Up to ${MAX_PHOTOS} photos.`);
  const photos: { mime: string; bytes: Uint8Array }[] = [];
  for (const file of files) {
    if (file.size > MAX_PHOTO_BYTES) return back('Each photo must be under 1.5 MB. Try a smaller photo.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = photoMime(bytes);
    if (!mime) return back('Photos must be JPG, PNG or WebP images.');
    photos.push({ mime, bytes });
  }
  if (AUTO_REASONS.includes(reason) && !photos.length) return back('Please add at least one photo so the supplier can approve the claim quickly.');
  const cust = c.get('customer')!;
  const ret = await c.env.DB.prepare('INSERT INTO returns (order_id, customer_id, email, reason, details, wants) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id')
    .bind(orderId, cust.id, cust.email, reason, String(one('details') ?? '').trim().slice(0, 1000) || null, wants).first<{ id: number }>();
  if (!ret) return back('Something went wrong. Please try again.');
  await c.env.DB.batch([
    ...chosen.map((i: any) => c.env.DB.prepare('INSERT INTO return_items (return_id, order_item_id, sku, name, qty, price_cents, supplier) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)').bind(ret.id, i.id, i.sku, i.name, i.want, i.price_cents, i.supplier)),
    ...photos.map((p) => c.env.DB.prepare('INSERT INTO return_photos (return_id, token, mime, size, data) VALUES (?1, ?2, ?3, ?4, ?5)').bind(ret.id, photoToken(), p.mime, p.bytes.length, p.bytes)),
  ]);
  c.executionCtx.waitUntil(
    (async () => {
      // Supplier at fault: contact the exact supplier right away (unless switched off), then tell the customer and you.
      if (AUTO_REASONS.includes(reason) && c.env.AUTO_SUPPLIER_RMA !== 'false') await contactSuppliers(c.env, ret.id);
      else for (const s of new Set(chosen.map((i: any) => i.supplier || 'UNASSIGNED'))) await c.env.DB.prepare('INSERT OR IGNORE INTO supplier_rmas (return_id, supplier) VALUES (?1, ?2)').bind(ret.id, s).run();
      await notifyNewReturn(c.env, ret.id);
    })(),
  );
  return c.redirect(`/account?msg=${encodeURIComponent(`Return request ${returnNo(ret.id)} sent. We'll email you shortly.`)}`, 303);
});

// Photo links for the supplier/admin. Unguessable token; never indexed.
app.get('/return-photo/:token', async (c) => {
  const token = c.req.param('token');
  if (!/^[a-f0-9]{48}$/.test(token)) return c.notFound();
  const p = await c.env.DB.prepare('SELECT mime, data FROM return_photos WHERE token = ?1').bind(token).first<{ mime: string; data: ArrayBuffer | number[] }>();
  if (!p) return c.notFound();
  const bytes = p.data instanceof ArrayBuffer ? new Uint8Array(p.data) : new Uint8Array(p.data);
  return c.body(bytes, 200, { 'Content-Type': p.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', 'Content-Disposition': 'inline' });
});

// ---------- "Can't find your part?" ----------
app.get('/request', (c) =>
  page(
    c,
    'Request a part',
    <div class="wrap section narrow">
      <h1>Can't find your part?</h1>
      <p class="muted">Send the part number or your equipment's model number. We'll find it and reply by email.</p>
      <form method="post" action="/request" class="card form">
        <label>Part or model number <input name="part_number" required maxlength={120} value={c.req.query('part') ?? ''} /></label>
        <label>Anything else (brand, what it's for) <textarea name="details" rows={3} maxlength={1000}></textarea></label>
        <label>Your email <input name="email" type="email" required maxlength={200} /></label>
        <label>Province
          <select name="province">
            <option value="">Select</option>
            {['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'].map((p) => <option>{p}</option>)}
          </select>
        </label>
        <fieldset>
          <legend>I'm a</legend>
          <label><input type="radio" name="customer_type" value="diy" checked /> Homeowner / DIY</label>
          <label><input type="radio" name="customer_type" value="contractor" /> Contractor / technician</label>
        </fieldset>
        <button class="btn btn-primary btn-lg" type="submit">Send request</button>
      </form>
    </div>,
  ),
);

app.post('/request', async (c) => {
  const f = await c.req.parseBody();
  const part = String(f.part_number ?? '').trim().slice(0, 120);
  const email = String(f.email ?? '').trim().slice(0, 200);
  if (!part || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.redirect('/request', 303);
  await c.env.DB.prepare('INSERT INTO part_requests (part_number, details, email, customer_type, province) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(part, String(f.details ?? '').slice(0, 1000), email, f.customer_type === 'contractor' ? 'contractor' : 'diy', String(f.province ?? '').slice(0, 2) || null)
    .run();
  return page(c, 'Request sent', <div class="wrap section narrow"><div class="card empty"><h1>Got it.</h1><p>We'll search our suppliers for <strong>{part}</strong> and email you.</p><a class="btn btn-primary" href="/">Back to the store</a></div></div>);
});

// ---------- Info pages ----------
app.get('/pages/:slug', (c) => {
  const pg = PAGES[c.req.param('slug')];
  if (!pg) return c.notFound();
  return page(c, pg.title, <ContentPage page={pg} brand={c.env.BRAND} />, { canonical: abs(c.env, `/pages/${c.req.param('slug')}`) });
});

// ---------- Admin: orders + customer data (password protected) ----------
/** Emails that get admin access when signed in (ADMIN_EMAILS, comma-separated; defaults to OWNER_EMAIL). */
const adminEmails = (env: Env) => (env.ADMIN_EMAILS || env.OWNER_EMAIL || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
const isAdmin = (c: Context<AppEnv>) => {
  const cust = c.get('customer');
  return !!cust && adminEmails(c.env).includes(cust.email.toLowerCase());
};

// ---------- Admin login: email + password ----------
const AdminLogin = (props: { err?: string; email?: string }) => (
  <div class="wrap section">
    <div class="page-head center-head"><h1>Admin sign in</h1><p class="muted">For the store owner.</p></div>
    <form method="post" action="/admin/login" class="panel form tight signin-card" style="max-width:460px;margin:0 auto">
      {props.err ? <p class="flash bad" role="alert">{props.err}</p> : null}
      <label>Email <input name="email" type="email" required autocomplete="username" value={props.email ?? ''} /></label>
      <label>Password <input name="password" type="password" required autocomplete="current-password" /></label>
      <button class="btn btn-primary btn-lg" type="submit">Sign in</button>
      <p class="small muted">Forgot the password? Change ADMIN_PASSWORD in Cloudflare → parts-store → Settings → Variables and Secrets. Or <a href="/account?admin=1">get an email sign-in link</a>.</p>
    </form>
  </div>
);
const LOGIN_TRIES_PER_HOUR = 8;

app.get('/admin/login', (c) => (isAdmin(c) ? c.redirect('/admin/', 303) : page(c, 'Admin sign in', <AdminLogin />)));

app.post('/admin/login', async (c) => {
  const f = await c.req.parseBody();
  const email = normEmail(f.email);
  const password = String(f.password ?? '');
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  const ipHash = await sha256(`admin-login:${ip}`);
  const tries = await c.env.DB.prepare("SELECT COUNT(*) n FROM login_tokens WHERE email = ?1 AND created_at > datetime('now','-1 hour')").bind(`fail:${ipHash}`).first<{ n: number }>();
  if ((tries?.n ?? 0) >= LOGIN_TRIES_PER_HOUR) return page(c, 'Admin sign in', <AdminLogin err="Too many tries. Wait an hour, or use the email sign-in link." email={email} />);
  const good = !!c.env.ADMIN_PASSWORD && adminEmails(c.env).includes(email) && (await sameSecret(password, c.env.ADMIN_PASSWORD));
  if (!good) {
    // Failed tries are counted per visitor (stored as used, expired tokens so they can never sign anyone in).
    await c.env.DB.prepare("INSERT INTO login_tokens (token_hash, email, expires_at, used_at) VALUES (?1, ?2, datetime('now'), datetime('now'))").bind(await sha256(crypto.randomUUID()), `fail:${ipHash}`).run();
    return page(c, 'Admin sign in', <AdminLogin err="Wrong email or password." email={email} />);
  }
  await startSession(c, email);
  return c.redirect('/admin/', 303);
});

app.use('/admin/*', async (c, next) => {
  const path = new URL(c.req.url).pathname;
  if (path === '/admin/login') return next();
  const signedInAdmin = isAdmin(c);
  if (!signedInAdmin && !c.env.ADMIN_PASSWORD && !adminEmails(c.env).length) return c.text('Admin disabled (set OWNER_EMAIL or ADMIN_PASSWORD).', 503);
  // Browsers resend the admin login automatically, so block admin form posts that come from other websites.
  if (c.req.method === 'POST') {
    const origin = c.req.header('origin') ?? c.req.header('referer') ?? '';
    let sameSite = false;
    try {
      sameSite = new URL(origin).host === new URL(c.req.url).host;
    } catch {}
    if (!sameSite) return c.text('Blocked: admin changes must come from this site.', 403);
  }
  // 1) Signed in with the owner's email (30-day session): straight in.
  if (signedInAdmin) return next();
  // 2) Backup: the admin password (browser popup), e.g. if email ever stops working.
  if (c.env.ADMIN_PASSWORD && (c.req.header('authorization') || !adminEmails(c.env).length)) {
    return basicAuth({ username: 'admin', password: c.env.ADMIN_PASSWORD })(c, next);
  }
  // 3) Otherwise send them to the normal sign-in page.
  if (c.req.method === 'GET') return c.redirect('/admin/login', 303);
  return c.text('Please sign in.', 401);
});

app.get('/admin/', async (c) => {
  const db = c.env.DB;
  const [todo, failedEmails, orders, topSearches, missed, requests, provinces, sellers, inbound] = await Promise.all([
    db.prepare("SELECT * FROM orders WHERE status IN ('paid','ordered_from_supplier') ORDER BY paid_at ASC LIMIT 100").all<any>(),
    db.prepare("SELECT COUNT(*) n FROM email_outbox WHERE status IN ('failed','not_configured')").all<any>(),
    db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 50').all<any>(),
    db.prepare("SELECT query, COUNT(*) n, MAX(results) r FROM search_log WHERE created_at > datetime('now','-30 days') GROUP BY lower(query) ORDER BY n DESC LIMIT 25").all<any>(),
    db.prepare("SELECT query, COUNT(*) n FROM search_log WHERE results = 0 AND created_at > datetime('now','-30 days') GROUP BY lower(query) ORDER BY n DESC LIMIT 25").all<any>(),
    db.prepare('SELECT * FROM part_requests ORDER BY id DESC LIMIT 25').all<any>(),
    db.prepare("SELECT COALESCE(province,'?') province, COUNT(*) n, SUM(total_cents) t FROM orders WHERE status != 'pending' GROUP BY province ORDER BY t DESC").all<any>(),
    db.prepare("SELECT oi.sku, oi.name, SUM(oi.qty) units, SUM(oi.qty*oi.price_cents) rev FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status != 'pending' GROUP BY oi.sku ORDER BY units DESC LIMIT 25").all<any>(),
    db.prepare("SELECT * FROM inbound_emails WHERE created_at > datetime('now','-14 days') ORDER BY id DESC LIMIT 15").all<any>(),
  ]);
  const T = (props: { head: string[]; rows: any[][] }) => (
    <div class="table-wrap">
      <table class="data">
        <thead><tr>{props.head.map((h) => <th scope="col">{h}</th>)}</tr></thead>
        <tbody>{props.rows.length ? props.rows.map((r) => <tr>{r.map((x) => <td>{x ?? ''}</td>)}</tr>) : <tr><td colspan={props.head.length}>No data yet</td></tr>}</tbody>
      </table>
    </div>
  );
  return page(
    c,
    'Admin',
    <div class="wrap section">
      <h1>Store dashboard</h1>
      <nav class="admin-nav" aria-label="Admin"><a href="/admin/products">Products &amp; CSV import</a><a href="/admin/trade">Trade accounts</a><a href="/admin/returns">Returns</a><a href="/admin/suppliers">Suppliers</a><a href="/admin/summary">Daily summary</a><a href="/admin/emails">Email outbox</a></nav>
      <h2>Needs action</h2>
      <T
        head={['Order', 'Paid', 'Status', 'Customer', 'Prov.', 'Total', '']}
        rows={todo.results.map((o) => [
          orderNo(o.id),
          o.paid_at,
          <span class={`status-pill st-${o.status}`}>{STATUS_LABEL[o.status as keyof typeof STATUS_LABEL] ?? o.status}</span>,
          o.customer_name,
          o.province,
          o.total_cents != null ? money(o.total_cents) : '',
          <a class="btn btn-primary" href={`/admin/orders/${o.id}`}>{o.status === 'paid' ? 'Send to supplier' : 'Add tracking'}</a>,
        ])}
      />
      <h2>Supplier emails (last 14 days)</h2>
      <p class="muted small">Replies to your purchase orders. Tracking numbers are applied automatically and the customer is emailed. A copy of every email is in your inbox.</p>
      <T
        head={['When', 'From', 'Order', 'Result', 'Details']}
        rows={inbound.results.map((m) => [
          m.created_at,
          m.from_email,
          m.order_id ? <a href={`/admin/orders/${m.order_id}`}>{orderNo(m.order_id)}</a> : '—',
          <span class={`status-pill ${m.result === 'shipped' ? 'st-shipped' : m.result === 'duplicate' || m.result === 'confirmed' ? 'st-delivered' : 'st-paid'}`}>{m.result === 'shipped' ? 'Tracking sent to customer' : m.result === 'duplicate' ? 'Already had it' : m.result === 'confirmed' ? 'Supplier confirmed' : 'Needs you'}</span>,
          m.tracking ? `${CARRIERS[m.carrier]?.name ?? m.carrier} ${m.tracking}` : m.note,
        ])}
      />
      {failedEmails.results[0]?.n ? <p class="notice"><strong>{failedEmails.results[0].n} email(s) not sent.</strong> <a href="/admin/emails">Open the outbox</a></p> : null}
      <h2>Best sellers (paid orders) → candidates to stock yourself</h2>
      <T head={['SKU', 'Part', 'Units', 'Revenue']} rows={sellers.results.map((s) => [s.sku, s.name, s.units, money(s.rev)])} />
      <h2>Searches with NO results (last 30 days) → parts to add next</h2>
      <T head={['Search', 'Times']} rows={missed.results.map((s) => [s.query, s.n])} />
      <h2>Top searches (last 30 days)</h2>
      <T head={['Search', 'Times', 'Results']} rows={topSearches.results.map((s) => [s.query, s.n, s.r])} />
      <h2>Sales by province</h2>
      <T head={['Province', 'Orders', 'Total']} rows={provinces.results.map((p) => [p.province, p.n, money(p.t ?? 0)])} />
      <h2>Part requests</h2>
      <T head={['When', 'Part #', 'Details', 'Email', 'Type', 'Prov.']} rows={requests.results.map((r) => [r.created_at, r.part_number, r.details, r.email, r.customer_type, r.province])} />
      <h2>Orders</h2>
      <T
        head={['#', 'When', 'Status', 'Customer', 'Type', 'Prov.', 'Total', 'Update']}
        rows={orders.results.map((o) => [
          <a href={`/admin/orders/${o.id}`}>{orderNo(o.id)}</a>,
          o.created_at,
          STATUS_LABEL[o.status as keyof typeof STATUS_LABEL] ?? o.status,
          o.email,
          o.customer_type,
          o.province,
          o.total_cents != null ? money(o.total_cents) : money(o.subtotal_cents + o.shipping_cents),
          <a href={`/admin/orders/${o.id}`}>Open</a>,
        ])}
      />
    </div>,
  );
});

app.get('/admin/orders/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id < 1) return c.notFound();
  const data = await loadOrder(c.env.DB, id);
  if (!data) return c.notFound();
  const { o, items } = data;
  const { results: emails } = await c.env.DB.prepare('SELECT id, kind, to_email, status, error, sent_at, created_at FROM email_outbox WHERE order_id = ?1 ORDER BY id').bind(id).all<any>();
  const bySupplier = new Map<string, ItemRow[]>();
  for (const i of items) {
    const k = i.supplier || 'UNASSIGNED';
    bySupplier.set(k, [...(bySupplier.get(k) ?? []), i]);
  }
  const po = await poStatus(c.env.DB, id, [...bySupplier.keys()]);
  const { results: pkgs } = await c.env.DB.prepare('SELECT * FROM shipments WHERE order_id = ?1 ORDER BY id').bind(id).all<any>();
  const msg = c.req.query('msg');
  const err = c.req.query('err');
  const link = trackingLink(o.carrier, o.tracking);
  const steps = nextSteps(o.status);
  return page(
    c,
    `Order ${orderNo(id)}`,
    <div class="wrap section">
      <p><a href="/admin/">← Dashboard</a></p>
      <div class="order-head">
        <h1>Order {orderNo(id)}</h1>
        <span class={`status-pill st-${o.status}`}>{STATUS_LABEL[o.status as keyof typeof STATUS_LABEL] ?? o.status}</span>
      </div>
      {msg ? <p class="flash ok" role="status">{msg}</p> : null}
      {err ? <p class="flash bad" role="alert">{err}</p> : null}

      <ol class="timeline" aria-label="Order progress">
        {[['Paid', o.paid_at], ['Ordered from supplier', o.ordered_at], ['Shipped', o.shipped_at], ['Delivered', o.delivered_at]].map(([l, t]) => (
          <li class={t ? 'done' : ''}><strong>{l}</strong><span>{t ?? '—'}</span></li>
        ))}
      </ol>

      <div class="detail-grid">
        <section class="panel">
          <h2>Customer</h2>
          <p><strong>{o.customer_name ?? '—'}</strong> · {o.customer_type === 'contractor' ? 'Contractor' : 'Homeowner'}</p>
          <p>{o.email ?? '—'}{o.phone ? ` · ${o.phone}` : ''}</p>
          <p class="muted">{addressLines(o).slice(1, 4).join(', ')}</p>
          <table class="specs">
            <tbody>
              <tr><th scope="row">Subtotal</th><td>{money(o.subtotal_cents)}</td></tr>
              <tr><th scope="row">Shipping</th><td>{o.shipping_cents ? money(o.shipping_cents) : 'Free'}</td></tr>
              <tr><th scope="row">Tax</th><td>{money(o.tax_cents)}</td></tr>
              <tr><th scope="row">Total paid</th><td><strong>{o.total_cents != null ? money(o.total_cents) : '—'}</strong></td></tr>
            </tbody>
          </table>
        </section>

        <section class="panel">
          <h2>Next step</h2>
          {o.status === 'pending' ? <p class="muted">Waiting for payment. Nothing to do yet.</p> : null}
          {o.status === 'paid' ? (
            <form method="post" action={`/admin/orders/${id}/ordered`} class="form tight">
              <p>1. Place each supplier order below that isn't marked "Emailed" (copy it to their site or email, or use the "Email this order" button).<br />2. Then confirm here.</p>
              <label>Supplier order number <span class="muted">(optional)</span><input name="supplier_ref" maxlength={80} /></label>
              <button class="btn btn-primary" type="submit">I've ordered it from the supplier</button>
            </form>
          ) : null}
          {o.status === 'ordered_from_supplier' ? (
            <form method="post" action={`/admin/orders/${id}/shipped`} class="form tight">
              <p>When the supplier sends tracking, enter it here. The customer gets a "your order shipped" email with a tracking link.</p>
              <label>Carrier
                <select name="carrier" required>
                  <option value="">Choose carrier</option>
                  {Object.entries(CARRIERS).map(([k, v]) => <option value={k}>{v.name}</option>)}
                </select>
              </label>
              <label>Tracking number <input name="tracking" required maxlength={60} pattern="[A-Za-z0-9 -]{6,60}" title="Letters, numbers, spaces or dashes (6-60)" /></label>
              <button class="btn btn-primary" type="submit">Mark shipped and email customer</button>
            </form>
          ) : null}
          {o.status === 'shipped' ? (
            <div>
              <p>Shipped with <strong>{o.carrier && CARRIERS[o.carrier] ? CARRIERS[o.carrier].name : '—'}</strong> · {link ? <a href={link} target="_blank" rel="noopener">{o.tracking}</a> : o.tracking}</p>
              <form method="post" action={`/admin/orders/${id}/delivered`} class="form tight">
                <button class="btn btn-primary" type="submit">Mark delivered and email customer</button>
              </form>
            </div>
          ) : null}
          {o.status === 'delivered' ? <p>Done. Delivered {o.delivered_at}.</p> : null}
          {o.status === 'cancelled' ? <p>This order was cancelled. Refund it in your Stripe dashboard if you haven't yet.</p> : null}
          {o.supplier_ref ? <p class="small muted">Supplier order #: {o.supplier_ref}</p> : null}
          {steps.includes('cancelled') ? (
            <form method="post" action={`/admin/orders/${id}/cancelled`} class="cancel-form">
              <label class="check"><input type="checkbox" name="confirm" value="yes" required /> Yes, cancel this order (refund separately in Stripe)</label>
              <button class="btn" type="submit">Cancel order</button>
            </form>
          ) : null}
        </section>
      </div>

      <h2 class="sub-h">Supplier order{bySupplier.size > 1 ? 's' : ''} (blind ship to the customer)</h2>
      {[...bySupplier.entries()].map(([supplier, list], idx) => {
        const text = supplierOrderText(o, list, supplier, c.env.BRAND);
        return (
          <section class="panel supplier-block">
            <div class="supplier-head">
              <h3>{supplier}{supplier === 'UNASSIGNED' || (supplier === 'SAMPLE' && !po.get(supplier)?.supplier) ? <span class="warn-tag">Set a real supplier on these products</span> : null}</h3>
              <button type="button" class="btn btn-dark" data-copy={`supplier-${idx}`}>Copy order</button>
            </div>
            {(() => {
              const st = po.get(supplier);
              const s = st?.supplier;
              const e = st?.email;
              if (e?.status === 'sent') return <p class="po-line po-sent">✓ Emailed to {e.to_email} {e.sent_at ? `at ${e.sent_at}` : ''}. Wait for their reply with tracking.</p>;
              const canSend = o.status === 'paid' && s?.orders_email;
              return (
                <div class={`po-line ${e?.status === 'failed' ? 'po-failed' : 'po-manual'}`}>
                  <span>
                    {e?.status === 'failed' ? <>Sending to {e.to_email} failed: {e.error}</>
                      : !s ? <>Not set up in <a href="/admin/suppliers">Suppliers</a>: place this order yourself.</>
                      : !s.orders_email ? <>No orders email for {supplier}: place this order yourself, or add one in <a href="/admin/suppliers">Suppliers</a>.</>
                      : !s.auto_order ? <>Automatic orders are off for {supplier}.</>
                      : <>Not emailed yet.</>}
                  </span>
                  {canSend ? (
                    <form method="post" action={`/admin/orders/${id}/po/${s!.id}`}>
                      <button class="btn" type="submit">Email this order to {s!.orders_email} now</button>
                    </form>
                  ) : null}
                </div>
              );
            })()}
            <table class="data">
              <thead><tr><th scope="col">Qty</th><th scope="col">Supplier part #</th><th scope="col">Our SKU</th><th scope="col">Description</th></tr></thead>
              <tbody>{list.map((i) => <tr><td>{i.qty}</td><td><strong>{i.supplier_sku || i.mpn || '—'}</strong></td><td>{i.sku}</td><td>{i.name}</td></tr>)}</tbody>
            </table>
            <label class="sr-only" for={`supplier-${idx}`}>Supplier order text</label>
            <textarea id={`supplier-${idx}`} class="copy-box" readonly rows={12}>{text}</textarea>
          </section>
        );
      })}

      {pkgs.length ? (
        <>
          <h2 class="sub-h">Packages</h2>
          <div class="table-wrap"><table class="data">
            <thead><tr><th scope="col">Supplier</th><th scope="col">Carrier</th><th scope="col">Tracking</th><th scope="col">From</th><th scope="col">When</th></tr></thead>
            <tbody>{pkgs.map((s) => { const l = trackingLink(s.carrier, s.tracking); return <tr><td>{s.supplier ?? '—'}</td><td>{CARRIERS[s.carrier]?.name ?? s.carrier}</td><td>{l ? <a href={l} target="_blank" rel="noopener">{s.tracking}</a> : s.tracking}</td><td>{s.source === 'email' ? 'Supplier email (automatic)' : s.source === 'supplier_link' ? 'Supplier tracking page' : 'Entered by you'}</td><td>{s.created_at}</td></tr>; })}</tbody>
          </table></div>
        </>
      ) : null}

      <h2 class="sub-h">Emails for this order</h2>
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th scope="col">Email</th><th scope="col">To</th><th scope="col">Status</th><th scope="col">When</th><th scope="col"></th></tr></thead>
          <tbody>
            {emails.length ? emails.map((e) => (
              <tr>
                <td>{e.kind.replace(/_/g, ' ')}</td>
                <td>{e.to_email}</td>
                <td><span class={`status-pill em-${e.status}`}>{e.status.replace('_', ' ')}</span>{e.error ? <div class="small muted">{e.error}</div> : null}</td>
                <td>{e.sent_at ?? e.created_at}</td>
                <td>{e.status !== 'sent' ? <form method="post" action={`/admin/emails/${e.id}/send`}><input type="hidden" name="back" value={`/admin/orders/${id}`} /><button class="btn" type="submit">Send again</button></form> : null}</td>
              </tr>
            )) : <tr><td colspan={5}>No emails yet</td></tr>}
          </tbody>
        </table>
      </div>
    </div>,
  );
});

// Email one supplier its purchase order now (even if its automatic orders are off).
app.post('/admin/orders/:id/po/:sid', async (c) => {
  const id = Number(c.req.param('id'));
  const sid = Number(c.req.param('sid'));
  if (!Number.isInteger(id) || !Number.isInteger(sid)) return c.notFound();
  const results = await sendSupplierOrders(c.env, id, sid);
  const mine = results.find((r) => r.to && r.status !== 'manual') ?? results.find((r) => r.status === 'failed');
  const ok = results.some((r) => r.status === 'sent');
  const text = !results.length ? 'This order is not waiting for a supplier order.'
    : mine?.status === 'failed' ? `Could not email the supplier: ${mine.reason ?? 'unknown error'}`
    : ok ? `Order emailed to the supplier.${results.every((r) => r.status === 'sent') ? ' All suppliers have it, so the order is now "Ordered from supplier".' : ''}`
    : 'Nothing was sent.';
  return c.redirect(`/admin/orders/${id}?${mine?.status === 'failed' || !ok ? 'err' : 'msg'}=${encodeURIComponent(text)}`, 303);
});

// One endpoint per step, so a stale page can never move an order backwards.
app.post('/admin/orders/:id/:to', async (c) => {
  const id = Number(c.req.param('id'));
  const step = c.req.param('to');
  const to = step === 'ordered' ? 'ordered_from_supplier' : step;
  const back = (m: string, bad = false) => c.redirect(`/admin/orders/${id}?${bad ? 'err' : 'msg'}=${encodeURIComponent(m)}`, 303);
  const data = Number.isInteger(id) ? await loadOrder(c.env.DB, id) : null;
  if (!data) return c.notFound();
  const { o } = data;
  if (!canMove(o.status, to)) return back(`Can't change "${STATUS_LABEL[o.status as keyof typeof STATUS_LABEL] ?? o.status}" to "${to}".`, true);
  const f = await c.req.parseBody();
  let res: D1Result;
  if (to === 'ordered_from_supplier') {
    res = await c.env.DB.prepare("UPDATE orders SET status = 'ordered_from_supplier', supplier_ref = ?1, ordered_at = datetime('now') WHERE id = ?2 AND status = 'paid'")
      .bind(String(f.supplier_ref ?? '').trim().slice(0, 80) || null, id).run();
  } else if (to === 'shipped') {
    const carrier = String(f.carrier ?? '');
    const tracking = String(f.tracking ?? '').trim().toUpperCase();
    if (!CARRIERS[carrier]) return back('Choose a carrier.', true);
    if (!/^[A-Z0-9 -]{6,60}$/.test(tracking)) return back('Tracking number looks wrong: use 6-60 letters, numbers, spaces or dashes.', true);
    res = await c.env.DB.prepare("UPDATE orders SET status = 'shipped', carrier = ?1, tracking = ?2, shipped_at = datetime('now') WHERE id = ?3 AND status = 'ordered_from_supplier'")
      .bind(carrier, tracking, id).run();
    if (res.meta.changes > 0) await c.env.DB.prepare("INSERT OR IGNORE INTO shipments (order_id, carrier, tracking, source) VALUES (?1, ?2, ?3, 'admin')").bind(id, carrier, tracking.replace(/[\s-]/g, '')).run();
  } else if (to === 'delivered') {
    res = await c.env.DB.prepare("UPDATE orders SET status = 'delivered', delivered_at = datetime('now') WHERE id = ?1 AND status = 'shipped'").bind(id).run();
  } else if (to === 'cancelled') {
    if (f.confirm !== 'yes') return back('Tick the box to confirm cancelling.', true);
    res = await c.env.DB.prepare("UPDATE orders SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ?1 AND status IN ('pending','paid','ordered_from_supplier')").bind(id).run();
  } else {
    return back('Unknown step.', true);
  }
  if (!res.meta.changes) return back('The order changed in the meantime. Please check it and try again.', true);
  const fresh = await loadOrder(c.env.DB, id);
  const emailKind = { shipped: 'order_shipped', delivered: 'order_delivered', cancelled: o.status === 'pending' ? '' : 'order_cancelled' }[to as 'shipped'];
  if (fresh && emailKind) await notify(c.env, c.env.DB, emailKind, fresh.o, fresh.items);
  const sent = emailKind ? await c.env.DB.prepare('SELECT status FROM email_outbox WHERE order_id = ?1 AND kind = ?2').bind(id, emailKind).first<{ status: string }>() : null;
  const emailNote = !emailKind ? '' : sent?.status === 'sent' ? ' Customer emailed.' : ' Email NOT sent yet (see Emails below).';
  return back(`Saved.${emailNote}`);
});

// ---------- Products: CSV import / export ----------
const MAX_CSV_BYTES = 3 * 1024 * 1024;

app.get('/admin/products', async (c) => {
  const db = c.env.DB;
  const [counts, samples, noCost, recent] = await Promise.all([
    db.prepare('SELECT department, COUNT(*) n, SUM(active) live FROM products GROUP BY department').all<any>(),
    db.prepare('SELECT COUNT(*) n FROM products WHERE is_sample = 1 AND active = 1').first<{ n: number }>(),
    db.prepare('SELECT COUNT(*) n FROM products WHERE active = 1 AND cost_cents IS NULL AND is_sample = 0').first<{ n: number }>(),
    db.prepare('SELECT sku, name, price_cents, cost_cents, supplier, active, updated_at FROM products WHERE is_sample = 0 ORDER BY updated_at DESC LIMIT 20').all<any>(),
  ]);
  const msg = c.req.query('msg');
  return page(
    c,
    'Products',
    <div class="wrap section">
      <p><a href="/admin/">← Dashboard</a></p>
      <h1>Products</h1>
      {msg ? <p class="flash ok" role="status">{msg}</p> : null}
      <div class="detail-grid">
        <section class="panel">
          <h2>Import from a spreadsheet (CSV)</h2>
          <ol class="howto">
            <li><a href="/admin/products/template.csv">Download the template</a> (or <a href="/admin/products/export.csv">export your current products</a> to edit them).</li>
            <li>Fill it in with Excel or Google Sheets, then save as <strong>CSV</strong>.</li>
            <li>Upload it below. You'll see a <strong>preview with any problems first</strong>. Nothing changes until you confirm.</li>
          </ol>
          <form method="post" action="/admin/products/import" enctype="multipart/form-data" class="form tight">
            <label>CSV file <input type="file" name="file" accept=".csv,text/csv" required /></label>
            <button class="btn btn-primary" type="submit">Check file</button>
          </form>
          <p class="small muted">Same SKU = update that product. New SKU = new product. Max {MAX_ROWS.toLocaleString()} rows and 3 MB per file.</p>
        </section>
        <section class="panel">
          <h2>Catalog</h2>
          <table class="specs"><tbody>
            {counts.results.map((r) => <tr><th scope="row">{DEPARTMENTS[r.department]?.name ?? r.department}</th><td>{r.live} live / {r.n} total</td></tr>)}
          </tbody></table>
          {noCost?.n ? <p class="notice">{noCost.n} live product(s) have no supplier cost, so their profit can't be calculated.</p> : null}
          {samples?.n ? (
            <form method="post" action="/admin/products/hide-samples" class="cancel-form">
              <p>{samples.n} sample products are still showing on the site.</p>
              <label class="check"><input type="checkbox" name="confirm" value="yes" required /> Yes, hide all sample products</label>
              <button class="btn" type="submit">Hide sample products</button>
            </form>
          ) : null}
          <form method="post" action="/admin/products/reindex" class="cancel-form">
            <button class="btn" type="submit">Rebuild search index</button>
          </form>
        </section>
      </div>
      <h2 class="sub-h">Recently imported or updated</h2>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">SKU</th><th scope="col">Name</th><th scope="col">Price</th><th scope="col">Cost</th><th scope="col">Margin</th><th scope="col">Supplier</th><th scope="col">Live</th><th scope="col">Updated</th></tr></thead>
        <tbody>{recent.results.length ? recent.results.map((p) => (
          <tr><td>{p.sku}</td><td>{p.name}</td><td>{money(p.price_cents)}</td><td>{p.cost_cents == null ? '—' : money(p.cost_cents)}</td>
            <td>{p.cost_cents == null ? '—' : `${Math.round(((p.price_cents - p.cost_cents) / p.price_cents) * 100)}%`}</td><td>{p.supplier ?? '—'}</td><td>{p.active ? 'yes' : 'no'}</td><td>{p.updated_at}</td></tr>
        )) : <tr><td colspan={8}>No imported products yet</td></tr>}</tbody>
      </table></div>
      <h2 class="sub-h">Columns</h2>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">Column</th><th scope="col">What to put</th></tr></thead>
        <tbody>{COLUMNS.map((k) => <tr><td><code>{k}</code>{['sku', 'name', 'department', 'category', 'price'].includes(k) ? ' *' : ''}</td><td>{COLUMN_HELP[k]}</td></tr>)}</tbody>
      </table></div>
      <p class="small muted">* required</p>
    </div>,
  );
});

app.get('/admin/products/template.csv', (c) => {
  const example = ['PN-10001', 'Dual run capacitor 45+5 uF 440/370V round', 'hvac', 'Run capacitor', '34.99', '12.40', 'Titan Pro', 'TRCFD455',
    'Carrier P291-4554RS, Goodman CAP050450440RT', 'AC condensers using 45/5 uF', 'uF=45+5; Voltage=440/370V; Shape=Round', '', 'yes', 'in_stock', '1-3', 'Neuco', 'NEU-TRCFD455', '', 'yes'];
  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header('Content-Disposition', 'attachment; filename="products-template.csv"');
  return c.body(toCsv([[...COLUMNS], example]));
});

app.get('/admin/products/export.csv', async (c) => {
  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header('Content-Disposition', `attachment; filename="products-${new Date().toISOString().slice(0, 10)}.csv"`);
  return c.body(toCsv(await exportRows(c.env.DB)));
});

async function readCsvUpload(c: Context<AppEnv>) {
  const f = await c.req.parseBody();
  let text = '';
  if (f.file instanceof File) {
    if (f.file.size > MAX_CSV_BYTES) return { error: 'File is larger than 3 MB. Split it into smaller files.' };
    text = await f.file.text();
  } else if (typeof f.csv === 'string') text = f.csv;
  if (text.length > MAX_CSV_BYTES) return { error: 'File is larger than 3 MB.' };
  if (!text.trim()) return { error: 'The file is empty.' };
  try {
    return { text, rows: parseCsv(text), form: f };
  } catch (e) {
    return { error: `Couldn't read the CSV: ${(e as Error).message}` };
  }
}

app.post('/admin/products/import', async (c) => {
  const up = await readCsvUpload(c);
  const fail = (m: string) => page(c, 'Import problem', <div class="wrap section narrow"><p><a href="/admin/products">← Products</a></p><div class="flash bad">{m}</div></div>);
  if ('error' in up) return fail(up.error!);
  const { valid, errors, unknown } = validateRows(up.rows!);
  const headerError = errors.find((e) => e.line === 1);
  if (headerError) return fail(headerError.errors.join(' '));
  const skus = valid.map((v) => v.sku);
  const existing = new Set<string>();
  for (let i = 0; i < skus.length; i += 90) {
    const chunk = skus.slice(i, i + 90);
    const { results } = await c.env.DB.prepare(`SELECT sku FROM products WHERE sku IN (${chunk.map((_, j) => `?${j + 1}`).join(',')})`).bind(...chunk).all<{ sku: string }>();
    results.forEach((r) => existing.add(r.sku));
  }
  const lowMargin = valid.filter((v) => v.cost_cents != null && (v.price_cents - v.cost_cents) / v.price_cents < 0.15);
  return page(
    c,
    'Check import',
    <div class="wrap section">
      <p><a href="/admin/products">← Products</a></p>
      <h1>Check before importing</h1>
      <ol class="timeline">
        <li class="done"><strong>{valid.length - [...existing].length} new</strong><span>products to add</span></li>
        <li class="done"><strong>{[...existing].length} updates</strong><span>existing SKUs to change</span></li>
        <li class={errors.length ? '' : 'done'}><strong>{errors.length} with problems</strong><span>{errors.length ? 'will be skipped' : 'none'}</span></li>
        <li class={lowMargin.length ? '' : 'done'}><strong>{lowMargin.length} low margin</strong><span>under 15% profit</span></li>
      </ol>
      {unknown.length ? <p class="notice">These columns aren't recognised and will be ignored: {unknown.join(', ')}</p> : null}
      {errors.length ? (
        <>
          <h2 class="sub-h">Rows with problems (fix them in your file and upload again)</h2>
          <div class="table-wrap"><table class="data">
            <thead><tr><th scope="col">Line</th><th scope="col">SKU</th><th scope="col">Problem</th></tr></thead>
            <tbody>{errors.slice(0, 200).map((e) => <tr><td>{e.line}</td><td>{e.sku}</td><td>{e.errors.join('; ')}</td></tr>)}</tbody>
          </table></div>
          {errors.length > 200 ? <p class="muted">…and {errors.length - 200} more.</p> : null}
        </>
      ) : null}
      {lowMargin.length ? (
        <>
          <h2 class="sub-h">Low margin (check these prices)</h2>
          <div class="table-wrap"><table class="data">
            <thead><tr><th scope="col">SKU</th><th scope="col">Name</th><th scope="col">Price</th><th scope="col">Cost</th><th scope="col">Margin</th></tr></thead>
            <tbody>{lowMargin.slice(0, 50).map((v) => <tr><td>{v.sku}</td><td>{v.name}</td><td>{money(v.price_cents)}</td><td>{money(v.cost_cents!)}</td><td>{Math.round(((v.price_cents - v.cost_cents!) / v.price_cents) * 100)}%</td></tr>)}</tbody>
          </table></div>
        </>
      ) : null}
      <h2 class="sub-h">Preview (first 15 rows)</h2>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col"></th><th scope="col">SKU</th><th scope="col">Name</th><th scope="col">Dept.</th><th scope="col">Category</th><th scope="col">Price</th><th scope="col">Cost</th><th scope="col">Supplier</th><th scope="col">Live</th></tr></thead>
        <tbody>{valid.slice(0, 15).map((v) => <tr><td>{existing.has(v.sku) ? 'update' : 'new'}</td><td>{v.sku}</td><td>{v.name}</td><td>{v.department}</td><td>{v.category}</td><td>{money(v.price_cents)}</td><td>{v.cost_cents == null ? '—' : money(v.cost_cents)}</td><td>{v.supplier ?? '—'}</td><td>{v.active ? 'yes' : 'no'}</td></tr>)}</tbody>
      </table></div>
      {valid.length ? (
        <form method="post" action="/admin/products/import/confirm" class="panel form tight confirm-box">
          <textarea name="csv" hidden>{up.text}</textarea>
          {errors.length ? <label class="check"><input type="checkbox" name="skip_errors" value="yes" required /> Import the {valid.length} good rows and skip the {errors.length} with problems</label> : null}
          <button class="btn btn-primary btn-lg" type="submit">Import {valid.length} product{valid.length === 1 ? '' : 's'}</button>
        </form>
      ) : <p class="flash bad">No valid rows to import.</p>}
    </div>,
  );
});

app.post('/admin/products/import/confirm', async (c) => {
  const up = await readCsvUpload(c);
  if ('error' in up) return c.redirect(`/admin/products?msg=${encodeURIComponent(up.error!)}`, 303);
  // Re-check everything on the server; never trust the preview page.
  const { valid, errors } = validateRows(up.rows!);
  if (errors.some((e) => e.line === 1)) return c.redirect(`/admin/products?msg=${encodeURIComponent('Import cancelled: the file header has problems.')}`, 303);
  if (errors.length && up.form?.skip_errors !== 'yes') return c.redirect(`/admin/products?msg=${encodeURIComponent('Import cancelled: confirm skipping the rows with problems.')}`, 303);
  const { added, updated } = await upsertProducts(c.env.DB, valid);
  const indexed = await reindexAll(c.env.DB);
  return c.redirect(`/admin/products?msg=${encodeURIComponent(`Imported: ${added} new, ${updated} updated${errors.length ? `, ${errors.length} skipped` : ''}. Search index rebuilt (${indexed} products).`)}`, 303);
});

app.post('/admin/products/hide-samples', async (c) => {
  const f = await c.req.parseBody();
  if (f.confirm !== 'yes') return c.redirect('/admin/products', 303);
  const r = await c.env.DB.prepare('UPDATE products SET active = 0, updated_at = datetime(\'now\') WHERE is_sample = 1 AND active = 1').run();
  return c.redirect(`/admin/products?msg=${encodeURIComponent(`${r.meta.changes} sample products hidden.`)}`, 303);
});

app.post('/admin/products/reindex', async (c) => {
  const n = await reindexAll(c.env.DB);
  return c.redirect(`/admin/products?msg=${encodeURIComponent(`Search index rebuilt (${n} products).`)}`, 303);
});

// ---------- Daily summary ----------
app.get('/admin/summary', async (c) => {
  const s = await buildSummary(c.env, 1);
  const e = summaryEmail(c.env, s);
  const msg = c.req.query('msg');
  return page(
    c,
    'Daily summary',
    <div class="wrap section">
      <p><a href="/admin/">← Dashboard</a></p>
      <h1>Daily summary</h1>
      {msg ? <p class="flash ok" role="status">{msg}</p> : null}
      <p class="muted">Emailed to {c.env.OWNER_EMAIL || '(set OWNER_EMAIL in Cloudflare)'} every morning around 6:30–7:30 am Toronto time. This is yesterday's ({s.day}).</p>
      <form method="post" action="/admin/summary/send" class="form tight"><button class="btn btn-primary" type="submit" disabled={!c.env.OWNER_EMAIL}>Send it to me now</button></form>
      <iframe class="email-preview" title="Summary email preview" sandbox="" srcdoc={e.html}></iframe>
    </div>,
  );
});

app.post('/admin/summary/send', async (c) => {
  const r = await sendDailySummary(c.env, true);
  const m = r.status === 'queued' ? 'Summary queued. Check the email outbox for its status.' : `Not sent: ${'reason' in r ? r.reason : ''}`;
  return c.redirect(`/admin/summary?msg=${encodeURIComponent(m)}`, 303);
});

// ---------- Trade applications (admin) ----------
app.get('/admin/trade', async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM customers WHERE trade_status != 'none' ORDER BY CASE trade_status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, applied_at DESC LIMIT 200",
  ).all<Customer>();
  const msg = c.req.query('msg');
  return page(
    c,
    'Trade accounts',
    <div class="wrap section">
      <p><a href="/admin/">← Dashboard</a></p>
      <h1>Trade accounts</h1>
      {msg ? <p class="flash ok" role="status">{msg}</p> : null}
      <p class="muted">Check each business number (CRA Business Registry) and licence before approving. Approved accounts see trade prices and can buy trade-only parts.</p>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">Status</th><th scope="col">Company</th><th scope="col">Contact</th><th scope="col">BN / licence</th><th scope="col">Trade · prov.</th><th scope="col">Applied</th><th scope="col">Decide</th></tr></thead>
        <tbody>{results.length ? results.map((cu) => (
          <tr>
            <td><span class={`status-pill tr-${cu.trade_status}`}>{cu.trade_status}</span></td>
            <td><strong>{cu.company}</strong></td>
            <td>{cu.name}<div class="small">{cu.email}</div><div class="small">{cu.phone}</div></td>
            <td>{cu.business_number}<div class="small">{cu.licence ?? '—'}</div></td>
            <td>{TRADE_TYPES[cu.trade_type ?? ''] ?? cu.trade_type} · {cu.province}</td>
            <td>{cu.applied_at}</td>
            <td>
              {cu.trade_status !== 'approved' ? <form method="post" action={`/admin/trade/${cu.id}/approve`}><button class="btn btn-primary" type="submit">Approve</button></form> : null}
              {cu.trade_status === 'pending' ? (
                <form method="post" action={`/admin/trade/${cu.id}/reject`} class="inline-reject">
                  <label class="sr-only" for={`r-${cu.id}`}>Reason</label>
                  <input id={`r-${cu.id}`} name="note" maxlength={200} placeholder="Reason (sent to them)" required />
                  <button class="btn" type="submit">Reject</button>
                </form>
              ) : null}
              {cu.trade_status === 'approved' ? <form method="post" action={`/admin/trade/${cu.id}/revoke`}><label class="check small"><input type="checkbox" name="confirm" value="yes" required /> confirm</label><button class="btn" type="submit">Remove trade access</button></form> : null}
            </td>
          </tr>
        )) : <tr><td colspan={7}>No applications yet</td></tr>}</tbody>
      </table></div>
    </div>,
  );
});

app.post('/admin/trade/:id/:action', async (c) => {
  const id = Number(c.req.param('id'));
  const action = c.req.param('action');
  const cust = Number.isInteger(id) ? await c.env.DB.prepare('SELECT * FROM customers WHERE id = ?1').bind(id).first<Customer>() : null;
  if (!cust) return c.notFound();
  const f = await c.req.parseBody();
  const back = (m: string) => c.redirect(`/admin/trade?msg=${encodeURIComponent(m)}`, 303);
  const site = c.env.SITE_URL.replace(/\/$/, '');
  if (action === 'approve') {
    const r = await c.env.DB.prepare("UPDATE customers SET trade_status = 'approved', trade_note = NULL, decided_at = datetime('now') WHERE id = ?1 AND trade_status != 'approved'").bind(id).run();
    if (r.meta.changes) await emailCustomer(c.env, cust, 'trade_approved', `Your ${c.env.BRAND} trade account is approved`,
      `<h1 style="font-size:20px">Your trade account is approved</h1><p>Sign in at <a href="${site}/account">${site}/account</a> to see trade prices and trade-only parts.</p>`,
      `Your ${c.env.BRAND} trade account is approved. Sign in at ${site}/account to see trade prices.`);
    return back(`${cust.company ?? cust.email} approved.`);
  }
  if (action === 'reject') {
    const note = String(f.note ?? '').trim().slice(0, 200);
    if (!note) return back('Give a reason when rejecting.');
    const r = await c.env.DB.prepare("UPDATE customers SET trade_status = 'rejected', trade_note = ?2, decided_at = datetime('now') WHERE id = ?1 AND trade_status = 'pending'").bind(id, note).run();
    if (r.meta.changes) await emailCustomer(c.env, cust, 'trade_rejected', `About your ${c.env.BRAND} trade application`,
      `<h1 style="font-size:20px">About your trade application</h1><p>We couldn't approve it yet: ${note.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p><p>You can update your details and apply again at <a href="${site}/account">${site}/account</a>.</p>`,
      `We couldn't approve your trade application yet: ${note}\nUpdate your details and apply again at ${site}/account`);
    return back(`${cust.company ?? cust.email} rejected.`);
  }
  if (action === 'revoke') {
    if (f.confirm !== 'yes') return back('Tick confirm to remove trade access.');
    await c.env.DB.prepare("UPDATE customers SET trade_status = 'none', decided_at = datetime('now') WHERE id = ?1").bind(id).run();
    return back(`Trade access removed for ${cust.company ?? cust.email}.`);
  }
  return c.notFound();
});

// ---------- Suppliers (admin) ----------
app.get('/admin/suppliers', async (c) => {
  const [{ results: list }, { results: missing }] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM suppliers ORDER BY name').all<any>(),
    c.env.DB.prepare("SELECT DISTINCT supplier FROM products WHERE supplier IS NOT NULL AND supplier != '' AND supplier != 'SAMPLE' AND supplier NOT IN (SELECT name FROM suppliers) ORDER BY supplier").all<{ supplier: string }>(),
  ]);
  const msg = c.req.query('msg');
  const Form = (props: { s?: any }) => (
    <form method="post" action="/admin/suppliers" class="panel form tight supplier-form">
      {props.s ? <input type="hidden" name="id" value={String(props.s.id)} /> : null}
      <label>Name (exactly as in your product CSV "supplier" column) <input name="name" required maxlength={80} value={props.s?.name ?? ''} /></label>
      <label>Returns / RMA email <input name="returns_email" type="email" maxlength={200} value={props.s?.returns_email ?? ''} /></label>
      <label>Orders email <input name="orders_email" type="email" maxlength={200} value={props.s?.orders_email ?? ''} /></label>
      <label>Phone <input name="phone" maxlength={30} value={props.s?.phone ?? ''} /></label>
      <label>Your account number with them <input name="account_number" maxlength={60} value={props.s?.account_number ?? ''} /></label>
      <label>Their return window (days) <input name="return_window_days" type="number" min="0" max="365" value={String(props.s?.return_window_days ?? 30)} /></label>
      <label class="check"><input type="checkbox" name="auto_order" value="1" checked={!!props.s?.auto_order} /> <span><strong>Send paid orders to them automatically</strong> (emails their part numbers and the customer's address to the Orders email as soon as the customer pays). Only turn on if they accept emailed orders on your account.</span></label>
      <label class="check"><input type="checkbox" name="auto_rma" value="1" checked={props.s ? !!props.s.auto_rma : true} /> Email them automatically for damaged, defective or wrong parts</label>
      <label>Notes <textarea name="notes" rows={2} maxlength={500}>{props.s?.notes ?? ''}</textarea></label>
      <button class="btn btn-primary" type="submit">{props.s ? 'Save' : 'Add supplier'}</button>
    </form>
  );
  return page(
    c,
    'Suppliers',
    <div class="wrap section">
      <p><a href="/admin/">← Dashboard</a></p>
      <h1>Suppliers</h1>
      {msg ? <p class="flash ok" role="status">{msg}</p> : null}
      {missing.length ? <p class="notice">Products use these suppliers that have no contact details yet, so returns can't go to them automatically: <strong>{missing.map((m) => m.supplier).join(', ')}</strong></p> : null}
      <div class="supplier-grid">
        {list.map((s) => <Form s={s} />)}
        <div><h2 class="sub-h" style="margin-top:0">Add a supplier</h2><Form /></div>
      </div>
    </div>,
  );
});

app.post('/admin/suppliers', async (c) => {
  const f = await c.req.parseBody();
  const s = (k: string, n: number) => String(f[k] ?? '').trim().slice(0, n);
  const name = s('name', 80);
  const email = s('returns_email', 200).toLowerCase();
  const oemail = s('orders_email', 200).toLowerCase();
  const isEmail = (e: string) => !e || /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(e);
  if (name.length < 2 || !isEmail(email) || !isEmail(oemail)) return c.redirect(`/admin/suppliers?msg=${encodeURIComponent('Check the name and email addresses.')}`, 303);
  const days = Math.max(0, Math.min(365, Math.floor(Number(f.return_window_days) || 30)));
  const autoOrder = f.auto_order === '1' ? 1 : 0;
  if (autoOrder && !oemail) return c.redirect(`/admin/suppliers?msg=${encodeURIComponent('To send orders automatically, add their Orders email.')}`, 303);
  const vals = [name, email || null, oemail || null, s('phone', 30) || null, s('account_number', 60) || null, days, f.auto_rma === '1' ? 1 : 0, s('notes', 500) || null, autoOrder];
  try {
    if (f.id) await c.env.DB.prepare('UPDATE suppliers SET name=?1, returns_email=?2, orders_email=?3, phone=?4, account_number=?5, return_window_days=?6, auto_rma=?7, notes=?8, auto_order=?9 WHERE id = ?10').bind(...vals, Number(f.id)).run();
    else await c.env.DB.prepare('INSERT INTO suppliers (name, returns_email, orders_email, phone, account_number, return_window_days, auto_rma, notes, auto_order) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)').bind(...vals).run();
  } catch {
    return c.redirect(`/admin/suppliers?msg=${encodeURIComponent(`A supplier named "${name}" already exists.`)}`, 303);
  }
  return c.redirect(`/admin/suppliers?msg=${encodeURIComponent(`${name} saved.`)}`, 303);
});

// ---------- Returns (admin) ----------
app.get('/admin/returns', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT r.*, (SELECT GROUP_CONCAT(sr.supplier || ':' || sr.status, ', ') FROM supplier_rmas sr WHERE sr.return_id = r.id) rmas
     FROM returns r ORDER BY CASE WHEN r.status IN ('refunded','replaced','denied') THEN 1 ELSE 0 END, r.id DESC LIMIT 200`,
  ).all<any>();
  return page(
    c,
    'Returns',
    <div class="wrap section">
      <p><a href="/admin/">← Dashboard</a></p>
      <h1>Returns</h1>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">Return</th><th scope="col">Order</th><th scope="col">Customer</th><th scope="col">Reason</th><th scope="col">Wants</th><th scope="col">Status</th><th scope="col">Suppliers</th><th scope="col">Opened</th></tr></thead>
        <tbody>{results.length ? results.map((r) => (
          <tr><td><a href={`/admin/returns/${r.id}`}>{returnNo(r.id)}</a></td><td>{orderNo(r.order_id)}</td><td>{r.email}</td><td>{REASONS[r.reason]}</td><td>{r.wants}</td>
            <td><span class={`status-pill rt-${r.status}`}>{RETURN_STATUS[r.status] ?? r.status}</span></td><td class="small">{(r.rmas ?? '').replace(/needs_contact/g, 'CONTACT MANUALLY')}</td><td>{String(r.created_at).slice(0, 10)}</td></tr>
        )) : <tr><td colspan={8}>No returns yet</td></tr>}</tbody>
      </table></div>
    </div>,
  );
});

app.get('/admin/returns/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const data = Number.isInteger(id) ? await loadReturn(c.env.DB, id) : null;
  if (!data) return c.notFound();
  const { r, items, photos, rmas, order } = data;
  const itemsValue = items.reduce((a, i) => a + i.price_cents * i.qty, 0);
  const left = (order.total_cents ?? 0) - (order.refunded_cents ?? 0);
  const suggested = Math.min(itemsValue, left);
  const done = ['refunded', 'replaced', 'denied'].includes(r.status);
  const msg = c.req.query('msg');
  const err = c.req.query('err');
  return page(
    c,
    `Return ${returnNo(id)}`,
    <div class="wrap section">
      <p><a href="/admin/returns">← Returns</a></p>
      <div class="order-head"><h1>Return {returnNo(id)}</h1><span class={`status-pill rt-${r.status}`}>{RETURN_STATUS[r.status] ?? r.status}</span></div>
      {msg ? <p class="flash ok" role="status">{msg}</p> : null}
      {err ? <p class="flash bad" role="alert">{err}</p> : null}
      <div class="detail-grid">
        <section class="panel">
          <h2>Request</h2>
          <p><strong>{REASONS[r.reason]}</strong> · wants a <strong>{r.wants}</strong></p>
          <p>{r.email} · <a href={`/admin/orders/${order.id}`}>order {orderNo(order.id)}</a>{order.supplier_ref ? ` · supplier order ${order.supplier_ref}` : ''}</p>
          {r.details ? <p class="ask">“{r.details}”</p> : null}
          <ul>{items.map((i) => <li>{i.qty} × {i.name} ({i.sku}) · {money(i.price_cents)} each · supplier: {i.supplier ?? '—'}</li>)}</ul>
          {photos.length ? <div class="photo-row">{photos.map((p) => <a href={`/return-photo/${p.token}`} target="_blank" rel="noopener"><img src={`/return-photo/${p.token}`} alt="Customer photo" loading="lazy" /></a>)}</div> : <p class="muted">No photos.</p>}
          {r.resolution_note ? <p class="small muted">Note: {r.resolution_note}</p> : null}
        </section>
        <section class="panel">
          <h2>Resolve</h2>
          {done ? <p>Closed: {RETURN_STATUS[r.status]}{r.refund_cents ? ` (${money(r.refund_cents)})` : ''}.</p> : (
            <div class="resolve">
              {r.status === 'requested' && r.reason === 'changed_mind' ? (
                <form method="post" action={`/admin/returns/${id}/approve`} class="form tight">
                  <label>Return instructions for the customer <textarea name="note" rows={2} required maxlength={500}>Please ship the unused part in its original box to the address we'll send you. Return shipping is paid by you.</textarea></label>
                  <button class="btn btn-primary" type="submit">Approve and contact supplier</button>
                </form>
              ) : null}
              <form method="post" action={`/admin/returns/${id}/replaced`} class="form tight">
                <label>Replacement note for the customer <input name="note" maxlength={300} placeholder="e.g. Supplier is shipping a new motor today" /></label>
                <button class="btn btn-dark" type="submit">Replacement sent: email customer</button>
              </form>
              <form method="post" action={`/admin/returns/${id}/refund`} class="form tight">
                <label>Refund amount (CAD), max {money(left)} <input name="amount" required inputmode="decimal" value={(suggested / 100).toFixed(2)} pattern="[0-9]+(\.[0-9]{1,2})?" /></label>
                <label class="check"><input type="checkbox" name="confirm" value="yes" required /> Refund this amount to the customer's card now</label>
                <button class="btn btn-primary" type="submit" disabled={left <= 0}>Refund through Stripe</button>
              </form>
              <form method="post" action={`/admin/returns/${id}/deny`} class="form tight">
                <label>Reason (sent to the customer) <input name="note" required maxlength={300} /></label>
                <button class="btn" type="submit">Deny return</button>
              </form>
            </div>
          )}
        </section>
      </div>
      <h2 class="sub-h">Suppliers</h2>
      {rmas.map((m) => (
        <form method="post" action={`/admin/returns/${id}/rma/${m.id}`} class="panel form tight rma-row">
          <div class="supplier-head"><h3>{m.supplier} <span class={`status-pill rma-${m.status}`}>{m.status === 'needs_contact' ? 'contact manually' : m.status.replace('_', ' ')}</span></h3>
            {m.emailed_at ? <span class="small muted">emailed {m.emailed_at}</span> : null}</div>
          <div class="rma-fields">
            <label>RMA number <input name="rma_number" maxlength={60} value={m.rma_number ?? ''} /></label>
            <label>Credit received (CAD) <input name="credit" inputmode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?" value={m.credit_cents == null ? '' : (m.credit_cents / 100).toFixed(2)} /></label>
            <label>Status
              <select name="status">{['needs_contact', 'emailed', 'rma_received', 'credited', 'refused'].map((s) => <option value={s} selected={m.status === s}>{s.replace('_', ' ')}</option>)}</select>
            </label>
          </div>
          <label>Notes <input name="notes" maxlength={300} value={m.notes ?? ''} /></label>
          <div class="btn-row"><button class="btn btn-dark" type="submit">Save</button></div>
        </form>
      ))}
      {!done ? <form method="post" action={`/admin/returns/${id}/contact`} class="btn-row"><button class="btn" type="submit">Email supplier(s) now</button><span class="small muted">Sends the return request again to every supplier with a returns email.</span></form> : null}
    </div>,
  );
});

app.post('/admin/returns/:id/rma/:rmaId', async (c) => {
  const id = Number(c.req.param('id'));
  const rmaId = Number(c.req.param('rmaId'));
  const f = await c.req.parseBody();
  const status = String(f.status ?? '');
  if (!['needs_contact', 'emailed', 'rma_received', 'credited', 'refused'].includes(status)) return c.redirect(`/admin/returns/${id}?err=Bad+status`, 303);
  const creditRaw = String(f.credit ?? '').trim();
  if (creditRaw && !/^\d+(\.\d{1,2})?$/.test(creditRaw)) return c.redirect(`/admin/returns/${id}?err=${encodeURIComponent('Credit must be a number like 45.00')}`, 303);
  await c.env.DB.prepare('UPDATE supplier_rmas SET rma_number = ?1, credit_cents = ?2, status = ?3, notes = ?4 WHERE id = ?5 AND return_id = ?6')
    .bind(String(f.rma_number ?? '').trim().slice(0, 60) || null, creditRaw ? Math.round(Number(creditRaw) * 100) : null, status, String(f.notes ?? '').trim().slice(0, 300) || null, rmaId, id).run();
  return c.redirect(`/admin/returns/${id}?msg=Supplier+details+saved`, 303);
});

app.post('/admin/returns/:id/:action', async (c) => {
  const id = Number(c.req.param('id'));
  const action = c.req.param('action');
  const data = Number.isInteger(id) ? await loadReturn(c.env.DB, id) : null;
  if (!data) return c.notFound();
  const { r } = data;
  const go = (m: string, bad = false) => c.redirect(`/admin/returns/${id}?${bad ? 'err' : 'msg'}=${encodeURIComponent(m)}`, 303);
  if (['refunded', 'replaced', 'denied'].includes(r.status)) return go('This return is already closed.', true);
  const f = await c.req.parseBody();
  const note = String(f.note ?? '').trim().slice(0, 500);
  if (action === 'contact') {
    const res = await contactSuppliers(c.env, id, true);
    return go(`Emailed ${res.emailed} supplier(s).${res.manual.length ? ` No returns email for: ${res.manual.join(', ')}. Add it in Suppliers or call them.` : ''}`, res.emailed === 0);
  }
  if (action === 'approve') {
    if (!note) return go('Write the return instructions.', true);
    await c.env.DB.prepare("UPDATE returns SET status = 'approved', resolution_note = ?1, updated_at = datetime('now') WHERE id = ?2 AND status = 'requested'").bind(note, id).run();
    await emailCustomerResolution(c.env, r, 'approved', note);
    const res = await contactSuppliers(c.env, id, true);
    return go(`Approved. Customer emailed. Emailed ${res.emailed} supplier(s).${res.manual.length ? ` Contact manually: ${res.manual.join(', ')}` : ''}`);
  }
  if (action === 'replaced') {
    await c.env.DB.prepare("UPDATE returns SET status = 'replaced', resolution_note = ?1, updated_at = datetime('now') WHERE id = ?2").bind(note || null, id).run();
    await emailCustomerResolution(c.env, r, 'replaced', note);
    return go('Marked as replaced. Customer emailed.');
  }
  if (action === 'refund') {
    if (f.confirm !== 'yes') return go('Tick the box to confirm the refund.', true);
    const raw = String(f.amount ?? '').trim();
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) return go('Refund amount must look like 45.00', true);
    const cents = Math.round(Number(raw) * 100);
    try {
      const refundId = await refundOrder(c.env, r.order_id, cents);
      await c.env.DB.prepare("UPDATE returns SET status = 'refunded', refund_cents = ?1, stripe_refund_id = ?2, resolution_note = ?3, updated_at = datetime('now') WHERE id = ?4").bind(cents, refundId, note || null, id).run();
      await emailCustomerResolution(c.env, r, 'refunded', note, cents);
      return go(`Refunded ${money(cents)} through Stripe. Customer emailed.`);
    } catch (e) {
      return go(`Refund not done: ${(e as Error).message}`, true);
    }
  }
  if (action === 'deny') {
    if (!note) return go('Give a reason.', true);
    await c.env.DB.prepare("UPDATE returns SET status = 'denied', resolution_note = ?1, updated_at = datetime('now') WHERE id = ?2").bind(note, id).run();
    await emailCustomerResolution(c.env, r, 'denied', note);
    return go('Denied. Customer emailed.');
  }
  return c.notFound();
});

// ---------- Email outbox ----------
app.get('/admin/emails', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, order_id, kind, to_email, subject, status, error, attempts, created_at, sent_at FROM email_outbox ORDER BY id DESC LIMIT 100').all<any>();
  const configured = Boolean(c.env.RESEND_API_KEY && c.env.EMAIL_FROM);
  return page(
    c,
    'Email outbox',
    <div class="wrap section">
      <p><a href="/admin/">← Dashboard</a></p>
      <h1>Email outbox</h1>
      {configured ? <p class="flash ok">Email sending is set up (from {c.env.EMAIL_FROM}).</p> : <p class="flash bad">Email sending is not set up yet. Emails are saved here and can be sent once RESEND_API_KEY and EMAIL_FROM are added.</p>}
      {!c.env.OWNER_EMAIL ? <p class="notice">Add an OWNER_EMAIL variable in Cloudflare to get a "new order" alert for every paid order.</p> : null}
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th scope="col">Order</th><th scope="col">Email</th><th scope="col">To</th><th scope="col">Status</th><th scope="col">Tries</th><th scope="col">When</th><th scope="col"></th></tr></thead>
          <tbody>
            {results.length ? results.map((e) => (
              <tr>
                <td>{e.order_id ? <a href={`/admin/orders/${e.order_id}`}>{orderNo(e.order_id)}</a> : ''}</td>
                <td>{e.subject}</td>
                <td>{e.to_email}</td>
                <td><span class={`status-pill em-${e.status}`}>{e.status.replace('_', ' ')}</span>{e.error ? <div class="small muted">{e.error}</div> : null}</td>
                <td>{e.attempts}</td>
                <td>{e.sent_at ?? e.created_at}</td>
                <td>{e.status !== 'sent' ? <form method="post" action={`/admin/emails/${e.id}/send`}><button class="btn" type="submit">Send again</button></form> : null}</td>
              </tr>
            )) : <tr><td colspan={7}>No emails yet</td></tr>}
          </tbody>
        </table>
      </div>
    </div>,
  );
});

app.post('/admin/emails/:id/send', async (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isInteger(id)) await sendOutbox(c.env, c.env.DB, id);
  const f = await c.req.parseBody();
  const back = typeof f.back === 'string' && /^\/admin\/orders\/\d+$/.test(f.back) ? f.back : '/admin/emails';
  return c.redirect(back, 303);
});

app.get('/admin', (c) => c.redirect('/admin/', 301));

app.notFound((c) =>
  c.html(
    <Layout brand={c.env.BRAND} title="Not found" cartCount={cartCount(readCart(c))}>
      <div class="wrap section narrow"><div class="card empty"><h1>Page not found</h1><a class="btn btn-primary" href="/">Go to the store</a></div></div>
    </Layout>,
    404,
  ),
);

export default {
  fetch: app.fetch,
  // Emails to orders@ (routed to this Worker in Cloudflare Email Routing): supplier replies with tracking.
  email: (message: ForwardableEmailMessage, env: Env) => emailHandler(message, env),
  // Runs on the schedule in wrangler.jsonc (every morning): emails the owner yesterday's summary.
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(sendDailySummary(env).then((r) => console.log('daily summary', JSON.stringify(r))));
  },
};
