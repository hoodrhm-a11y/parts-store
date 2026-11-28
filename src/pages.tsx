// Starter text for info pages. Have the shipping, returns and privacy pages
// reviewed before launch; they are templates, not legal advice.
type Pg = { title: string; sections: { h?: string; p: string[] }[] };

export const PAGES: Record<string, Pg> = {
  about: {
    title: 'About us',
    sections: [
      { p: ['We are a Canadian parts supplier for HVAC, appliance, auto and water filtration. Our goal is simple: the right part, shipped from Canada, fast, with no border fees.'] },
      { h: 'Why us', p: ['Search by part number, model number or specs. Clear labels for genuine OEM and compatible parts. Real people who will help you find the part.'] },
    ],
  },
  contact: {
    title: 'Contact',
    sections: [
      { p: ['Email: support@kpxsupply.ca', 'We reply within one business day.'] },
      { h: 'Need a part?', p: ['Use the "Can\'t find a part?" form and we will reply by email.'] },
    ],
  },
  shipping: {
    title: 'Shipping',
    sections: [
      { p: ['We ship within Canada only, from Canadian warehouses and suppliers. Prices are in Canadian dollars with no duty or brokerage at delivery.'] },
      { h: 'Rates', p: ['Free shipping on orders over $99 (before tax). Orders under $99 ship at a flat rate shown in your cart.'] },
      { h: 'Delivery times', p: ['Most in-stock parts ship in 1-3 business days. Delivery usually takes 2-7 business days depending on your province. Each product page shows its shipping time.'] },
    ],
  },
  returns: {
    title: 'Returns & fit guarantee',
    sections: [
      { h: 'Fit guarantee', p: ['If we sent the wrong part for the model number you gave us, we will replace it at our cost.'] },
      { h: 'Returns', p: ['Unused parts in original packaging can be returned within 30 days. Contact us first for a return authorization.'] },
      { h: 'Not returnable', p: ['Electrical parts that have been installed or show signs of incorrect wiring or burning cannot be returned, except under the manufacturer warranty.'] },
      { h: 'Damaged in shipping', p: ['Take photos of the box and part and contact us within 48 hours. We will replace it.'] },
    ],
  },
  privacy: {
    title: 'Privacy policy',
    sections: [
      { p: ['We collect the information needed to process your order (name, email, phone, shipping address) and what you search for on this site, to improve our catalog.'] },
      { h: 'Payments', p: ['Payments are processed by Stripe. We never see or store your full card number.'] },
      { h: 'Emails', p: ['We only send marketing emails if you checked the box to receive them. You can unsubscribe at any time.'] },
      { h: 'Your rights', p: ['You can ask to see or delete your personal information by contacting us. We follow Canadian privacy law (PIPEDA).'] },
    ],
  },
  trade: {
    title: 'Trade accounts for contractors',
    sections: [
      { p: ['Trade pricing and access to trade-only parts for HVAC, appliance and auto technicians. Monthly invoicing and quick reorder lists are coming soon.'] },
      { h: 'How to apply', p: ['1. Sign in at /account with your work email (no password, we email you a link).', '2. Fill in the trade application: company, CRA business number, licence number, phone and province.', '3. We check your details, usually within one business day, and email you. Once approved, trade prices show everywhere on the site while you are signed in.'] },
      { h: 'Trade-only parts', p: ['Some parts, such as refrigerant and gas valves, are sold only to approved trade accounts (licensed technicians).'] },
    ],
  },
};

/** Turns "/account" and email addresses in page text into links. */
const linkify = (text: string) =>
  text.split(/(\/account|[\w.+-]+@[\w-]+\.[\w.]+\w)/).map((part) =>
    part === '/account' ? <a href="/account">/account</a>
      : /^[\w.+-]+@[\w-]+\.[\w.]+\w$/.test(part) ? <a href={`mailto:${part}`}>{part}</a>
      : part);

export const ContentPage = ({ page, brand }: { page: Pg; brand: string }) => (
  <div class="wrap section narrow prose">
    <h1>{page.title}</h1>
    {page.sections.map((s) => (
      <>
        {s.h ? <h2>{s.h}</h2> : null}
        {s.p.map((t) => <p>{linkify(t.replace('We are', `${brand} is`))}</p>)}
      </>
    ))}
  </div>
);
