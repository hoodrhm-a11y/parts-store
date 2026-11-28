# Parts store (placeholder brand: PartsNorth)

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
