# CollegeBazar — Phase 7 Launch, Hardening & Recovery Runbook

> Single operational checklist for taking the zero-cost Student Developer Pack stack live safely.
> Every automated repo deliverable is already in place (`.github/workflows/ci.yml`, `.github/workflows/backup.yml`, `scripts/load-test.k6.js`, `scripts/verify-backend.ts`, legal pages under `/privacy`, `/terms`, `/contact`, `/how-it-works`, `/about`).

---

## 1. Domain & Cloudflare DNS ($0 Year 1 — Student Pack)
1. Claim 1 free domain (Namecheap `.me`, `.TECH`, or Name.com).
2. **Immediately turn AUTO-RENEW OFF** so there is zero surprise renewal bill.
3. Point domain nameservers to **Cloudflare Free DNS**.
4. **Hard rule — zero verification interstitials on site load:**
   - Under Attack Mode: **OFF**
   - Bot Fight Mode: **OFF**
   - Managed JS Challenge on `/`: **OFF**
   - Landing Turnstile challenge: **OFF**
5. SSL/TLS mode: **Full (strict)**.

---

## 2. Hosting Deployment (Staging → Production)

### Backend API (Render Free — Singapore `ap-southeast-1`)
- Build command: `npm ci && npm run build`
- Start command: `npm start`
- Health check path: `/api/v1/health`
- Required env vars (see `.env.example`):
  - `NODE_ENV=production`
  - `DATABASE_URL` (Neon **pooled** `-pooler` URL)
  - `DATABASE_DIRECT_URL` (Neon **direct** URL for migrations)
  - `DATABASE_SSL=true`
  - `ALLOWED_ORIGINS=https://<your-domain>`
  - `OTP_HMAC_PEPPER`, `IP_HASH_SALT`, `MFA_ENCRYPTION_KEY` (32+ random bytes each, unique per env!)
  - `EMAIL_PROVIDER=resend` + `RESEND_API_KEY` + `EMAIL_FROM` (+ optional `BREVO_API_KEY` failover)
  - `R2_*` credentials scoped to quarantine + public buckets (NO delete-bucket permission)
  - Optional: `SENTRY_DSN`
- Run migrations before first traffic (from direct URL): `npm run db:migrate && npm run db:seed`.

### Frontend (Cloudflare Pages Free)
- Root directory: `web`
- Build command: `npm ci && npm run build`
- Output: `@cloudflare/next-on-pages` / OpenNext adapter (keep `images: { unoptimized: true }`)
- Env vars:
  - `NEXT_PUBLIC_API_URL=https://api.<your-domain>`
  - `INTERNAL_API_URL=https://api.<your-domain>`
  - `NEXT_PUBLIC_SITE_URL=https://<your-domain>`
  - `NEXT_PUBLIC_R2_PUBLIC_URL=https://media.<your-domain>` (optional)

---

## 3. Cloudflare R2 Buckets & Lifecycle Rules
Create **3 isolated buckets** (zero egress fees):
1. `sharehub-prod-quarantine` — **Private.** Add lifecycle rule: **auto-expire objects after 48 hours**.
2. `sharehub-prod-public` — Approved EXIF-stripped images only. Scoped API key: Read/Write/Delete objects ONLY (**no bucket-delete permission**).
3. `sharehub-prod-backups` — **Private, separate API key!** Add lifecycle rules:
   - Prefix `daily/` → expire after **30 days**
   - Prefix `monthly/` → expire after **180 days**

---

## 4. Transactional Email Deliverability (Resend Free + Brevo Failover)
1. Add your custom domain in **Resend**.
2. Add the **SPF**, **DKIM**, and **DMARC** (`p=none` initially → `p=quarantine` after clean inbox checks) TXT/CNAME records in Cloudflare DNS.
3. Verify all DNS records show **Verified**.
4. Send a real registration OTP to **both a Gmail and an Outlook inbox** and confirm delivery lands in Primary (not Spam).
5. Optionally add `BREVO_API_KEY` as a backup provider behind `src/lib/email.ts`.

---

## 5. Encrypted Daily Backups (`.github/workflows/backup.yml`)
1. Generate an `age` keypair **on your local machine**:
   ```powershell
   age-keygen -o collegebazar-backup-key.txt
   ```
   - Store the **private key (`AGE-SECRET-KEY-...`) offline** in your password manager (NEVER commit or upload to GitHub!).
   - Save the **public key (`age1...`)** as GitHub Secret `AGE_PUBLIC_KEY`.
2. Add GitHub Actions Repository Secrets:
   - `DATABASE_DIRECT_URL` (Neon **direct** URL for production branch)
   - `AGE_PUBLIC_KEY`
   - `R2_BACKUP_BUCKET` (`sharehub-prod-backups`)
   - `R2_BACKUP_ENDPOINT` (`https://<account-id>.r2.cloudflarestorage.com`)
   - `R2_BACKUP_ACCESS_KEY_ID` (backup-bucket-only key)
   - `R2_BACKUP_SECRET_ACCESS_KEY`
   - Optional: `SENTRY_BACKUP_CRON_URL`
3. Trigger `Encrypted DB Backup` manually once via GitHub Actions (`workflow_dispatch`) and confirm the `.dump.age` + `.sha256` appear in `sharehub-prod-backups/daily/`.

### Monthly Restore Drill (Target RTO ≤ 60 min)
1. Create a fresh **disposable Neon branch**.
2. Download the latest `.dump.age` and `.sha256` from R2.
3. Verify checksum, decrypt, and restore:
   ```bash
   sha256sum -c latest.dump.age.sha256
   age -d -i collegebazar-backup-key.txt -o latest.dump latest.dump.age
   pg_restore --no-owner --no-acl -d "$DISPOSABLE_NEON_DIRECT_URL" latest.dump
   rm -f latest.dump
   ```
4. Verify key table counts & `borrow_no_overlap` exclusion constraint exist, and delete the disposable branch.
5. Record the drill date and measured RTO below:

| Drill Date | Backup File | Tables / Rows OK | `borrow_no_overlap` OK | Measured RTO |
| --- | --- | --- | --- | --- |
| *Pending* | — | — | — | — |

---

## 6. Monitoring, Alerting & Load Verification
- **Sentry Developer Free:** Set `SENTRY_DSN` in Render; trigger a test exception to confirm alert delivery and verify `beforeSend` scrubs PII/cookies.
- **UptimeRobot Free:** Add 5-minute HTTP monitor on `https://api.<your-domain>/api/v1/health` (email alert on down/recovery).
- **k6 Staging Load Check:**
  ```bash
  k6 run -e BASE_URL=https://api-staging.<your-domain> scripts/load-test.k6.js
  ```
- **Security Headers Smoke Check:**
  ```bash
  curl -I https://<your-domain>/
  curl -I https://api.<your-domain>/api/v1/health
  ```
  Confirm `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy` on web, and `X-Robots-Tag: noindex, nofollow` on `/api/*` and private routes (`/auth`, `/dashboard`, `/admin`, `/contacts`, `/listings/new`).

---

## 7. Deployment Rollback Runbook
1. **Frontend rollback (Cloudflare Pages):** Pages Dashboard → Deployments → choose previous green deployment → **Rollback to this deployment** (< 30 s).
2. **Backend rollback (Render):** Render Dashboard → Events/Deploys → choose previous green deploy → **Rollback** (< 60 s).
3. **Database rollback:** Prefer *expand → migrate → contract* forward fixes. If destructive rollback is unavoidable, restore the pre-migration Neon branch / latest encrypted R2 `.dump.age` into a fresh branch, smoke-check, and swap `DATABASE_URL`.
