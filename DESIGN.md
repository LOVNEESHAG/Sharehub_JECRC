# CollegeBazar — Design System (`DESIGN.md`)

> Single visual source of truth for `web/`. All skills must follow this system and never invent competing palettes, fonts, or UI kits.

## 1. Brand & Color Palette (Warm Cream & Terracotta — Lighter Shades, Zero Unnecessary Gradients)
- **Brand Name:** **CollegeBazar** (`College` in `#241A14`, `Bazar` in `#A63D19`).
- **Tagline:** Borrow More, Own Less.
- **Typography:** `Plus Jakarta Sans` (`next/font/google`, self-hosted at build time, weights `400`–`800`, `font-display: swap`), `tabular-nums` for prices/dates/counts, `text-wrap: balance` on headings.
- **Neutral Surfaces & Ink:**
  - Page background: `#FCF9F4` (warm alabaster cream)
  - Subtle tonal surface / pills / icon chips: `#F5EFE6` (soft sand cream)
  - Warm marketplace tint: `#FBF5E8` (light warm butter cream)
  - Soft lost-found tint: `#FBF1EE` (light blush cream)
  - Card / elevated surface: `#FFFFFF` (white)
  - Hairline border: `#EAE0D2` (soft warm sand border)
  - Primary text: `#241A14` (deep espresso)
  - Secondary / muted text: `#5C4E44` (warm umber, ≥ 6.5:1 contrast on `#FCF9F4` / `#FFFFFF`)
- **Primary Accent (Terracotta — Accessible & Warm):**
  - Primary button / active state: `#A63D19` (hover `#8C3213`, active `#73280F`)
  - Soft accent tint: `#FBECE6`
  - Focus ring: `#A63D19` (2px solid, 2px offset)
- **Semantic Status Badges (Lighter Shades):**
  - Borrow & Lend (`lend`): `bg-[#EEF7F4] text-[#1D5E4C] border border-[#CFE6DE]`
  - Buy & Sell (`sell`): `bg-[#FBECE6] text-[#8C3213] border border-[#F2D1C4]`
  - Lost (`lost`): `bg-[#FDF0F0] text-[#9B2C2C] border border-[#F5D0D0]`
  - Found (`found`): `bg-[#EEF7F2] text-[#1E6043] border border-[#CBE6D7]`
  - Wanted (`wanted`): `bg-[#FDF6E7] text-[#8A5A10] border border-[#F1DEB3]`
- **Cash-Only Disclaimer Surface:** `bg-[#FDF6E7] text-[#6B440A] border border-[#F1DEB3]`.

## 2. Photography Inventory (`web/public/images/` — Local 4:3, CSP-Safe)
- `hero-sharing.jpg` — Homepage Hero (students collaborating around laptops and books)
- `marketplace-hero.jpg` — Buy, Sell & Borrow pathway & Marketplace hero (camera gear flat-lay)
- `lost-found-hero.jpg` — Lost & Found pathway & noticeboard hero (outdoor backpack)
- `community-trust.jpg` — Value proposition split, Auth panel & About story (students sharing at warm table)
- `cat-electronics.jpg` — Electronics & Gadgets category
- `cat-books.jpg` — Books & Study Material category
- `cat-tools.jpg` — Tools & Equipment category
- `cat-sports.jpg` — Sports & Fitness category
- `cat-furniture.jpg` — Hostel & Home Essentials category
- `cat-cycles.jpg` — Cycles & Mobility category

## 3. Global Frontend Rules (Apply to Every Page)
1. **Alignment:** Left-align text by default; center-align only when genuinely required (compact empty states / 404).
2. **Colors:** Consistent lighter warm shades site-wide; **no unnecessary gradients**.
3. **Headings:** Short, meaningful, concise headings (no kicker/eyebrow labels stacked above headings).
4. **Spacing & Padding:** Consistent rhythm (`max-w-7xl mx-auto px-4 sm:px-6 lg:px-8`, section gaps `space-y-12` / `py-8`).
5. **Restrained Cards:** Use open layouts, tonal strips, and hairline dividers (`divide-y`) instead of boxing everything.
6. **Single Icon Family:** Use **only** `web/src/components/Icons.tsx` (1.75px stroke, rounded caps/joins outline SVGs) site-wide — zero emojis.
7. **Realistic Data:** Authentic Indian campus & neighborhood data and verified local photography.
8. **Image Consistency:** Every listing/product/category image uses **`aspect-[4/3]`** and **`rounded-xl`** (`object-cover`, `loading="lazy"` below fold).
9. **Purposeful Buttons:** Accessible contrast, `min-h-[40px]` hit area, `whitespace-nowrap`, visible `:focus-visible` ring.
10. **Feedback & Subtle Motion:** Hover, active, focus, loading, disabled, success, and error states with `150ms–200ms` transitions respecting `prefers-reduced-motion`.
