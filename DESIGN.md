# ShareHub — Design System (`DESIGN.md`)

> Single visual source of truth for `web/`. All skills must extend this system rather than invent competing tokens.

## 1. Visual Direction
- **Personality:** Calm, trustworthy, utilitarian neighborhood marketplace — clean cards, generous whitespace, high-contrast labels, zero clutter or decorative noise.
- **Primary Brand Accent:** Teal (`#0f766e` / `teal-700`, hover `#115e59` / `teal-800`, soft `#ccfbf1` / `teal-50`).
- **Neutral Surfaces & Ink:**
  - Page background: `#f8fafc` (`slate-50`)
  - Card/surface: `#ffffff` (`white`)
  - Border: `#e2e8f0` (`slate-200`)
  - Primary text: `#0f172a` (`slate-900`)
  - Secondary/muted text: `#475569` (`slate-600`)
- **Semantic Listing Badges:**
  - Borrow & Lend (`lend`): `bg-teal-100 text-teal-800`
  - Buy & Sell (`sell`): `bg-blue-100 text-blue-800`
  - Lost (`lost`): `bg-rose-100 text-rose-800`
  - Found (`found`): `bg-emerald-100 text-emerald-800`
  - Wanted (`wanted`): `bg-amber-100 text-amber-800`
- **Trust / Disclaimer Surface:** `bg-amber-50 text-amber-900` for cash-only direct settlement reminders.

## 2. Typography & Spacing
- **Font stack:** System UI sans-serif (`ui-sans-serif, system-ui, -apple-system, ...`) — zero render-blocking font downloads, optimal LCP on mobile.
- **Currency & Dates:** Format INR via `formatInrFromPaise()` (`₹` + `en-IN` locale); show `Free` / `Free borrow` for `0` paise.
- **Layout width:** `max-w-6xl` container (`px-4`), sticky header with integrated community/location selector bar (desktop inline + mobile full-width bar).
- **Shape & Borders:** `rounded-xl` (`0.75rem`) cards with subtle `1px solid #e2e8f0` borders; `rounded-lg` (`0.5rem`) buttons and inputs.

## 3. Core Reusable Primitives (`web/src/app/globals.css`)
- `.btn-primary`, `.btn-secondary`, `.input`, `.card`
- Focus ring: crisp teal outline/ring on keyboard focus (`:focus-visible`).
- Images: explicit `aspect-[4/3]` or `aspect-[16/9]` containers with `object-cover` and `loading="lazy"` on cards (prevents CLS with `images: { unoptimized: true }` on Cloudflare Pages).

## 4. Anti-Patterns (Disallowed)
- No experimental shaders, heavy scroll animations, or distracting parallax (`overdrive` disallowed on core marketplace/admin flows).
- No generic purple/indigo SaaS gradients.
- No extra UI component libraries (MUI, Chakra, etc.) without explicit approval.
- No raw `dangerouslySetInnerHTML` on user-supplied text.
