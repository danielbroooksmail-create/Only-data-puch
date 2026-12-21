# LedgerOps Gmail Pipelines — Chrome Extension (v2.1)

Load it **completely free ($0)** in Developer Mode — no Chrome Web Store fee required:

1. Extract this ZIP completely into a regular folder (e.g. `Documents/ledgerops-gmail-extension`).
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the extracted `ledgerops-gmail-extension` folder.
5. Open any of your Gmail tabs (`mail.google.com/mail/u/0/` .. `/u/9/`).
6. Click the floating **LedgerOps** button in the bottom-right corner (or press **`Alt + L`**).
7. Go to **Accounts & Setup**, verify the active Gmail address, and either:
   - Import the **Sync Bundle JSON** exported from **LedgerOps → Pipeline → Gmail Sync**, or
   - Paste that account's `/exec` **Apps Script Web App URL** and **24+ char `SECRET_TOKEN`** manually.
8. Switching Gmail accounts while the dashboard is open automatically clears the previous account's data and reloads the newly detected account.
9. All requests use **HMAC-SHA256** signed POST requests with one-time nonces and strict `/macros/s/<id>/exec` URL validation.

