---
trigger: always_on
---

# ShareHub Frontend Engineering & Skill Authority Rules

## 1. Authority Hierarchy (Highest -> Lowest)
1. **Backend Contracts & Security (`API.md`, `SECURITY.md`, `ARCHITECTURE.md`)** — Never alter API contracts, backend code, database schemas, or cash-only disclaimers when working on frontend UI.
2. **`PRODUCT.md` & `DESIGN.md` (Single Design Source of Truth)** — All visual tokens, colors (`teal-700` / `slate`), typography, spacing, and copy tone must stay consistent across every page.
3. **Vercel Engineering Skills (`vercel-react-best-practices`, `vercel-composition-patterns`, `web-design-guidelines`)** — Win all technical decisions (RSC vs `'use client'`, data fetching, eliminating waterfalls, React 19 composition, accessibility, focus states, keyboard nav).
4. **Impeccable (`impeccable`)** — Wins all UI review, critique, polish, hardening, responsive adaptation, and slop-detection passes on existing pages.
5. **Advisory Design Skills (`ui-ux-pro-max`, `frontend-design`, `taste-copywriting`)** — Inspire layout, empty states, and microcopy for new sections. They must adapt to `DESIGN.md` and may never introduce a second palette, CSS framework, font loader bloat, or component library.

## 2. Hard Project Constraints
- **Deployment Target:** Cloudflare Pages Free (`images: { unoptimized: true }` in `web/next.config.ts`). Do NOT recommend or add Vercel hosting, Vercel Analytics, or Vercel-only APIs.
- **No Cloudflare Verification Interstitials:** Keep Under Attack Mode, Bot Fight Mode, JS Challenge, and landing Turnstile challenges OFF.
- **SEO Boundaries:** Public catalog/hub/detail pages stay SSR indexable with canonical URLs, `301` stale-slug redirects, and clean JSON-LD. Private routes (`/auth`, `/dashboard`, `/listings/new`, `/contacts/*`, `/admin/*`) and filtered queries (`?q=`, `?sort=`, `?cursor=`) must remain `noindex`.
- **Security:** Zero `dangerouslySetInnerHTML` on user-generated text. Never inject dev/live overlay scripts into `web/src/app/layout.tsx` or weaken `next.config.ts` CSP.
- **Cash-Only Rule:** Preserve the explicit non-guarantee cash-only disclaimer on Borrow & Lend flows and footer.
- **Zero Redundancy & Minimal Dependencies:** Stay on Tailwind CSS v4 + React 19. Do NOT install extra UI kits, animation frameworks, or duplicate component libraries without explicit approval.
- **Windows Runtime Note:** Local Python is `python` (`Python 3.15.2`), NOT `python3`. Invoke `ui-ux-pro-max` helper scripts with `python`.

## 3. Global UI Standards (Every Page)
1. Left-align text by default; center-align only when genuinely required.
2. Use consistent lighter shades across the whole site; remove unnecessary gradients.
3. Short, meaningful, concise headings.
4. Consistent spacing and padding on every page and section.
5. Don't wrap everything in cards — keep layouts modern, open, and humanised.
6. Use one single outline icon family across the entire site (no mixing emojis with SVGs).
7. Replace random placeholders with realistic Indian campus/neighborhood data and images.
8. Consistent image aspect ratio (`aspect-[4/3]`) and corner radius (`rounded-xl`) everywhere.
9. Every button must be accessible (clear focus/contrast/hit area) and removed if unnecessary.
10. Proper hover/active/focus/loading/disabled/error feedback and subtle motion (`150ms–200ms`, respecting `prefers-reduced-motion`) on every interactive element.
