# SDDG Meeting Capture (Chrome extension)

Start capture from the Google Meet tab. What your client says (the Meet tab's sound) and what you say (your
microphone) is typed into your SDDG project's requirement box, one sentence per line. Nothing goes to the AI
extractor until you and the client confirm the text in SDDG.

## Install (developer mode)

1. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**.
2. Click **Load unpacked** and choose this `extension` folder.
3. Pin **SDDG Meeting Capture** to the toolbar.

## Use it

1. In SDDG, open your project's **Requirements** page, tab **Type, paste or capture live**. Agree to AI processing
   if SDDG asks (the extension tells you when it is needed).
2. Go to the Google Meet tab and click the extension's toolbar button.
3. Leave **Include my microphone** on to capture your own voice too. The first time, click **Allow microphone…**
   and allow it in the tab that opens.
4. Click **Start capture**. You keep hearing the meeting. The popup can be closed; capture keeps running.
   Lines appear in SDDG (tick "Start each line with who said it" there to get `Client:` / `Me:` labels) and the
   latest ones also show in the popup.
5. Click **Stop capture** in the popup or in SDDG. Then review the text with your client and press
   **Extract requirements → Confirm and send to AI extractor**.

Wear headphones, or your microphone also picks up the client's voice from the speakers and lines appear twice.

## How it works

| Part | File | Job |
|---|---|---|
| Popup | `popup.html`, `popup.js` | Start/stop; gets the tab-capture permission for the Meet tab you opened it on |
| Background | `background.js` | Finds the open SDDG tab, starts the recorder, passes audio pieces to SDDG |
| Recorder | `offscreen.html`, `offscreen.js`, `chunker.js` | Records the tab and the mic separately, cuts pieces at pauses in speech, drops silence |
| Bridge | `content.js` | Runs on SDDG pages; relays messages to the web app with `window.postMessage` |

The SDDG page (not the extension) sends each piece to `POST /api/v1/projects/{id}/transcribe` with the signed-in
user's session, so the extension holds no passwords or tokens, and the server's checks (Editor role, AI consent)
apply. Audio and transcripts are not stored.

## Another SDDG address

The extension works on `http://localhost:5173` and `https://sddg-eight.vercel.app`. For another deployment, add its
address to `content_scripts.matches` and `host_permissions` in `manifest.json` and to `SDDG_URL_PATTERNS` in
`shared.js`, then reload the extension.

## Limits

- Chrome or Edge (Chromium) only; Firefox has no `tabCapture`/offscreen documents.
- The SDDG tab must stay open on the Requirements page while capturing. If you leave it, up to 40 pieces wait and are
  sent when you come back.
