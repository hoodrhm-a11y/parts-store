// "Shop by equipment": original line illustrations (two-tone, theme-coloured).
type Eq = { name: string; dept: string; categories: string[]; draw: () => any };

const F = 'var(--eq-fill)';

export const EQUIPMENT: Record<string, Eq> = {
  'air-conditioner': {
    name: 'Central AC', dept: 'hvac',
    categories: ['Condenser fan motor', 'Run capacitor', 'Contactor', 'Hard start kit'],
    draw: () => (<><rect x="14" y="22" width="68" height="58" rx="6" fill={F} /><circle cx="48" cy="48" r="18" /><path d="M48 30v36M30 48h36M35 35l26 26M61 35 35 61" /><circle cx="48" cy="48" r="4" fill="currentColor" /><path d="M14 72h68" /></>),
  },
  furnace: {
    name: 'Furnace', dept: 'hvac',
    categories: ['Blower motor', 'Transformer', 'Thermostat', 'Condensate pump'],
    draw: () => (<><rect x="24" y="10" width="48" height="76" rx="5" fill={F} /><path d="M24 40h48M24 62h48" /><rect x="34" y="18" width="28" height="14" rx="2" /><path d="M40 52c0-6 8-6 8-12 0 6 8 6 8 12a8 8 0 0 1-16 0z" fill="currentColor" stroke="none" /><path d="M34 72h28M34 78h28" /></>),
  },
  'heat-pump': {
    name: 'Heat Pump & Mini-Split', dept: 'hvac',
    categories: ['Defrost control board', 'Reversing valve coil', 'Heat pump stand', 'Run capacitor'],
    draw: () => (<><rect x="10" y="14" width="76" height="22" rx="8" fill={F} /><path d="M18 30h60M22 44l-4 8M34 44v8M46 44v8M58 44v8M70 44l4 8" /><rect x="18" y="58" width="60" height="28" rx="4" fill={F} /><circle cx="38" cy="72" r="9" /><path d="M58 64h12M58 72h12M58 80h12" /></>),
  },
  thermostat: {
    name: 'Thermostat', dept: 'hvac',
    categories: ['Thermostat', 'Transformer'],
    draw: () => (<><rect x="18" y="14" width="60" height="68" rx="14" fill={F} /><circle cx="48" cy="44" r="18" /><path d="M48 44l8-8" /><circle cx="48" cy="44" r="3" fill="currentColor" /><path d="M36 70h24" /></>),
  },
  refrigerator: {
    name: 'Refrigerator', dept: 'appliance',
    categories: ['Fridge defrost thermostat', 'Fridge water filter'],
    draw: () => (<><rect x="22" y="8" width="52" height="80" rx="5" fill={F} /><path d="M48 8v80M22 34h26" /><path d="M42 18v8M54 18v20" /><rect x="28" y="40" width="12" height="16" rx="2" fill="currentColor" stroke="none" opacity=".35" /></>),
  },
  washer: {
    name: 'Washer', dept: 'appliance',
    categories: ['Washer drain pump'],
    draw: () => (<><rect x="16" y="10" width="64" height="76" rx="6" fill={F} /><path d="M16 26h64" /><circle cx="28" cy="18" r="3" /><circle cx="38" cy="18" r="3" /><rect x="58" y="15" width="14" height="6" rx="1" /><circle cx="48" cy="56" r="20" fill="#fff" /><circle cx="48" cy="56" r="13" /></>),
  },
  dryer: {
    name: 'Dryer', dept: 'appliance',
    categories: ['Dryer heating element', 'Dryer thermal fuse'],
    draw: () => (<><rect x="16" y="10" width="64" height="76" rx="6" fill={F} /><path d="M16 26h64" /><circle cx="64" cy="18" r="4" /><path d="M24 18h20" /><circle cx="48" cy="56" r="20" fill="#fff" /><path d="M40 52c4-4 12 4 16 0M40 60c4-4 12 4 16 0" /></>),
  },
  range: {
    name: 'Range & Oven', dept: 'appliance',
    categories: ['Oven bake element'],
    draw: () => (<><rect x="16" y="10" width="64" height="76" rx="6" fill={F} /><path d="M16 26h64" /><circle cx="28" cy="18" r="3" /><circle cx="40" cy="18" r="3" /><circle cx="56" cy="18" r="3" /><circle cx="68" cy="18" r="3" /><rect x="24" y="36" width="48" height="36" rx="3" fill="#fff" /><path d="M32 46h32M32 54h32" /></>),
  },
  car: {
    name: 'Car, Truck & SUV', dept: 'auto',
    categories: ['Brake pads', 'Cabin air filter', 'Engine air filter', 'Wiper blades'],
    draw: () => (<><path d="M10 62V50l10-16h48l14 16 4 2v10z" fill={F} /><path d="M24 36h44l10 14H16z" fill="#fff" /><path d="M46 36v14" /><circle cx="28" cy="64" r="8" fill="#fff" /><circle cx="70" cy="64" r="8" fill="#fff" /></>),
  },
  'fridge-filter': {
    name: 'Fridge Water Filters', dept: 'water',
    categories: ['Fridge water filter'],
    draw: () => (<><rect x="20" y="20" width="16" height="64" rx="8" fill={F} /><rect x="40" y="20" width="16" height="64" rx="8" fill={F} /><rect x="60" y="20" width="16" height="64" rx="8" fill={F} /><path d="M24 12h8v8M44 12h8v8M64 12h8v8M20 44h16M40 44h16M60 44h16" /></>),
  },
  'whole-house': {
    name: 'Whole-House & Under-Sink', dept: 'water',
    categories: ['Whole-house cartridge', 'Under-sink cartridge'],
    draw: () => (<><path d="M14 22h68" /><rect x="30" y="22" width="36" height="12" rx="2" fill={F} /><rect x="34" y="34" width="28" height="50" rx="10" fill={F} /><path d="M40 46h16M40 56h16M40 66h16" /><path d="M14 16v12M82 16v12" /></>),
  },
};

export const EquipmentArt = ({ slug, size }: { slug: string; size?: number }) => {
  const e = EQUIPMENT[slug];
  return (
    <svg width={size ?? 96} height={size ?? 96} viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {e?.draw()}
    </svg>
  );
};
