# TrustLens — Product & Review Legitimacy Checker (Web Technologies Project)

Semantic HTML, modular CSS, Vanilla JavaScript ES Modules, Cloudflare Pages Functions (Free), Supabase PostgreSQL, and Stripe Test Mode + local PKR 200 payment verification.

## Features
- **Explainable 4-Category Scoring:** Website Trust (30%), Review Trust (30%), Product Trust (20%), Transparency (20%), plus Confidence level and Evidence Cards.
- **Review Authenticity Analyzer:** Manual paste or CSV upload, 3-word shingle Jaccard clustering, 48-hour burst detection, rating-sentiment mismatch, 5-star concentration, and uniform length checks.
- **Unique Visualizations:** Interactive **Review DNA**, **Scam Timeline**, **Scam Pattern Bingo**, **Trust Passport** (saved history + side-by-side seller comparison + printable PDF), and 5-case **Detective Mode** game.
- **Dual Payments:** Stripe Checkout in Test Mode (`4242 4242 4242 4242`) with HMAC-verified webhooks + local Pakistan Rs. 200 JazzCash/Easypaisa (`03391221222`) screenshot approval flow (`/admin.html`).

## Run Tests & Evaluation Locally
```bash
npm test   # runs unit tests on the pure scoring engine
npm run eval  # runs accuracy, precision, recall, F1, FPR, and timing benchmark
```

## Deploy Free to Cloudflare Pages (Zero Cost)
1. **Supabase Setup:**
   - Create a free project at https://supabase.com
   - Open **SQL Editor** and run `supabase/schema.sql`.
   - Copy `SUPABASE_URL` (`https://<ref>.supabase.co`), `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`.
2. **Cloudflare Pages Setup (Free Tier):**
   - Push `trustlens-webtech` to GitHub.
   - Open https://dash.cloudflare.com -> **Workers & Pages** -> **Create** -> **Pages** -> **Connect to Git**.
   - Select your repo. Leave **Build command** empty and **Build output directory** as `/` (root). Cloudflare automatically detects `functions/api/*.js`!
3. **Environment Variables (Cloudflare Pages -> Settings -> Environment Variables):**
   - `SUPABASE_URL` = `https://<your-ref>.supabase.co`
   - `SUPABASE_ANON_KEY` = (from Supabase)
   - `SUPABASE_SERVICE_ROLE_KEY` = (from Supabase)
   - `ADMIN_SECRET` = (your chosen password for `/admin.html`)
   - *(Optional AI explanations)* `GEMINI_API_KEY` = (from Google AI Studio)
   - *(Optional URL safety)* `GOOGLE_SAFE_BROWSING_KEY` = (from Google Cloud)
   - *(Stripe Test Mode)* `STRIPE_SECRET_KEY` (`sk_test_...`), `STRIPE_PRICE_ID` (`price_...`), `STRIPE_WEBHOOK_SECRET` (`whsec_...`)
4. **Stripe Webhook (Test Mode):**
   - In Stripe Dashboard (Test Mode) -> **Developers -> Webhooks -> Add endpoint**:
     - URL: `https://<your-site>.pages.dev/api/stripe-webhook`
     - Events: `checkout.session.completed`, `customer.subscription.deleted`
     - Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
