import { DEPARTMENTS, type Env, type Product } from './types';

export const abs = (env: Env, path: string) => `${env.SITE_URL.replace(/\/$/, '')}${path}`;

/** JSON-LD that can't break out of its <script> tag. */
export const jsonLd = (data: unknown) => JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

const xml = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

// ---------- OEM numbers ("replaces") ----------
/** Part numbers inside a "replaces" text: words with a digit, 4+ chars, e.g. "Carrier P291-4554RS, Fasco 3228" -> [P291-4554RS, 3228]. */
export function oemNumbers(replaces: string | null | undefined): string[] {
  if (!replaces) return [];
  const out = new Set<string>();
  for (const w of replaces.split(/[\s,;/()]+/)) {
    const t = w.toUpperCase().replace(/[^A-Z0-9-]/g, '').replace(/^-+|-+$/g, '');
    if (t.length >= 4 && t.length <= 40 && /\d/.test(t)) out.add(t);
  }
  return [...out];
}

export async function productsReplacing(db: D1Database, oem: string): Promise<Product[]> {
  const { results } = await db
    .prepare("SELECT * FROM products WHERE active = 1 AND is_sample = 0 AND replaces LIKE ?1 ORDER BY oem DESC, price_cents LIMIT 60")
    .bind(`%${oem}%`)
    .all<Product>();
  return results.filter((p) => oemNumbers(p.replaces).includes(oem)); // exact number, not a longer one containing it
}

// ---------- Structured data ----------
const AVAIL: Record<string, string> = {
  in_stock: 'https://schema.org/InStock',
  backorder: 'https://schema.org/BackOrder',
  out_of_stock: 'https://schema.org/OutOfStock',
};

export function productSchema(env: Env, p: Product, specs: Record<string, string>) {
  const url = abs(env, `/p/${p.slug}`);
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.name,
    sku: p.sku,
    ...(p.mpn ? { mpn: p.mpn } : {}),
    ...(p.brand && p.brand !== 'Compatible' ? { brand: { '@type': 'Brand', name: p.brand } } : {}),
    ...(p.image_url ? { image: [p.image_url] } : {}),
    description: p.description ?? p.name,
    category: p.category,
    url,
    ...(Object.keys(specs).length
      ? { additionalProperty: Object.entries(specs).map(([name, value]) => ({ '@type': 'PropertyValue', name, value })) }
      : {}),
    offers: {
      '@type': 'Offer',
      url,
      priceCurrency: 'CAD',
      price: (p.price_cents / 100).toFixed(2),
      availability: AVAIL[p.stock_status] ?? AVAIL.in_stock,
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@type': 'Organization', name: env.BRAND },
    },
  };
}

export function breadcrumbSchema(env: Env, items: [string, string][]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: abs(env, path) })),
  };
}

export function siteSchema(env: Env) {
  return [
    { '@context': 'https://schema.org', '@type': 'Organization', name: env.BRAND, url: abs(env, '/') },
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: env.BRAND,
      url: abs(env, '/'),
      potentialAction: { '@type': 'SearchAction', target: `${abs(env, '/search')}?q={search_term_string}`, 'query-input': 'required name=search_term_string' },
    },
  ];
}

// ---------- Sitemap ----------
const SITEMAP_CHUNK = 10000;

export async function sitemapUrls(env: Env, equipmentSlugs: string[], pageSlugs: string[]) {
  const db = env.DB;
  const [{ results: products }, { results: cats }, { results: reps }] = await Promise.all([
    db.prepare('SELECT slug, updated_at, created_at FROM products WHERE active = 1 AND is_sample = 0 ORDER BY id').all<any>(),
    db.prepare('SELECT DISTINCT department, category FROM products WHERE active = 1 AND is_sample = 0').all<any>(),
    db.prepare("SELECT replaces FROM products WHERE active = 1 AND is_sample = 0 AND replaces IS NOT NULL AND replaces != ''").all<any>(),
  ]);
  const urls: { loc: string; lastmod?: string }[] = [{ loc: abs(env, '/') }, { loc: abs(env, '/find') }];
  for (const k of Object.keys(DEPARTMENTS)) urls.push({ loc: abs(env, `/d/${k}`) });
  for (const c of cats) urls.push({ loc: abs(env, `/d/${c.department}?cat=${encodeURIComponent(c.category)}`) });
  for (const s of equipmentSlugs) urls.push({ loc: abs(env, `/e/${s}`) });
  for (const s of pageSlugs) urls.push({ loc: abs(env, `/pages/${s}`) });
  for (const p of products) urls.push({ loc: abs(env, `/p/${p.slug}`), lastmod: String(p.updated_at ?? p.created_at ?? '').slice(0, 10) || undefined });
  const oems = new Set<string>();
  for (const r of reps) oemNumbers(r.replaces).forEach((o) => oems.add(o));
  for (const o of [...oems].sort()) urls.push({ loc: abs(env, `/replacement/${encodeURIComponent(o)}`) });
  return urls;
}

export function sitemapXml(urls: { loc: string; lastmod?: string }[]) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${xml(u.loc)}</loc>${u.lastmod && /^\d{4}-\d{2}-\d{2}$/.test(u.lastmod) ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`)
    .join('\n')}\n</urlset>\n`;
}

export function sitemapIndexXml(env: Env, parts: number) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${Array.from({ length: parts }, (_, i) => `  <sitemap><loc>${xml(abs(env, `/sitemap-${i + 1}.xml`))}</loc></sitemap>`).join('\n')}\n</sitemapindex>\n`;
}

export { SITEMAP_CHUNK };

export function robotsTxt(env: Env) {
  return [
    'User-agent: *',
    'Disallow: /admin/',
    'Disallow: /cart',
    'Disallow: /checkout',
    'Disallow: /search',
    'Disallow: /order/',
    'Disallow: /webhooks/',
    'Disallow: /supplier/',
    'Disallow: /request',
    '',
    `Sitemap: ${abs(env, '/sitemap.xml')}`,
    '',
  ].join('\n');
}

// ---------- Google Merchant Center feed ----------
export async function merchantFeed(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM products WHERE active = 1 AND is_sample = 0 AND trade_only = 0 AND image_url IS NOT NULL AND image_url != '' ORDER BY id",
  ).all<Product>();
  const freeMin = Number(env.FREE_SHIPPING_MIN_CENTS);
  const flat = (Number(env.FLAT_SHIPPING_CENTS) / 100).toFixed(2);
  const avail: Record<string, string> = { in_stock: 'in_stock', backorder: 'backorder', out_of_stock: 'out_of_stock' };
  const items = results.map((p) => {
    let specs = '';
    try {
      specs = Object.entries(JSON.parse(p.specs || '{}')).map(([k, v]) => `${k}: ${v}`).join(', ');
    } catch {}
    const desc = [p.description ?? p.name, p.replaces ? `Replaces ${p.replaces}.` : '', specs].filter(Boolean).join(' ').slice(0, 4900);
    const hasBrand = p.brand && p.brand !== 'Compatible';
    return `    <item>
      <g:id>${xml(p.sku)}</g:id>
      <g:title>${xml(`${p.mpn ? `${p.mpn} ` : ''}${p.name}`.slice(0, 150))}</g:title>
      <g:description>${xml(desc)}</g:description>
      <g:link>${xml(abs(env, `/p/${p.slug}`))}</g:link>
      <g:image_link>${xml(p.image_url)}</g:image_link>
      <g:availability>${avail[p.stock_status] ?? 'in_stock'}</g:availability>
      <g:price>${(p.price_cents / 100).toFixed(2)} CAD</g:price>
      <g:condition>new</g:condition>
${hasBrand ? `      <g:brand>${xml(p.brand)}</g:brand>\n` : ''}${p.mpn ? `      <g:mpn>${xml(p.mpn)}</g:mpn>\n` : ''}${!hasBrand || !p.mpn ? '      <g:identifier_exists>no</g:identifier_exists>\n' : ''}      <g:product_type>${xml(`${DEPARTMENTS[p.department]?.name ?? p.department} > ${p.category}`)}</g:product_type>
      <g:shipping><g:country>CA</g:country><g:price>${p.price_cents >= freeMin ? '0.00' : flat} CAD</g:price></g:shipping>
    </item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>${xml(env.BRAND)}</title>
    <link>${xml(abs(env, '/'))}</link>
    <description>${xml(`${env.BRAND} parts shipped from Canada`)}</description>
${items.join('\n')}
  </channel>
</rss>
`;
}
