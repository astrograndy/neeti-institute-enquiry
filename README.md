# Apex Skill Academy Enquiry Form

A student enquiry workflow that accepts course questions and records them in Google Sheets for staff follow-up.

**[Open the live demo](https://neeti-institute-enquiry.onrender.com/)** · Please use dummy details when trying the demo. The free host may take a moment to wake up.

## How it works

1. A student submits their name, mobile number, course and question.
2. The Python server validates the submission and calls a token-protected Google Apps Script webhook. The token stays on the server.
3. Apps Script queues the enquiry and a scheduled process writes it to Google Sheets. `Automation.gs` then alerts the owner, emails the student and handles consented follow-ups and demo bookings.

The live form has been tested end to end with a dummy submission. The backend includes rate limiting and a health check.

## One system for many institutes

The workflow is the same for every institute. Its name, courses, contacts, counsellors and links are filled in as a short story in its own Google Sheet. See "Add another institute" in [HOSTING.md](HOSTING.md).

## Owner admin panel

The owner can edit enquiries, course details and payment instructions at `/admin`. See [HOSTING.md](HOSTING.md) to turn it on.

## Tests

Run `python -m unittest` for the website and `node --test` for the Google scripts. The tests use a stand-in for Google Sheets, so they never touch real enquiries.

## Stack

HTML, CSS and JavaScript · Python · Google Apps Script · Google Sheets · Render
