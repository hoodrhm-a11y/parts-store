export type Env = {
  DB: D1Database;
  AI: Ai;
  AI_TEXT_MODEL?: string;
  AI_VISION_MODEL?: string;
  AI_MOCK?: string;
  ASSETS: Fetcher;
  BRAND: string;
  THEME?: string;
  SITE_URL: string;
  FREE_SHIPPING_MIN_CENTS: string;
  FLAT_SHIPPING_CENTS: string;
  STRIPE_AUTOMATIC_TAX: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_API_BASE?: string; // tests only: point Stripe calls at a fake server
  STRIPE_WEBHOOK_SECRET?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_EMAILS?: string; // comma-separated; signed-in users with these emails get admin (defaults to OWNER_EMAIL)
  AUTO_SUPPLIER_RMA?: string; // 'false' turns off automatic supplier return emails
  RESEND_API_KEY?: string;
  RESEND_API_URL?: string;
  EMAIL_FROM?: string;
  OWNER_EMAIL?: string;
  SUPPORT_EMAIL?: string;
};

export type Product = {
  id: number;
  sku: string;
  slug: string;
  department: string;
  category: string;
  name: string;
  brand: string | null;
  mpn: string | null;
  replaces: string | null;
  fits: string | null;
  specs: string;
  description: string | null;
  oem: number;
  price_cents: number;
  stock_status: string;
  ship_days: string;
  supplier: string | null;
  image_url: string | null;
  is_sample: number;
  cost_cents?: number | null;
  trade_price_cents?: number | null;
  trade_only?: number;
};

export const DEPARTMENTS: Record<string, { name: string; code: string; blurb: string }> = {
  hvac: { name: 'HVAC & Heat Pump', code: 'HV', blurb: 'Motors, capacitors, contactors, boards, valves and cold-climate accessories.' },
  appliance: { name: 'Appliance', code: 'AP', blurb: 'Washer, dryer, fridge and oven parts, searchable by model number.' },
  auto: { name: 'Auto', code: 'AU', blurb: 'Parts by vehicle, shipped from Canadian warehouses.' },
  water: { name: 'Water Filters', code: 'WF', blurb: 'Fridge, under-sink and whole-house cartridges.' },
};

export const money = (cents: number) =>
  '$' + (cents / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
