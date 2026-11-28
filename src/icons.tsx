// Simple line illustrations per part type, used until real supplier photos arrive.
const S = (props: { children: any; size?: number }) => (
  <svg width={props.size ?? 64} height={props.size ?? 64} viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {props.children}
  </svg>
);

const shapes: Record<string, () => any> = {
  motor: () => (<><rect x="14" y="18" width="30" height="28" rx="6" /><path d="M44 28h8M44 36h8M52 32h6M20 18v-4M38 18v-4M20 46v4M38 46v4" /><circle cx="29" cy="32" r="6" /></>),
  capacitor: () => (<><rect x="20" y="16" width="24" height="38" rx="12" /><path d="M26 16v-6M38 16v-6M32 16v-6M26 30h12" /></>),
  contactor: () => (<><rect x="14" y="14" width="36" height="38" rx="4" /><path d="M22 22h20M22 44h20M28 30h8v8h-8z" /><circle cx="22" cy="22" r="2" /><circle cx="42" cy="22" r="2" /></>),
  board: () => (<><rect x="10" y="14" width="44" height="36" rx="3" /><rect x="18" y="22" width="12" height="10" /><path d="M36 22h10M36 28h10M18 40h28M10 26H6M10 38H6M54 26h4M54 38h4" /></>),
  thermostat: () => (<><rect x="14" y="10" width="36" height="44" rx="8" /><circle cx="32" cy="28" r="9" /><path d="M32 28l4-4M24 44h16" /></>),
  valve: () => (<><path d="M10 34h14M40 34h14" /><path d="M24 26l16 16M24 42l16-16" /><path d="M32 34V18M26 18h12" /></>),
  pump: () => (<><rect x="12" y="24" width="30" height="24" rx="4" /><path d="M42 30h8a4 4 0 0 1 4 4v14M20 24v-8h14v8" /><circle cx="27" cy="36" r="5" /></>),
  stand: () => (<><path d="M10 30h44M14 30v20M50 30v20M14 42h36" /><rect x="16" y="14" width="32" height="16" rx="3" /></>),
  transformer: () => (<><rect x="14" y="16" width="36" height="32" rx="4" /><path d="M22 24c4 0 4 16 0 16M42 24c-4 0-4 16 0 16M32 16v32" /></>),
  element: () => (<><path d="M10 44V20h8v24h8V20h8v24h8V20h8v24h4" /></>),
  filter: () => (<><rect x="18" y="8" width="28" height="48" rx="6" /><path d="M24 18h16M24 26h16M24 34h16M24 42h16" /></>),
  brake: () => (<><circle cx="32" cy="32" r="20" /><circle cx="32" cy="32" r="6" /><path d="M14 24a20 20 0 0 1 12-10l4 10" /></>),
  wiper: () => (<><path d="M10 50 50 14" /><path d="M14 46l4 4M22 38l4 4M30 30l4 4M38 22l4 4" /></>),
  part: () => (<><path d="M38 14a10 10 0 0 0-13 13L12 40l12 12 13-13a10 10 0 0 0 13-13l-6 6-6-2-2-6z" /></>),
};

export function iconKey(category: string): string {
  const c = category.toLowerCase();
  if (c.includes('motor')) return 'motor';
  if (c.includes('capacitor') || c.includes('hard start')) return 'capacitor';
  if (c.includes('contactor')) return 'contactor';
  if (c.includes('board')) return 'board';
  if (c.includes('thermostat') && !c.includes('defrost')) return 'thermostat';
  if (c.includes('valve') || c.includes('coil')) return 'valve';
  if (c.includes('pump')) return 'pump';
  if (c.includes('stand')) return 'stand';
  if (c.includes('transformer')) return 'transformer';
  if (c.includes('element') || c.includes('fuse') || c.includes('defrost')) return 'element';
  if (c.includes('filter') || c.includes('cartridge')) return 'filter';
  if (c.includes('brake')) return 'brake';
  if (c.includes('wiper')) return 'wiper';
  return 'part';
}

export const PartIcon = (props: { category: string; size?: number }) => {
  const draw = shapes[iconKey(props.category)] ?? shapes.part;
  return <S size={props.size}>{draw()}</S>;
};

export const DEPT_TINT: Record<string, string> = {
  hvac: 'tint-blue',
  appliance: 'tint-teal',
  auto: 'tint-orange',
  water: 'tint-sky',
};

export const Ui = {
  mail: () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg>,
  truck: () => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h11v10H3zM14 10h4l3 3v4h-7" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="18" r="2" /></svg>,
  shield: () => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="m9 12 2 2 4-4" /></svg>,
  maple: () => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21v-5M12 3l1.5 4 3-1-1 4 3 1-4 3 1 2-3.5-.5L12 16l-1-.5-3.5.5 1-2-4-3 3-1-1-4 3 1z" /></svg>,
  chat: () => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>,
  search: () => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>,
  cart: () => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="20" r="1.5" /><circle cx="18" cy="20" r="1.5" /><path d="M2 3h3l2.7 12.4a2 2 0 0 0 2 1.6h8.6a2 2 0 0 0 2-1.6L22 7H6" /></svg>,
  menu: () => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>,
  check: () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>,
};
