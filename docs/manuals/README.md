# User manuals

The manuals are **generated** from `src/lib/manual/articles.ts`: do not edit the Word files by hand.

| Manual | Readers | English | Bahasa Melayu |
|---|---|---|---|
| Administrator Manual | Admin Portal staff | `Admin_Manual_EN.docx` / `.pdf` | `Admin_Manual_BM.docx` / `.pdf` |
| Driver Manual | Drivers, salesmen, supervisors | `Driver_Manual_EN.docx` / `.pdf` | `Driver_Manual_BM.docx` / `.pdf` |

Each article is one task ("How to create a route", "How to reset a PIN …") with: who can do it
(permission and positions), before you start, numbered steps with a screenshot, the result,
notes, and what to do if something goes wrong.

## The up-to-date copy is in the app

Admin Portal → **User Manual** tab (every staff account can open it):

- shows the articles the signed-in account can do (untick "Only what my account can do" to see all);
- "Who can do this" is read from the **live** permission matrix, so it changes when positions change;
- **Admin manual (Word)** / **Driver manual (Word)** download a fresh copy in the chosen language,
  with the real system address filled in (from the QR address setting);
- **Print / Save as PDF** prints the manual from the browser.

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

   Uses the Edge or Chrome already installed (2x resolution, buttons marked with numbered red boxes).
   `MANUAL_ONLY=add_route,qr` retakes only some.
4. `npm run manual:build` rewrites the Word files here. Open each in Word, update the contents
   table and save as PDF.
