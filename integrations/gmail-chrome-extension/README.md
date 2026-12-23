# LedgerOps Gmail Pipelines — Chrome Extension (v2.2)

Load it **completely free ($0)** in Developer Mode — no Chrome Web Store fee required:

1. Extract this ZIP completely into a regular folder (e.g. `Documents/ledgerops-gmail-extension`).
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the extracted `ledgerops-gmail-extension` folder.
5. Open any of your Gmail tabs (`mail.google.com/mail/u/0/` .. `/u/9/`).
6. Click the floating **LedgerOps** button in the bottom-right corner (or press **`Alt + L`**).
7. Go to **Accounts & Setup**, verify the active Gmail address, paste that account's `/exec` **Apps Script Web App URL** and **24+ char `SECRET_TOKEN`**, and set its **Account Type & Daily Send Limit (1–2,000)**. Use the top-left `☰` button anytime to collapse or expand the sidebar.
8. Click **Compose** in Gmail to use the built-in **LO Variables** bar directly inside Gmail's native rich-text editor (pick **Pipeline**, **To**, and optional **Cc / Bcc** columns, insert clickable `{{Header}}` variables into Subject or Body, preview real rows safely, click **Fill Row** / **Restore Template**, or click **Schedule Send** to queue your formatted HTML email via Apps Script).
9. Switching Gmail accounts while the dashboard is open automatically clears the previous account's data and reloads the newly detected account.
10. All requests use **HMAC-SHA256** signed POST requests with one-time nonces and strict `/macros/s/<id>/exec` URL validation.
