# LedgerOps Custom App for Make

This directory contains the complete **Make (Integromat) Custom App** source (`makecomapp.json`, OAuth 2.0 connection, instant webhook configuration, and 17 modules) built against the LedgerOps Console integration API (`/api/oauth/*` and `/api/integrations/v1/*`).

> **Important Directory Status Notice**: This repository provides the complete Make Custom App definition for private workspace installation and testing. Public listing in the official **Make Marketplace** requires registering the app under your own Make Developer account and completing Make's app review and verification process.

## Capabilities Included

- **Authentication (`connection.json`)**: Standard OAuth 2.0 Authorization Code flow with automatic refresh token rotation and connection validation (`GET /api/integrations/oauth/me`).
- **Triggers (7 Instant Webhooks)**:
  - `watchNewLead` (`lead.created`)
  - `watchUpdatedLead` (`lead.updated`)
  - `watchNewAccount` (`account.created`)
  - `watchNewPipelineRecord` (`pipeline.record_created`)
  - `watchUpdatedPipelineRecord` (`pipeline.record_updated`)
  - `watchNewFormSubmission` (`form.submitted`)
  - `watchNewCustomEvent` (`custom.event`)
- **Actions (7)**:
  - `createLead`, `updateLead`, `deleteLead`
  - `createAccount`
  - `createPipelineRecord`, `updatePipelineRecord`
  - `createCustomEvent`
- **Searches (3)**:
  - `findLead`
  - `findAccount`
  - `findPipelineRecord`

## Setup & Deployment Guide

1. **Generate OAuth Client Credentials in LedgerOps**:
   - Open **Profile Management → API Access Tokens → Make** in LedgerOps Console.
   - Click **Generate OAuth Credentials** (with redirect URI `https://www.make.com/oauth/cb/app` or your custom Make redirect URI).
   - Copy the generated **Client ID** and **Client Secret** immediately (the secret is displayed once).
2. **Create the Custom App in Make Developer Portal**:
   - Sign in to Make and open **My Apps → Create a new app** (or import via the **Make Apps SDK** VS Code extension using `integrations/make/`).
   - Configure **Base** (`base.json`), **Connection** (`connection.json`), **Webhooks** (`webhooks/main-webhook.json`), and upload/map the modules from `integrations/make/modules/`.
3. **Connect & Test in a Scenario**:
   - Add a **LedgerOps** module (e.g., *Watch New Leads* or *Create a Lead*) inside a Make scenario.
   - Click **Add** under Connection, enter your public HTTPS **LedgerOps Application URL**, **Client ID**, and **Client Secret**, and approve the OAuth consent prompt.
   - Trigger a test lead or form event in LedgerOps and verify the scenario executes and receives the payload.
4. **Sharing / Publishing**:
   - Share privately via an invitation link for internal/client workspaces, or submit the app through Make's official review queue for public directory publication.

## Troubleshooting

- **Invalid redirect_uri**: Verify the Make OAuth callback URL (`https://www.make.com/oauth/cb/app`) matches one of the allowed redirect URIs displayed in the LedgerOps Make drawer.
- **Unauthorized (401)**: Token may have expired or been revoked; reconnect or rotate credentials in the Make drawer.
- **Webhook not delivering**: In production, Make webhook URLs must use public `https://` hosts (private/loopback URLs are blocked by SSRF protections).
