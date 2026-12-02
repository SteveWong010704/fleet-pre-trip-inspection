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
3. Press **F5 (Execute)** to create the `FleetInspectionDB` database, tables, foreign keys, and seed data.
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
- Default: every day 07:00 Malaysia time, about the day before, Monday-Saturday, Excel attached. Sundays and the
  public holidays you enter are not reported (so there is no email on Monday morning).
- A send that fails is retried every 10 minutes (4 tries); nobody gets the same email twice. A new or changed
  schedule starts at its next time. Use "Send now" for an immediate send.
- Settings and the send log are in `data/email_reports.json` (also in the daily backup).

### Running the Application

```bash
# Start development server (runs full-stack Express + Vite)
npm run dev

# Or build for production
npm run build
npm start
```

Open [http://localhost:3000](http://localhost:3000) in your browser.
