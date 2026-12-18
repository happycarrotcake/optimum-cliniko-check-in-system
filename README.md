# Optimum Check-In System

A tablet-friendly reception check-in web application built with **Google Apps Script**, **HTML/CSS/JavaScript**, and the **Cliniko REST API**. It efficiently handles patient arrivals, walk-in insurance registrations. It also sends real-time clinician alerts via Google Chat and generates unchangable PDF attendance logs for evidence.

## Features

- **Existing Patient Check-In**
  - Matches patients against Cliniko using full name combined with email address or UK phone number (normalises `+44` / `44` prefixes and supports multiple phone numbers per record).
  - Verifies that the patient has a non-cancelled appointment scheduled for today.
  - Sends a real-time **Google Chat** arrival alert.
- **Unchangeable Attendance Audit Trail**
  - Detects insurance referral patients via Cliniko custom fields and requires a live touch-screen signature on the tablet canvas.
  - Populates a Google Docs template with the appointment details, signature image, and `Europe/London` server timestamp.
  - Exports a locked **PDF**, throws away the temporary editable Doc, and computes a **SHA-256** of the final PDF bytes to verify that it has not been tampered with.
- **First-time Walk-In Insurance Registration**
  - Creates new walk-in insurance patients directly in Cliniko via `POST /patients`.
  - Automatically creates a dedicated Google Drive folder for the patient and generates a pre-filled **Initial Assessment (I/A)** document from a template.
  - Sends a Google Chat notification alerting reception of the walk-in arrival.
- **Reliability & Safeguards**
  - Uses `LockService` to prevent duplicate walk-in submissions.
  - Normalises UK dates (`dd/MM/yyyy`), phone numbers, postcodes, and addresses.

## Tech Stack

- **Backend:** Google Apps Script (`UrlFetchApp`, `DriveApp`, `DocumentApp`, `LockService`, `PropertiesService`, `Utilities`)
- **Frontend:** HTML5, CSS3, Vanilla JavaScript (touch-friendly pointer canvas for signatures)
- **Integrations:** Cliniko REST API (`v1`), Google Workspace (Drive & Docs), Google Chat Incoming Webhooks

## Configuration (Script Properties)

| Property Key | Description |
| :--- | :--- |
| `CLINIKO_SHARD` | Your Cliniko API shard (e.g., `eu1`, `uk1`, `au1`) |
| `CLINIKO_API_KEY` | Cliniko REST API key |
| `CHAT_WEBHOOK_URL` | Google Chat incoming webhook URL for arrival notifications |
| `ROOT_DRIVE_FOLDER_ID` | Google Drive folder ID where patient folders are created |
| `IA_TEMPLATE_ID` | Google Docs template ID for Initial Assessment (I/A) forms |
| `ATTENDANCE_TEMPLATE_ID` | Google Docs template ID for signed attendance audit PDFs |

## Template Placeholders

### Attendance Audit PDF Template (`ATTENDANCE_TEMPLATE_ID`)
- `{{FULL_NAME}}`, `{{DOB}}`, `{{CLINIKO_ID}}`, `{{APPOINTMENT_ID}}`
- `{{APPOINTMENT_DATE}}`, `{{APPOINTMENT_TIME}}`, `{{CHECKIN_TIME}}`
- `{{INSURANCE_STATUS}}`, `{{SERVER_TIMESTAMP}}`, `{{SIGNATURE}}`

### Initial Assessment Template (`IA_TEMPLATE_ID`)
- `{{FULL_NAME}}`, `{{FIRST_NAME}}`, `{{LAST_NAME}}`, `{{CLINIKO_ID}}`
- `{{DOB}}`, `{{PHONE}}`, `{{EMAIL}}`, `{{ADDRESS}}`
- `{{INSURANCE}}`, `{{POLICY_NUMBER}}`, `{{ACCIDENT_DATE}}`, `{{WALK_IN_NOTE}}`

## How to use it

1. Create a new Google Apps Script project and add `Code.gs` and `Index.html`.
2. Add the required **Script Properties** listed above.
3. Click **Deploy → New deployment → Web app**, configure access for your clinic account/domain, and open the `/exec` URL on the reception tablet.
4. Whenever you update the code, create a **New version** under **Deploy → Manage deployments**.

## Known Notes

- Walk-in insurance patients are not automatically marked with custom insurance fields in Cliniko, you have to assign it to them them manually in your clinic's insurance appointment tracker.
- Walk-in registration generates the **Initial Assessment (I/A)** document only.

## Author

Developed by (Me) **Aishah Hussain** ([@happycarrotcake](https://github.com/happycarrotcake))
