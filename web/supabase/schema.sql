-- TrustLens Web Technologies Project — Supabase PostgreSQL Schema
-- Matches Proposal Section 7 (all 10 core tables) + Stripe & local payment tables.
-- Paste and run ONCE in Supabase -> SQL Editor -> New Query.

-- 1. Users / Profiles (extends Supabase auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text,
  plan text not null default 'free' check (plan in ('free', 'premium')),
  premium_expires_at timestamptz,
  stripe_customer_id text,
  daily_scans_used integer not null default 0,
  last_scan_date date,
  detective_best_score integer not null default 0,
  is_deleted integer not null default 0 check (is_deleted in (0, 1)),
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);

-- Safe column upgrades if profiles table already exists from an earlier version
alter table public.profiles add column if not exists stripe_customer_id text;
alter table public.profiles add column if not exists detective_best_score integer not null default 0;
alter table public.profiles add column if not exists is_deleted integer not null default 0;
alter table public.profiles add column if not exists deleted_at timestamptz;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'full_name', split_part(coalesce(new.email, 'user'), '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 2. Websites
create table if not exists public.websites (
  id bigint generated always as identity primary key,
  domain text unique not null,
  is_https boolean not null default true,
  registered_at date,
  domain_age_days integer,
  registrar text,
  safe_browsing_flagged boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Products
create table if not exists public.products (
  id bigint generated always as identity primary key,
  website_id bigint references public.websites(id) on delete cascade,
  url text not null,
  title text,
  listed_price numeric(12, 2),
  original_price numeric(12, 2),
  discount_pct integer,
  currency text default 'PKR',
  created_at timestamptz not null default now()
);

-- 4. Scans
create table if not exists public.scans (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles(id) on delete cascade,
  website_id bigint references public.websites(id) on delete set null,
  product_id bigint references public.products(id) on delete set null,
  input_url text not null,
  review_count integer not null default 0,
  duration_ms integer not null default 0,
  created_at timestamptz not null default now()
);

-- 5. Reviews
create table if not exists public.reviews (
  id bigint generated always as identity primary key,
  scan_id bigint not null references public.scans(id) on delete cascade,
  reviewer_name text,
  rating integer check (rating between 1 and 5),
  review_date date,
  body text not null,
  sentiment_score numeric(5, 2),
  cluster_id integer,
  created_at timestamptz not null default now()
);

-- 6. Website Signals
create table if not exists public.website_signals (
  id bigint generated always as identity primary key,
  scan_id bigint not null references public.scans(id) on delete cascade,
  rule_code text not null,
  category text not null check (category in ('website', 'product', 'transparency')),
  severity text not null check (severity in ('ok', 'warn', 'danger')),
  points_delta integer not null default 0,
  title text not null,
  evidence text not null
);

-- 7. Review Signals
create table if not exists public.review_signals (
  id bigint generated always as identity primary key,
  scan_id bigint not null references public.scans(id) on delete cascade,
  rule_code text not null,
  severity text not null check (severity in ('ok', 'warn', 'danger')),
  points_delta integer not null default 0,
  title text not null,
  evidence text not null
);

-- 8. Trust Reports (Explainable 4-Category Report)
create table if not exists public.trust_reports (
  id bigint generated always as identity primary key,
  scan_id bigint unique not null references public.scans(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  overall_score integer not null check (overall_score between 0 and 100),
  caution_band text not null check (caution_band in ('Low Caution', 'Moderate Caution', 'High Caution', 'Insufficient Information')),
  confidence text not null check (confidence in ('Low', 'Medium', 'High')),
  website_score integer not null,
  product_score integer not null,
  review_score integer not null,
  transparency_score integer not null,
  ai_explanation text,
  report_payload jsonb not null,
  created_at timestamptz not null default now()
);

-- 9. Saved Comparisons (Trust Passport side-by-side)
create table if not exists public.saved_comparisons (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  report_a_id bigint not null references public.trust_reports(id) on delete cascade,
  report_b_id bigint not null references public.trust_reports(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- 10. User Feedback
create table if not exists public.user_feedback (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles(id) on delete set null,
  report_id bigint references public.trust_reports(id) on delete cascade,
  helpful boolean not null,
  comment text,
  created_at timestamptz not null default now()
);

-- 11. Stripe Subscriptions (Test Mode + Webhooks)
create table if not exists public.subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  stripe_customer_id text,
  stripe_subscription_id text unique,
  stripe_session_id text unique,
  status text not null default 'inactive',
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 12. Manual Local Payments (Rs. 200 JazzCash / Easypaisa / NayaPay / SadaPay -> 03391221222)
create table if not exists public.payment_requests (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  user_email text not null,
  payment_method text not null,
  sender_phone text not null,
  transaction_id text not null,
  amount_pkr integer not null default 200,
  screenshot_url text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  admin_note text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

-- Row Level Security (Cloudflare Pages Functions use service_role key; policies protect direct client access)
alter table public.profiles enable row level security;
alter table public.websites enable row level security;
alter table public.products enable row level security;
alter table public.scans enable row level security;
alter table public.reviews enable row level security;
alter table public.website_signals enable row level security;
alter table public.review_signals enable row level security;
alter table public.trust_reports enable row level security;
alter table public.saved_comparisons enable row level security;
alter table public.user_feedback enable row level security;
alter table public.subscriptions enable row level security;
alter table public.payment_requests enable row level security;

create policy "Users view own profile" on public.profiles
  for select using (auth.uid() = id);

create policy "Users view own scans" on public.scans
  for all using (auth.uid() = user_id);

create policy "Users view own reports" on public.trust_reports
  for all using (auth.uid() = user_id);

create policy "Users view own comparisons" on public.saved_comparisons
  for all using (auth.uid() = user_id);

create policy "Users view own payments" on public.payment_requests
  for select using (auth.uid() = user_id);

-- 13. Certified Sellers (TrustLens Verified Rs. 1,500 / 2x Money-Back Guaranteed Rs. 3,000)
create table if not exists public.verified_sellers (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles(id) on delete set null,
  store_name text not null,
  domain text not null,
  contact_email text not null,
  business_address text not null,
  tier text not null default 'verified' check (tier in ('verified', 'guaranteed_2x')),
  amount_pkr integer not null default 1500,
  payment_method text not null default 'JazzCash',
  transaction_id text not null,
  guarantee_pledge boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

alter table public.verified_sellers enable row level security;
create policy "Public view approved sellers" on public.verified_sellers
  for select using (status = 'approved');

-- 14. Community Store Reviews (shared across Extension & Web to help all shoppers)
create table if not exists public.store_reviews (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles(id) on delete set null,
  store_key text not null,
  domain text,
  author_name text not null,
  rating integer not null check (rating between 1 and 5),
  comment text not null,
  created_at timestamptz not null default now(),
  unique (user_id, store_key)
);

create index if not exists idx_store_reviews_key on public.store_reviews(store_key);

alter table public.store_reviews enable row level security;
create policy "Public read community store reviews" on public.store_reviews
  for select using (true);
create policy "Authenticated users post store reviews" on public.store_reviews
  for insert with check (auth.uid() = user_id);

-- 15. Account-Bound Saved Website Library (synced across Extension & Web Dashboard)
create table if not exists public.saved_websites (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  store_key text not null,
  label text not null,
  domain text,
  url text,
  score integer check (score between 0 and 100),
  status text,
  created_at timestamptz not null default now(),
  unique (user_id, store_key)
);

alter table public.saved_websites enable row level security;
create policy "Users manage own saved websites" on public.saved_websites
  for all using (auth.uid() = user_id);

-- Public storage bucket for JazzCash/Easypaisa payment screenshots
insert into storage.buckets (id, name, public)
values ('payment-proofs', 'payment-proofs', true)
on conflict (id) do nothing;
