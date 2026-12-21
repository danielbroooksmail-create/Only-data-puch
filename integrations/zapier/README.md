# LedgerOps Zapier Platform CLI App

This directory contains a complete **Zapier Platform CLI TypeScript** application built for **LedgerOps Console** using OAuth 2.0, REST Hook instant triggers, creates (actions), and searches.

> **Important Directory Status Notice**: This repository provides the complete Zapier CLI source code for private deployment and testing. Publishing publicly to the **Zapier App Directory** requires registering the integration under your Zapier Developer account, meeting Zapier's publishing requirements, inviting initial users/Zaps, and passing Zapier's directory review.

## Included Triggers, Actions & Searches

- **Triggers (7 Instant REST Hooks with polling sample fallback)**:
  - `newLead`, `updatedLead`, `newAccount`, `newPipelineRecord`, `updatedPipelineRecord`, `newFormSubmission`, `newCustomEvent`
- **Creates / Actions (7)**:
  - `createLead`, `updateLead`, `deleteLead`
  - `createAccount`
  - `createPipelineRecord`, `updatePipelineRecord`
  - `createCustomEvent`
- **Searches (3)**:
  - `findLead`, `findAccount`, `findPipelineRecord`

## Setup & Deployment Instructions

1. **Install Zapier Platform CLI & Dependencies**:
   ```bash
   npm install -g zapier-platform-cli
   cd integrations/zapier
   npm install
   ```
2. **Authenticate & Register App in Zapier**:
   ```bash
   zapier login
   zapier register "LedgerOps"
   ```
   Copy the **OAuth Redirect URI** printed by Zapier (typically `https://zapier.com/dashboard/auth/oauth/return/App<ID>API/`).
3. **Generate OAuth Client Credentials in LedgerOps Console**:
   - Open **Profile Management → API Access Tokens → Zapier**.
   - Paste your Zapier Redirect URI (or use the default) and click **Generate OAuth Credentials**.
   - Copy the **Client ID** and **Client Secret** immediately.
4. **Configure Zapier Environment Variables**:
   ```bash
   zapier env:set 1.0.0 CLIENT_ID="lops_zapier_..."
   zapier env:set 1.0.0 CLIENT_SECRET="lops_cs_zapier_..."
   zapier env:set 1.0.0 LEDGEROPS_BASE_URL="https://your-ledgerops-domain.com"
   ```
5. **Build, Validate & Deploy Privately**:
   ```bash
   npm run build
   zapier validate
   zapier push
   ```
6. **Invite Testers / Test Zaps**:
   - Use `zapier users:add you@company.com 1.0.0` (or share the invite link from the Zapier Developer Platform UI).
   - Create a Zap using **New Lead** or **Create Lead**, connect via OAuth 2.0, and verify execution in the Zapier Task History and LedgerOps Console.

## Troubleshooting

- **redirect_uri mismatch**: Ensure the exact URI shown in Zapier (`zapier.com/dashboard/auth/oauth/return/...`) is registered when creating OAuth credentials in the LedgerOps Zapier drawer.
- **Public URL required**: Zapier cloud workers cannot reach `localhost`; deploy LedgerOps to a public HTTPS URL (or use a temporary HTTPS tunnel during testing).
