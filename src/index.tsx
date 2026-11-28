import { Hono } from 'hono';
import type { Context } from 'hono';
import { basicAuth } from 'hono/basic-auth';
import { Layout } from './layout';
import { DEPARTMENTS, money, type Env, type Product } from './types';
import { searchProducts, logSearch } from './search';
import { readCart, writeCart, cartCount, clampQty, type Cart } from './cart';
import { stripePost, verifyStripeSignature } from './stripe';
import { ContentPage, PAGES } from './pages';
import { PartIcon, DEPT_TINT, Ui } from './icons';
import { diagnose, readLabel, labelQuery } from './ai';
import { EQUIPMENT, EquipmentArt } from './equipment';

const app = new Hono<{ Bindings: Env }>();

const page = (c: Context<{ Bindings: Env }>, title: string, body: any, opts: { q?: string; description?: string; active?: string } = {}) =>
  c.html(
    <Layout brand={c.env.BRAND} theme={c.env.THEME} title={title} cartCount={cartCount(readCart(c))} q={opts.q} description={opts.description} active={opts.active}>
      {body}
    </Layout>,
  );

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

const ProductCard = ({ p }: { p: Product }) => (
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
          <div class="price">{money(p.price_cents)}</div>
          <div class={p.stock_status === 'in_stock' ? 'stock ok' : 'stock'}><span class="dot" aria-hidden="true"></span>{p.stock_status === 'in_stock' ? 'In stock' : stockLabel(p)}</div>
        </div>
        <form method="post" action="/cart/add">
          <input type="hidden" name="sku" value={p.sku} />
          <button class="btn btn-primary btn-icon" type="submit" disabled={p.stock_status === 'out_of_stock'} aria-label={`Add ${p.name} to cart`}>
            <Ui.cart /> <span>Add</span>
          </button>
        </form>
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
        <SampleNotice />
        <div class="grid grid-4">{featured.map((p) => <ProductCard p={p} />)}</div>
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
            <h2>Contractor pricing and monthly invoicing.</h2>
            <p>Trade account, quick reorder lists and same-day local delivery.</p>
          </div>
          <a class="btn btn-light btn-lg" href="/pages/trade">Open a trade account</a>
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
    { description: 'HVAC, appliance, auto parts and water filters shipped from Canada. Search by part number, model number or specs.' },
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
          <SampleNotice />
          {products.length ? (
            <div class="grid grid-3">{products.map((p) => <ProductCard p={p} />)}</div>
          ) : (
            <div class="empty-box"><h2>No parts match those filters.</h2><p>Clear a filter, or <a href="/request">ask us to find it</a>.</p></div>
          )}
        </div>
      </div>
    </div>,
    { active: key },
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
      <SampleNotice />
      <div class="grid grid-4">{results.map((p) => <ProductCard p={p} />)}</div>
      <div class="empty-box" style="margin-top:28px"><h2>Something else is wrong with your {e.name.toLowerCase()}?</h2><p>Describe the problem and our AI suggests the likely parts.</p><a class="btn btn-primary" href="/find">Open the AI part finder</a></div>
    </div>,
    { active: e.dept },
  );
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
          <SampleNotice />
          <div class="grid grid-3">{results.map((p) => <ProductCard p={p} />)}</div>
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
  return page(
    c,
    p.name,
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
          <div class="price price-lg">{money(p.price_cents)}</div>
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
            <button class="btn btn-primary btn-lg grow" type="submit" disabled={p.stock_status === 'out_of_stock'}><Ui.cart /> Add to cart</button>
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
          {p.fits ? <><h3>Fits</h3><p>{p.fits}</p></> : null}
          <p class="small muted">Always compare the specs printed on your old part before ordering.</p>
        </section>
      </div>

      {related.length ? (
        <section class="section-tight">
          <div class="section-head"><h2>Often bought together</h2></div>
          <div class="grid grid-4">{related.map((r) => <ProductCard p={r} />)}</div>
        </section>
      ) : null}
    </div>,
    { description: `${p.name}${p.mpn ? ` (${p.mpn})` : ''}. ${p.replaces ? `Replaces ${p.replaces}. ` : ''}Ships from Canada.`, active: p.department },
  );
});

// ---------- Cart ----------
async function cartLines(db: D1Database, cart: Cart) {
  const skus = Object.keys(cart);
  if (!skus.length) return [];
  const placeholders = skus.map((_, i) => `?${i + 1}`).join(',');
  const { results } = await db.prepare(`SELECT * FROM products WHERE active = 1 AND sku IN (${placeholders})`).bind(...skus).all<Product>();
  return results.map((p) => ({ p, qty: cart[p.sku], line: p.price_cents * cart[p.sku] }));
}

const shippingFor = (env: Env, subtotal: number) =>
  subtotal >= Number(env.FREE_SHIPPING_MIN_CENTS) ? 0 : Number(env.FLAT_SHIPPING_CENTS);

app.post('/cart/add', async (c) => {
  const form = await c.req.parseBody();
  const sku = String(form.sku ?? '');
  const qty = clampQty(form.qty ?? 1) || 1;
  const exists = await c.env.DB.prepare("SELECT 1 FROM products WHERE sku = ?1 AND active = 1 AND stock_status != 'out_of_stock'").bind(sku).first();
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
  const lines = await cartLines(c.env.DB, readCart(c));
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
                  <span class="muted small">{l.p.sku} · {money(l.p.price_cents)} each</span>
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
  const lines = await cartLines(c.env.DB, readCart(c));
  if (!lines.length) return c.redirect('/cart', 303);
  const subtotal = lines.reduce((a, l) => a + l.line, 0);
  const shipping = shippingFor(c.env, subtotal);
  const customerType = form.customer_type === 'contractor' ? 'contractor' : 'diy';
  const marketingOk = form.marketing_ok === '1' ? 1 : 0;

  const order = await c.env.DB.prepare(
    'INSERT INTO orders (subtotal_cents, shipping_cents, customer_type, marketing_ok) VALUES (?1, ?2, ?3, ?4) RETURNING id',
  )
    .bind(subtotal, shipping, customerType, marketingOk)
    .first<{ id: number }>();
  if (!order) return c.text('Could not create order', 500);
  await c.env.DB.batch(
    lines.map((l) =>
      c.env.DB.prepare('INSERT INTO order_items (order_id, product_id, sku, name, qty, price_cents, supplier) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)').bind(
        order.id, l.p.id, l.p.sku, l.p.name, l.qty, l.p.price_cents, l.p.supplier,
      ),
    ),
  );

  const lineItems: Record<string, unknown> = {};
  lines.forEach((l, i) => {
    lineItems[i] = {
      quantity: l.qty,
      price_data: { currency: 'cad', unit_amount: l.p.price_cents, tax_behavior: 'exclusive', product_data: { name: l.p.name, metadata: { sku: l.p.sku } } },
    };
  });
  const tax = c.env.STRIPE_AUTOMATIC_TAX === 'true';
  const session = await stripePost<{ id: string; url: string }>(c.env.STRIPE_SECRET_KEY, 'checkout/sessions', {
    mode: 'payment',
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
  });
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
        <p>You'll get a confirmation email from our payment processor now, and tracking as soon as your part ships.</p>
        <a class="btn btn-primary" href="/">Back to the store</a>
      </div>
    </div>,
  );
});

// Stripe calls this after payment. The signature check stops anyone faking a "paid" order.
app.post('/webhooks/stripe', async (c) => {
  const secret = c.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return c.text('Webhook not configured', 503);
  const payload = await c.req.text();
  if (!(await verifyStripeSignature(payload, c.req.header('stripe-signature'), secret))) return c.text('Bad signature', 400);
  const event = JSON.parse(payload) as { type: string; data: { object: any } };
  if (event.type === 'checkout.session.completed') {
    const s = event.data.object;
    const addr = s.shipping_details?.address ?? s.customer_details?.address ?? {};
    await c.env.DB.prepare(
      `UPDATE orders SET status = 'paid', email = ?1, customer_name = ?2, province = ?3, city = ?4,
         shipping_cents = ?5, tax_cents = ?6, total_cents = ?7, paid_at = datetime('now')
       WHERE stripe_session_id = ?8 AND status = 'pending'`,
    )
      .bind(
        s.customer_details?.email ?? null,
        s.shipping_details?.name ?? s.customer_details?.name ?? null,
        addr.state ?? null,
        addr.city ?? null,
        s.total_details?.amount_shipping ?? 0,
        s.total_details?.amount_tax ?? 0,
        s.amount_total ?? null,
        s.id,
      )
      .run();
  }
  return c.json({ received: true });
});

// ---------- AI part finder + photo label reader ----------
const AI_LIMIT_PER_HOUR = 12;

async function clientHash(c: Context<{ Bindings: Env }>) {
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  const day = new Date().toISOString().slice(0, 10);
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${ip}|${day}`));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function overAiLimit(c: Context<{ Bindings: Env }>, hash: string) {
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
    { description: 'Describe your HVAC, appliance or auto problem, or upload a photo of the part label, and get the matching replacement parts.' },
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
          {g.products.length ? <div class="grid grid-3">{g.products.map((p) => <ProductCard p={p} />)}</div> : <p class="muted">We don't list this part yet. <a href={`/request?part=${encodeURIComponent(g.category + ' ' + model)}`}>Ask us to find it</a>.</p>}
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
        <section class="dx-group"><h2>Matching parts</h2><div class="grid grid-3">{results.slice(0, 6).map((p) => <ProductCard p={p} />)}</div></section>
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
  return page(c, pg.title, <ContentPage page={pg} brand={c.env.BRAND} />);
});

// ---------- Admin: orders + customer data (password protected) ----------
app.use('/admin/*', async (c, next) => {
  if (!c.env.ADMIN_PASSWORD) return c.text('Admin disabled (set ADMIN_PASSWORD).', 503);
  return basicAuth({ username: 'admin', password: c.env.ADMIN_PASSWORD })(c, next);
});

app.get('/admin/', async (c) => {
  const db = c.env.DB;
  const [orders, topSearches, missed, requests, provinces, sellers] = await Promise.all([
    db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 50').all<any>(),
    db.prepare("SELECT query, COUNT(*) n, MAX(results) r FROM search_log WHERE created_at > datetime('now','-30 days') GROUP BY lower(query) ORDER BY n DESC LIMIT 25").all<any>(),
    db.prepare("SELECT query, COUNT(*) n FROM search_log WHERE results = 0 AND created_at > datetime('now','-30 days') GROUP BY lower(query) ORDER BY n DESC LIMIT 25").all<any>(),
    db.prepare('SELECT * FROM part_requests ORDER BY id DESC LIMIT 25').all<any>(),
    db.prepare("SELECT COALESCE(province,'?') province, COUNT(*) n, SUM(total_cents) t FROM orders WHERE status != 'pending' GROUP BY province ORDER BY t DESC").all<any>(),
    db.prepare("SELECT oi.sku, oi.name, SUM(oi.qty) units, SUM(oi.qty*oi.price_cents) rev FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status != 'pending' GROUP BY oi.sku ORDER BY units DESC LIMIT 25").all<any>(),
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
          <a href={`/admin/orders/${o.id}`}>{o.id}</a>,
          o.created_at,
          o.status,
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
  const o = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?1').bind(id).first<any>();
  if (!o) return c.notFound();
  const { results: items } = await c.env.DB.prepare('SELECT * FROM order_items WHERE order_id = ?1').bind(id).all<any>();
  return page(
    c,
    `Order ${id}`,
    <div class="wrap section narrow">
      <p><a href="/admin/">← Dashboard</a></p>
      <h1>Order #{id}</h1>
      <div class="card">
        <p><strong>Status:</strong> {o.status} · <strong>Customer:</strong> {o.customer_name} ({o.email}) · {o.city}, {o.province}</p>
        <p><strong>Subtotal</strong> {money(o.subtotal_cents)} · <strong>Shipping</strong> {money(o.shipping_cents)} · <strong>Tax</strong> {money(o.tax_cents)} · <strong>Total</strong> {o.total_cents != null ? money(o.total_cents) : '-'}</p>
        <h2 class="h3">Order these from the supplier (ship to the customer, blind)</h2>
        <ul>{items.map((i) => <li>{i.qty} × {i.name} ({i.sku}) · supplier: {i.supplier ?? '-'}</li>)}</ul>
        <form method="post" action={`/admin/orders/${id}`} class="form">
          <label>Status
            <select name="status">
              {['pending', 'paid', 'ordered_from_supplier', 'shipped', 'cancelled'].map((s) => <option value={s} selected={s === o.status}>{s}</option>)}
            </select>
          </label>
          <label>Tracking number <input name="tracking" value={o.tracking ?? ''} maxlength={120} /></label>
          <button class="btn btn-primary" type="submit">Save</button>
        </form>
      </div>
    </div>,
  );
});

app.post('/admin/orders/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  const status = String(f.status ?? '');
  if (!['pending', 'paid', 'ordered_from_supplier', 'shipped', 'cancelled'].includes(status)) return c.text('Bad status', 400);
  await c.env.DB.prepare('UPDATE orders SET status = ?1, tracking = ?2 WHERE id = ?3').bind(status, String(f.tracking ?? '').slice(0, 120) || null, id).run();
  return c.redirect(`/admin/orders/${id}`, 303);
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

export default app;
