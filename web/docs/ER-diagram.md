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
