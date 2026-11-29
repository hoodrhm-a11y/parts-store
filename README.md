# KPX Supply parts store

Canadian online parts store: HVAC, appliance, auto and water filters.
Runs on Cloudflare Workers + D1, checkout with Stripe (CAD, Canada-only shipping).

## What it does
- Smart search by part number, OEM number, model or specs (typos and partial numbers OK)
- Departments, product pages with specs / replaces / fits, OEM vs compatible labels
- Cart with free shipping over $99, flat rate below
- Stripe Checkout, optional Stripe Tax for GST/HST/PST/QST
- Signed Stripe webhook marks orders paid (fake "paid" calls are rejected)
- "Can't find your part?" request form
- Admin dashboard at `/admin/`: best sellers, searches with no results, top searches,
  sales by province, part requests, orders (update status + tracking)

The catalog in `db/seed.sql` is SAMPLE data (`is_sample = 1`), clearly labelled on the site.
Replace it with your suppliers' feeds before launch.

## Run locally
```bash
npm install
printf 'ADMIN_PASSWORD=change-me\n' > .dev.vars   # add STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET to test checkout
npm run db:local
npm run dev        # http://localhost:8787
```

## Deploy to Cloudflare
```bash
npx wrangler d1 create parts-store            # paste the database_id into wrangler.jsonc
npm run db:remote
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npm run deploy
```
Then set `SITE_URL` in `wrangler.jsonc` to the live address, and in Stripe add a webhook
endpoint `https://<your-site>/webhooks/stripe` for the event `checkout.session.completed`.
Turn on Stripe Tax and set `STRIPE_AUTOMATIC_TAX` to `"true"` once your GST/HST
registration is entered in Stripe.

## Change the brand
Edit `BRAND` in `wrangler.jsonc`. Fill in the `[PLACEHOLDERS]` in `src/pages.tsx` and `src/layout.tsx`.

## Orders: what happens after a customer pays
1. Stripe confirms payment, and the order becomes **Paid** with the customer's shipping address.
2. Emails go out (once each, even if Stripe repeats the message):
   - **You**: "New paid order" alert (needs `OWNER_EMAIL`)
   - **Customer**: "We got your order"
3. In `/admin/`, **Needs action** lists paid orders. Open one:
   - **Copy order** for each supplier (parts, customer address, "blind ship" note), place it with the supplier
   - Click **I've ordered it from the supplier**
4. When the supplier sends tracking: choose the carrier, enter the number, **Mark shipped**
   (the customer gets a "your order shipped" email with a tracking link)
5. **Mark delivered** (customer gets a delivered email). Cancelling needs a confirm tick
   and sends a cancellation email; refund the payment in Stripe.

Orders can only move forward (paid → ordered → shipped → delivered).
Every email is saved in `/admin/emails`; failed ones can be sent again.

### Turning on email sending (Resend)
1. Create a free account at resend.com and verify your domain (needs your own domain).
2. In Cloudflare → parts-store → Settings → Variables and Secrets add:
   - Secret `RESEND_API_KEY`
   - Variable `EMAIL_FROM`, e.g. `KPX Supply <orders@kpxsupply.ca>`
   - Variable `OWNER_EMAIL` (where new-order alerts go)
   - Variable `SUPPORT_EMAIL` (customers' replies go here)
Until then, emails are kept in the outbox as "not configured" and can be sent later.

## Products: CSV import / export (`/admin/products`)
1. Download the template (or export your current catalog), fill it in Excel or Google Sheets, save as CSV.
2. Upload: you get a **preview** first (new / updated / rows with problems / low-margin rows). Nothing changes yet.
3. Confirm. Rows with problems are only skipped if you tick the box; fix them and upload again.
- Same `sku` = update, new `sku` = new product. Max 5,000 rows / 3 MB per file.
- `cost` is your supplier cost (private); it powers profit in the daily summary.
- `specs` format: `HP=1/4; Voltage=208-230V; RPM=1075`
- Imported products are real (not samples). "Hide sample products" removes the demo catalog from the site.

## Daily summary email
Every morning (11:30 UTC = 6:30 am Toronto in winter, 7:30 am in summer) the owner gets yesterday's
orders, sales, profit on parts, orders waiting, late supplier orders, part requests and searches with
no results. Preview it and "Send it to me now" at `/admin/summary`. Needs `OWNER_EMAIL` and email sending set up.

## SEO (built in)
- Every real product has its own page with the part number in the title, a meta description,
  canonical URL, social preview tags and Google Product structured data (price CAD, stock, brand, MPN).
- **Replacement pages**: every OEM number in a product's `replaces` column gets `/replacement/<NUMBER>`
  listing the parts that replace it (only created when at least one real product matches).
- `/sitemap.xml` lists home, departments, categories, equipment, info pages, real products and
  replacement pages (splits into `/sitemap-N.xml` above 10,000 URLs). Submit it in Google Search Console.
- `/robots.txt` keeps admin, cart, checkout, search, request and order pages out of Google.
- Demo/sample products, search results, filtered/sorted views and form results are `noindex`.
- `/feeds/google-shopping.xml`: Google Merchant Center feed (real, active products **with a photo**).
  Add it in Merchant Center → Products → Feeds as a scheduled fetch.

## Accounts and trade pricing
- **Sign in** at `/account` with an email link (no password). Links work once and expire in 20 minutes;
  max 5 per email per hour. Sessions last 30 days (HttpOnly cookie, only a hash is stored).
  Needs email sending set up (Resend), otherwise sign-in shows "not set up yet".
- Customers see their orders with tracking links.
- **Trade application**: company, CRA business number, licence, phone, trade, province.
  You get an email; approve or reject (with a reason) at `/admin/trade`. The customer is emailed.
- **Approved trade accounts** see `trade_price` instead of `price` everywhere and are charged it at
  checkout (prices are always recalculated on the server). Trade orders are marked in the admin.
- **Trade-only parts** (`trade_only = yes`, e.g. refrigerant, gas valves) can only be bought by approved
  trade accounts and are left out of the Google Shopping feed.
- CSV columns: `trade_price` (must be below price and not below cost), `trade_only` (yes/no).

## Returns (automatic supplier contact)
- Customers sign in → My account → **Report a problem / return** on shipped or delivered orders
  (within 30 days of shipping). They pick parts + quantities, the reason, add up to 3 photos
  (JPG/PNG/WebP, checked by content, shrunk in the browser) and choose replacement or refund.
- **Damaged, defective or wrong part**: photos required; the site **immediately emails the exact
  supplier** of each part (from `/admin/suppliers`: returns email, your account #) with their order #,
  part numbers, photos (private links), customer address for a blind replacement, and asks for an RMA.
  Each supplier only sees its own parts. Set `AUTO_SUPPLIER_RMA=false` to turn this off.
- **Changed mind**: waits for your approval, then the supplier is contacted.
- Suppliers without a returns email are flagged **contact manually** (admin, owner email, daily summary).
- `/admin/returns/<id>`: record RMA number + supplier credit, mark replacement sent, **refund through
  Stripe** (needs confirmation, never more than paid minus earlier refunds), or deny with a reason.
  The customer is emailed at each step and sees the status in My account.

## Automatic supplier orders and tracking
**When a customer pays**, each supplier on the order gets its own purchase order by email, straight away:
their part numbers only, the customer's ship-to address, your account #, "blind ship", and **no prices**.
- Turn it on per supplier at `/admin/suppliers`: fill in **Orders email** and tick **Send paid orders to them
  automatically**. Off by default. Suppliers that are off stay in **Needs action** with a one-click
  "Email this order to … now" button.
- When every supplier on an order has been emailed, the order moves to **Ordered from supplier** by itself.
- Each supplier is emailed once per order (Stripe retries and double clicks don't resend).

**Getting tracking back (two easy ways for the supplier):**
1. **Buttons in the PO email**: "Confirm order" / "Add tracking number" open a private page (no login) where they
   confirm, pick the carrier and paste the tracking, or report a problem (out of stock, price change).
2. **Just reply** to the PO email with the tracking number. Setup (once): Cloudflare → Email Routing →
   kpxsupply.ca → Routing rules → **Create address** `orders` → action **Send to a Worker** → `parts-store`.
   The store reads the reply (order # + tracking + carrier) and checks it really came from that order's supplier.
   Every reply is also forwarded to `OWNER_EMAIL`, so nothing is lost.

Either way the order is marked **Shipped** and the customer gets the tracking email at once. A second supplier's
box on the same order sends "Another package has shipped". Replies without tracking, from unknown senders, or for
the wrong order are listed on the dashboard as **Needs you** and in the daily summary.

## Admin sign-in
**Email + password:** `/admin/login` with `OWNER_EMAIL` (or an `ADMIN_EMAILS` address) and `ADMIN_PASSWORD`; 8 wrong tries per hour per visitor, then locked for an hour.
Or sign in at `/account` with the `OWNER_EMAIL` address (or any address in `ADMIN_EMAILS`, comma-separated): the email
link takes you straight to `/admin/` and you stay signed in for 30 days. `ADMIN_PASSWORD` still works as a backup
(browser popup) when sent explicitly.
