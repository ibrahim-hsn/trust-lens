# TrustLens Database Entity-Relationship Diagram

```mermaid
erDiagram
    PROFILES ||--o{ SCANS : initiates
    PROFILES ||--o{ TRUST_REPORTS : owns
    PROFILES ||--o{ SAVED_COMPARISONS : saves
    PROFILES ||--o{ USER_FEEDBACK : submits
    PROFILES ||--o{ SUBSCRIPTIONS : holds
    PROFILES ||--o{ PAYMENT_REQUESTS : submits

    WEBSITES ||--o{ PRODUCTS : hosts
    WEBSITES ||--o{ SCANS : target_of
    PRODUCTS ||--o{ SCANS : inspected_in

    SCANS ||--o{ REVIEWS : analyzes
    SCANS ||--o{ WEBSITE_SIGNALS : records
    SCANS ||--o{ REVIEW_SIGNALS : records
    SCANS ||--|| TRUST_REPORTS : produces

    TRUST_REPORTS ||--o{ SAVED_COMPARISONS : compared_in
    TRUST_REPORTS ||--o{ USER_FEEDBACK : rated_by

    PROFILES {
        uuid id PK
        text email
        text full_name
        text plan
        timestamptz premium_expires_at
        text stripe_customer_id
        int daily_scans_used
        date last_scan_date
    }

    WEBSITES {
        bigint id PK
        text domain UK
        boolean is_https
        date registered_at
        int domain_age_days
        boolean safe_browsing_flagged
    }

    PRODUCTS {
        bigint id PK
        bigint website_id FK
        text url
        text title
        numeric listed_price
        int discount_pct
    }

    SCANS {
        bigint id PK
        uuid user_id FK
        bigint website_id FK
        bigint product_id FK
        text input_url
        int review_count
        int duration_ms
    }

    REVIEWS {
        bigint id PK
        bigint scan_id FK
        int rating
        date review_date
        text body
        numeric sentiment_score
        int cluster_id
    }

    TRUST_REPORTS {
        bigint id PK
        bigint scan_id FK
        uuid user_id FK
        int overall_score
        text caution_band
        text confidence
        int website_score
        int product_score
        int review_score
        int transparency_score
        jsonb report_payload
    }
```

## 3NF Normalization Analysis

All 12 tables satisfy **1NF** (atomic attributes, no repeating groups) and **2NF** (single-column surrogate primary keys on every table, eliminating partial dependencies).

Core relational entities (`profiles`, `websites`, `products`, `scans`, `reviews`, `website_signals`, `review_signals`, `saved_comparisons`, `user_feedback`) are normalized to **3NF**, with four deliberate, documented denormalizations for production security and auditability:

1. **`trust_reports.user_id`** — Stored alongside `scan_id` so Supabase Row-Level Security (`auth.uid() = user_id`) evaluates directly without a cross-table join on every read.
2. **`trust_reports.caution_band` & `report_payload`** — Stored as an immutable point-in-time snapshot so historical reports remain intact even if scoring thresholds evolve later.
3. **`payment_requests.user_email`** — Captured at submission time as an audit receipt snapshot in case the user later changes their email.
4. **`websites.domain_age_days` & `products.discount_pct`** — Cached derived values at scan time to avoid recomputing historical metrics across queries.
