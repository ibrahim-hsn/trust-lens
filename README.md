# TrustLens — Check Before You Buy

**Explainable Consumer Protection Platform & Companion Chrome Extension**

Live Platform: [https://trust-lens-web.vercel.app](https://trust-lens-web.vercel.app)  
Contact: `24l-0053@qu.edu.pk` · Instagram: [@trustlens.digital](https://instagram.com/trustlens.digital)

---

## Overview

**TrustLens** helps online shoppers investigate whether a storefront, product listing, and customer review set appear trustworthy before paying. Instead of opaque black-box scores, TrustLens uses a **deterministic 4-pillar rule engine** where every point deducted links to an **Evidence Card**, paired with visual forensics (**Review DNA**, **Scam Timeline**, **Scam Pattern Bingo**, **Trust Passport**, and **Detective Mode**) and an optional **Gemini AI** plain-English summary.

---

## Key Features

- **4-Pillar Explainable Trust Score (0–100):**
  - `Website Trust (30%)` — ICANN RDAP domain registration age, HTTPS, URL structure, Google Safe Browsing.
  - `Review Trust (30%)` — 3-word shingle Jaccard duplication clusters, 48-hour burst spikes, sentiment–rating mismatches, 5-star concentration, uniform review lengths.
  - `Product Trust (20%)` — Unrealistic 75–90% discounts, countdown timers, scarcity dark patterns.
  - `Transparency (20%)` — Live HTML & JSON-LD detection of contact details, physical address, return/refund, privacy, and shipping policies + **TrustLens Certified Seller** seals.
- **Visual Forensics:** Review DNA blocks, Domain-vs-Review Scam Timeline, Scam Pattern Bingo, printable PDF case reports, and an interactive **Detective Mode** challenge.
- **Companion Chrome Extension (Manifest V3):** Live in-browser store inspection, marketplace seller separation (Daraz, Instagram), **Saved Website Library**, and shared Supabase accounts.
- **Dual Monetization & Certified Seller Program:**
  - **Shopper Plans:** Free (unlimited rule-based web scans; 5 AI extension checks/day) & Premium (**PKR 200/month** via Stripe Checkout or local JazzCash/Easypaisa).
  - **Seller Audits:** **Verified Seller (PKR 1,500 / 90d)** & **2× Money-Back Certified (PKR 3,000 / 90d)** with admin approval and live badge injection on scan reports.

---

## Architecture

```text
trust-lens/
├── web/
│   ├── index.html, scan.html, report.html, dashboard.html, detective.html
│   ├── methodology.html, pricing.html, contact.html, privacy.html, admin.html
│   ├── api/                 # Vercel Node.js serverless endpoints
│   ├── functions/api/       # Web-Standard API handlers (auth, fetch-site, reports, sellers, stripe, explain, admin)
│   ├── src/js/engine/       # Pure deterministic scoring & NLP review analysis
│   ├── supabase/schema.sql  # 13-table PostgreSQL schema with Row-Level Security
│   ├── docs/ER-diagram.md   # Mermaid ER diagram & 3NF normalization analysis
│   ├── tests/engine.test.js # Automated Node unit tests
│   └── evaluation/          # Ground-truth dataset & accuracy/F1 benchmark
└── extension/               # Chrome Manifest V3 companion extension + Website Library
```

---

## Evaluation & Tests

Run locally with Node.js (v18+):

```bash
cd web
node --test tests/engine.test.js
node evaluation/run-eval.js
```

| Metric | Result |
| :--- | :---: |
| Automated Unit Tests | **6 / 6 Passed** |
| Benchmark Accuracy | **100.0%** (8 cases: TP=4, TN=4, FP=0, FN=0) |
| Precision / Recall / F1 | **100.0% / 100.0% / 100.0%** |
| False-Positive Rate | **0.0%** |
| Avg Report Generation Time | **~2.5 ms** |

---

## Deployment & Environment Variables (Vercel)

Set Root Directory to `web` in Vercel and configure:

| Variable | Purpose |
| :--- | :--- |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_ANON_KEY` | Supabase public anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side Supabase key for API handlers |
| `STRIPE_SECRET_KEY` | Stripe Sandbox/Test secret key (`sk_test_...`) |
| `STRIPE_PRICE_ID` | Recurring monthly Stripe Price ID (`price_...`) |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret (`whsec_...`) |
| `GEMINI_API_KEY` | Google Gemini API key for optional plain-English summaries |
| `ADMIN_SECRET` | Password protecting `/admin.html` payment & seller approvals |

Run `web/supabase/schema.sql` once in the Supabase SQL Editor before first use.

---

## Team

- **Ibrahim Bin Hassan** (`ibrahim-hsn`) — Project Lead, Scoring Engine, Stripe & Deployment
- **Fatima Hassan** (`itsfatimahsn-gif`) — Database Schema, Backend API & Evaluation Suite
- **Abdul Hadi** (`abdul-hadi-ndm`) — Frontend UI, Visual Forensics & Chrome Extension

---

## Disclaimer

TrustLens provides an evidence-based **risk assessment**, not a legal declaration that a store or review is fraudulent. Shoppers are always shown the underlying signals to make the final decision.
