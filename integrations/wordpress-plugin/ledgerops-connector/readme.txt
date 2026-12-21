=== LedgerOps Connector ===
Contributors: ledgerops
Tags: crm, leads, tracking, forms, woocommerce
Requires at least: 5.3
Tested up to: 6.7
Requires PHP: 7.2
Stable tag: 1.1.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Connect your WordPress website to LedgerOps Console with verified HTTPS authentication, HMAC-SHA256 signed event delivery, and lightweight activity tracking.

== Description ==

LedgerOps Connector connects your WordPress site directly to your LedgerOps workspace:

* Verified website pairing using single-use Pairing Codes or LedgerOps API Access Tokens
* HMAC-SHA256 request signing with timestamps and replay protection
* Lightweight deferred activity tracking (Page View, Landing Page View, Form Submission, User Registration, Custom Events)
* Built-in server-side adapters for Contact Form 7, WPForms, Gravity Forms, and developer hooks (`ledgerops_send_lead`, `ledgerops_track_event`)
* Optional WooCommerce support for Order Created and Purchase events (not required for standard WordPress sites)

== Installation ==

1. Upload `ledgerops-connector.zip` via **Plugins > Add New > Upload Plugin** in WordPress Admin.
2. Activate **LedgerOps Connector**.
3. Open **LedgerOps** in the WordPress Admin menu.
4. Enter your LedgerOps Application API URL and a single-use Pairing Code (or API Access Token) generated inside LedgerOps Console, then click **Connect Website**.
