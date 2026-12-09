# User manuals

The manuals are **generated** from `src/lib/manual/articles.ts`: do not edit the PDF files by hand.

| Manual | Readers | English | Bahasa Melayu |
|---|---|---|---|
| Administrator Manual | Admin Portal staff | `Admin_Manual_EN.pdf` | `Admin_Manual_BM.pdf` |
| Driver Manual | Drivers, salesmen, supervisors | `Driver_Manual_EN.pdf` | `Driver_Manual_BM.pdf` |

Each article is one task ("How to create a route", "How to reset a PIN …") with: who can do it
(permission and positions), before you start, numbered steps with a screenshot, the result,
notes, and what to do if something goes wrong.

## The up-to-date copy is in the app

Admin Portal → **User Manual** tab (every staff account can open it):

- shows the articles the signed-in account can do (untick "Only what my account can do" to see all);
- "Who can do this" is read from the **live** permission matrix, so it changes when positions change;
- **Admin manual (PDF)** / **Driver manual (PDF)** open the print window with the whole manual in the
  chosen language (cover, contents, one task per page, no browser header or footer) and the real
  system address (from the QR address setting). Choose **Save as PDF** as the printer.

The copies in this folder use the default positions and leave the address out on purpose: this
repository is public.

## When the app changes

1. Edit the article in `src/lib/manual/articles.ts` (English and Malay).
2. `npm test` fails if a button named in an article no longer exists in the app, or a screenshot is missing.
3. Retake screenshots against a **local test server with demo data** (never the live system):

   ```
   MANUAL_URL=http://localhost:3999 MANUAL_USER=<test admin> MANUAL_PASSWORD=<password> \
   MANUAL_DRIVER_ID=<test driver> MANUAL_DRIVER_PIN=<pin> npm run manual:shots
   ```

   Uses the Edge or Chrome already installed (2x resolution, buttons marked with numbered red boxes;
   on the driver's phone pictures the rest of the screen is darkened and a big arrow points at the
   button). `MANUAL_ONLY=add_route,qr` retakes only some; `MANUAL_ONLY=phone` only the phone ones
   (this submits one real inspection on the test server, so use a truck and driver not yet
   inspected today).
4. `npm run manual:pdf` (same MANUAL_URL / USER / PASSWORD) saves the four PDFs here, exactly as the
   User Manual tab prints them.
