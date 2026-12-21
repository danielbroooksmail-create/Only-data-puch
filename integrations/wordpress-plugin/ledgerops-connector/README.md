# LedgerOps Connector (WordPress Plugin)

Official modular WordPress plugin connecting WordPress websites to **LedgerOps Console**.

## Structure

```text
ledgerops-connector/
├── ledgerops-connector.php
├── uninstall.php
├── readme.txt
├── README.md
├── includes/
│   ├── class-ledgerops-settings.php
│   ├── class-ledgerops-api.php
│   ├── class-ledgerops-admin.php
│   ├── class-ledgerops-tracking.php
│   └── class-ledgerops-webhooks.php
├── assets/
│   ├── css/admin.css
│   └── js/
│       ├── admin.js
│       └── tracking.js
└── languages/
    └── ledgerops-connector.pot
```

## Features

- Top-level **LedgerOps** menu in WordPress Admin with real-time backend verification, connection health testing, and revocation.
- Supports single-use Pairing Codes (`LOPS-WP-...`) and Workspace API Access Tokens (`lops_live_...`) over HTTPS.
- All server-to-server requests use HMAC-SHA256 signatures with timestamps and replay protection (`X-LedgerOps-Site-Id`, `X-LedgerOps-Timestamp`, `X-LedgerOps-Nonce`, `X-LedgerOps-Signature`).
- Lightweight deferred `tracking.js` relays visitor events via `/wp-json/ledgerops/v1/collect` so signing secrets are never exposed in frontend JavaScript.
- Optional WooCommerce hooks (`woocommerce_checkout_order_processed`, `woocommerce_payment_complete`, `woocommerce_thankyou`) activate only when WooCommerce is installed.
