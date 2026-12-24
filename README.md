# Fleet Pre-Trip Inspection System

Enterprise mobile-first pre-trip vehicle inspection, driver authorization, QR scanner, and dispatcher audit management system with real-time GPS photo capture and bulk fleet updates.

## Features

- **Mobile-First Driver Inspection**: 10-point vehicle checklist with quick statutory checks (lights, indicators, APAD emergency equipment, brake tests, tyre pressure/tread, dashboard warning checks).
- **APAD / Regulatory Compliance**: Pre-trip inspection audits with tamper-proof certificate generation and QR verification.
- **Admin Portal & Dispatcher Dashboard**: Fleet management, driver management, inspection audits, filterable vehicle rosters, and bulk operations.
- **Offline / Camera / Geolocation Integration**: Real-time GPS location tagging and photo proof for inspection checkpoints.
- **Automated Verification**: Real-time verification of vehicle roadworthiness and instant pass/fail status updates.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS, Lucide React
- **Backend**: Node.js, Express, tsx
- **Storage**: Microsoft SQL Server (SSMS) & Local JSON dual-engine

## Microsoft SQL Server (SSMS) Setup

1. Open **SQL Server Management Studio (SSMS)** and connect to your SQL Server (e.g. `192.168.1.215`).
2. Open the initialization script located at `scripts/init_mssql_database.sql`.
3. Press **F5 (Execute)** to create the `FleetInspectionDB` database with its tables and foreign keys. The script is for a new server: it stops when the database exists already. The lists of trucks and drivers start empty; import them on the screen **Bulk Upload & Auto-QR**.
4. Set your database connection parameters in `.env`:
   ```env
   DB_TYPE=mssql
   MSSQL_SERVER=192.168.1.215
   MSSQL_PORT=1433
   MSSQL_USER=sa
   MSSQL_PASSWORD=<your-sql-password>
   MSSQL_DATABASE=FleetInspectionDB
   ```

## Getting Started

### Prerequisites

- Node.js (v18 or higher recommended)
- npm or bun

### Installation

```bash
# Clone the repository
git clone <your-github-repo-url>
cd fleet-pre-trip-inspection

# Install dependencies
npm install
```

### Environment Variables

Copy `.env.example` to `.env` if needed:

```bash
cp .env.example .env
```

### Daily email report (who did not do the inspection)

The **Email Reports** tab and the **Email daily reports** toggle in User Management send each person the
missing-inspection report for the depot(s) assigned to them. To really send mail, add the mailbox that
sends it to `.env` (the password is never shown in the web app) and restart:

```
MAIL_HOST=smtp.office365.com     # your mail provider's SMTP server
MAIL_PORT=587
MAIL_SECURE=false                # true only for port 465
MAIL_USER=sender@your-company.com
MAIL_PASSWORD=...
MAIL_FROM=sender@your-company.com
MAIL_FROM_NAME=Fleet Inspection System
```

- Microsoft 365: the mailbox needs "Authenticated SMTP" turned on (and an App Password if MFA is on).
- `MAIL_HOST=json` is a test mode: messages are built and logged but never sent.
- **Recipients are staff accounts, never typed addresses.** Add the email address to the person in User Management,
  then either turn on "Email daily reports" for them, or tick them in a report ("Pick people"). Each person only
  receives the depots assigned to them, whatever the report is set to.
- **Templates** (Email Reports > Templates): drag blocks (key numbers, depot summary, who did not inspect, depot
  ranking, repeat misses, failed inspections, trucks not inspected, trend, text, button...) into the order you want.
  Six ready-made templates are included; copy one and change the copy. Templates hold no HTML, only blocks and a few
  style choices, so they cannot inject anything.
- **Charts** are drawn with plain table cells (no images, no scripts), so they show in Gmail and Outlook alike: depot
  bars (completed %, or done vs not done), a trend as bars or columns, a progress bar and ▲ ▼ against the period
  before on the number cards, and green / amber / red colouring (you choose the percentages).
- **Filters** (per block, on top of depots and dates): designation, truck type, route code, days of the week,
  depots at or below / above a completed %, missed at least N days, defect word, order. Dates can also be last week,
  last month or the last N days. A report can be set to send only when the completed % is below a limit.
- **Format**: quick looks, font, date style (30/11/2026, 30 Nov 2026), table look, title band, and per block
  alignment, bold / italic, colours, spacing, renamed and re-ordered columns. Text blocks accept **bold**,
  [links](https://...) and "- " lists; typed HTML is always shown as text.
- **Reports** (Email Reports > Reports): a report = template + depots / region + dates (yesterday, last working
  day, last 7 days...) + time + people + attachment. You can have several. Preview shows the real email (desktop /
  mobile) without sending anything.
- Default: every day 07:00 Malaysia time, about the day before, Monday-Saturday, Excel attached. Sundays and the
  public holidays you enter are not reported (so there is no email on Monday morning; "Last working day" sends
  Saturday's report on Monday instead).
- Settings > "Leave phone numbers out" removes phone numbers from every email and file.
- A send that fails is retried every 10 minutes (4 tries); nobody gets the same email twice. A new or changed
  schedule starts at its next time. Use "Send to everybody now" or send to one person for an immediate send.
- Settings, templates and the send log are in `data/email_reports.json` (also in the daily backup).

### Running the Application

```bash
# Start development server (runs full-stack Express + Vite)
npm run dev

# Or build for production
npm run build
npm start
```

The company server must run `npm start` (after `npm run build`), never `npm run dev`: the dev server
compiles on every request and shows the source code to anyone who asks for it.

Open [http://localhost:3000](http://localhost:3000) in your browser.
