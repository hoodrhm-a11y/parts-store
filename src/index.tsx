import { Hono } from 'hono';
import type { Context } from 'hono';
import { basicAuth } from 'hono/basic-auth';
import { Layout } from './layout';
import { DEPARTMENTS, money, type Env, type Product } from './types';
import { searchProducts, logSearch } from './search';
import { readCart, writeCart, cartCount, clampQty, type Cart } from './cart';
import { stripePost, verifyStripeSignature } from './stripe';
import { ContentPage, PAGES } from './pages';

const app = new Hono<{ Bindings: Env }>();

const page = (c: Context<{ Bindings: Env }>, title: string, body: any, opts: { q?: string; description?: string } = {}) =>
  c.html(
    <Layout brand={c.env.BRAND} title={title} cartCount={cartCount(readCart(c))} q={opts.q} description={opts.description}>
      {body}
    </Layout>,
  );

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
  <article class="card product-card">
    <a href={`/p/${p.slug}`} class="product-img" aria-hidden="true" tabindex={-1}>
      {p.image_url ? <img src={p.image_url} alt="" loading="lazy" /> : <span>Photo from supplier feed</span>}
    </a>
    <div class="product-body">
      <span class={p.oem ? 'tag tag-oem' : 'tag tag-compat'}>{p.oem ? 'Genuine OEM' : 'Compatible'}</span>
      <h3><a href={`/p/${p.slug}`}>{p.name}</a></h3>
      <p class="muted small">{p.brand} {p.mpn ? `· ${p.mpn}` : ''}</p>
      {p.replaces ? <p class="muted small">Replaces: {p.replaces}</p> : null}
      <div class="product-foot">
        <div>
          <div class="price">{money(p.price_cents)}</div>
          <div class={p.stock_status === 'in_stock' ? 'stock ok' : 'stock'}>{stockLabel(p)}</div>
        </div>
        <form method="post" action="/cart/add">
          <input type="hidden" name="sku" value={p.sku} />
          <button class="btn btn-primary" type="submit" disabled={p.stock_status === 'out_of_stock'}>Add to cart</button>
        </form>
      </div>
    </div>
  </article>
);

const SampleNotice = () => (
  <div class="notice" role="note">
    Demo catalog: products and prices are samples for testing. They will be replaced by supplier feeds before launch.
  </div>
);

// ---------- Home ----------
app.get('/', async (c) => {
  const { results: featured } = await c.env.DB.prepare(
    "SELECT * FROM products WHERE active = 1 AND department = 'hvac' ORDER BY id LIMIT 4",
  ).all<Product>();
  return page(
    c,
    'Parts shipped from Canada',
    <>
      <section class="hero">
        <div class="wrap">
          <p class="eyebrow">Canadian parts supply</p>
          <h1>Find the right part in seconds.</h1>
          <p class="lead">Search by part number, your equipment's model number, or the specs printed on the old part.</p>
          <form class="hero-search" action="/search" method="get" role="search">
            <label for="q" class="sr-only">Search parts</label>
            <input id="q" name="q" type="search" required placeholder="e.g. 3203HS, P291-4554RS, 45+5 capacitor, 1/4 hp condenser motor" />
            <select name="d" aria-label="Department">
              <option value="">All departments</option>
              {Object.entries(DEPARTMENTS).map(([k, d]) => <option value={k}>{d.name}</option>)}
            </select>
            <button class="btn btn-primary btn-lg" type="submit">Find part</button>
          </form>
          <p class="hint">Typos and partial numbers are fine: "P291 4554" finds P291-4554RS.</p>
        </div>
      </section>
      <section class="promise">
        <div class="wrap promise-grid">
          <div><strong>Ships from Canada</strong><span>No duty, brokerage or border surprises.</span></div>
          <div><strong>Fit guarantee</strong><span>Wrong part? We swap it.</span></div>
          <div><strong>Free shipping over $99</strong><span>Flat rate below that.</span></div>
          <div><strong>Real help</strong><span>Can't find it? Send us the part number.</span></div>
        </div>
      </section>
      <section class="wrap section">
        <h2>Shop by department</h2>
        <div class="grid grid-4">
          {Object.entries(DEPARTMENTS).map(([k, d]) => (
            <a class="card dept-card" href={`/d/${k}`}>
              <span class="dept-code" aria-hidden="true">{d.code}</span>
              <span class="dept-name">{d.name}</span>
              <span class="muted">{d.blurb}</span>
            </a>
          ))}
        </div>
      </section>
      <section class="wrap section">
        <h2>Popular HVAC parts</h2>
        <SampleNotice />
        <div class="grid grid-4">{featured.map((p) => <ProductCard p={p} />)}</div>
      </section>
      <section class="band">
        <div class="wrap band-inner">
          <div>
            <h2>Contractor? Open a trade account.</h2>
            <p>Trade pricing, monthly invoicing and quick reorders.</p>
          </div>
          <a class="btn btn-light" href="/pages/trade">Apply for a trade account</a>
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
  const { results: products } = await (cat
    ? c.env.DB.prepare('SELECT * FROM products WHERE active = 1 AND department = ?1 AND category = ?2 ORDER BY name').bind(key, cat)
    : c.env.DB.prepare('SELECT * FROM products WHERE active = 1 AND department = ?1 ORDER BY category, name').bind(key)
  ).all<Product>();
  return page(
    c,
    dept.name,
    <div class="wrap section">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> / {dept.name}</nav>
      <h1>{dept.name}</h1>
      <p class="muted">{dept.blurb}</p>
      <div class="layout-side">
        <aside class="side" aria-label="Categories">
          <h2 class="side-title">Categories</h2>
          <a href={`/d/${key}`} class={!cat ? 'active' : ''}>All</a>
          {cats.map((x) => (
            <a href={`/d/${key}?cat=${encodeURIComponent(x.category)}`} class={cat === x.category ? 'active' : ''}>
              {x.category} <span class="muted">({x.n})</span>
            </a>
          ))}
        </aside>
        <div class="side-main">
          <SampleNotice />
          <div class="grid grid-3">{products.map((p) => <ProductCard p={p} />)}</div>
        </div>
      </div>
    </div>,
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
  return page(
    c,
    p.name,
    <div class="wrap section">
      <nav class="crumbs" aria-label="Breadcrumb">
        <a href="/">Home</a> / <a href={`/d/${p.department}`}>{dept?.name}</a> / {p.category}
      </nav>
      {p.is_sample ? <SampleNotice /> : null}
      <div class="product-page">
        <div class="product-hero-img">{p.image_url ? <img src={p.image_url} alt={p.name} /> : <span>Photo from supplier feed</span>}</div>
        <div>
          <span class={p.oem ? 'tag tag-oem' : 'tag tag-compat'}>{p.oem ? 'Genuine OEM' : 'Compatible replacement'}</span>
          <h1 class="product-title">{p.name}</h1>
          <p class="muted">{p.brand} {p.mpn ? `· Part # ${p.mpn}` : ''} · SKU {p.sku}</p>
          <div class="price price-lg">{money(p.price_cents)}</div>
          <p class={p.stock_status === 'in_stock' ? 'stock ok' : 'stock'}>{stockLabel(p)}</p>
          <form method="post" action="/cart/add" class="buy-row">
            <input type="hidden" name="sku" value={p.sku} />
            <label for="qty" class="sr-only">Quantity</label>
            <input id="qty" name="qty" type="number" min="1" max="20" value="1" class="qty" />
            <button class="btn btn-primary btn-lg" type="submit" disabled={p.stock_status === 'out_of_stock'}>Add to cart</button>
          </form>
          <p class="small muted">Free shipping on orders over $99 · Ships from Canada · Fit guarantee</p>
          <h2 class="h3">Specs</h2>
          <table class="specs">
            <tbody>
              {Object.entries(specs).map(([k, v]) => (
                <tr><th scope="row">{k}</th><td>{v}</td></tr>
              ))}
            </tbody>
          </table>
          {p.replaces ? (<><h2 class="h3">Replaces</h2><p>{p.replaces}</p></>) : null}
          {p.fits ? (<><h2 class="h3">Fits</h2><p>{p.fits}</p></>) : null}
          {p.description ? (<><h2 class="h3">Details</h2><p>{p.description}</p></>) : null}
        </div>
      </div>
    </div>,
    { description: `${p.name}${p.mpn ? ` (${p.mpn})` : ''}. ${p.replaces ? `Replaces ${p.replaces}. ` : ''}Ships from Canada.` },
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
            {toFree > 0 ? <p class="small muted">Add {money(toFree)} more for free shipping.</p> : null}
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
