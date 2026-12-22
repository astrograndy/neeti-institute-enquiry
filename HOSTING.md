# Apex Skill Academy hosting setup

Use the complete ZIP for the website and owner admin panel. Extract it into the host's application directory. The website runs as a Python web service. Its public form and submission endpoint are served by the same process.

## Start the website

1. Use Python 3.9 or newer. Start the app with `python3 enquiry_server.py`.
2. Set `NEETI_WEBHOOK_URL` to your existing Apps Script deployment URL ending in `/exec` and `NEETI_WEBHOOK_TOKEN` to its matching token. Enter both in the host's private environment settings.
3. Use the host-assigned `PORT` (default 8000). Set `NEETI_HOST=0.0.0.0` on a managed web service or inside Docker. Keep the default loopback binding if a reverse proxy on the same VPS handles public HTTPS.
4. Check `/healthz`. Open `/` for the public form and `/#demo` for the course catalog and customer walkthrough. Submit a dummy enquiry and confirm the row appears in the existing Google Sheet.
5. The site's existing WhatsApp number and Hazaribagh address are already set. Use the admin panel for WhatsApp and payment settings.

## Connect the domain

Add your domain or subdomain in the hosting dashboard. At your DNS provider, add the exact records the hosting dashboard gives you. If you already have email on this domain, preserve its mail records. Wait for the host to verify DNS and issue an HTTPS certificate. Test the domain over HTTPS. If the host only serves static sites, keep the Python app on a separate web service and point a subdomain to it.

## Enable the owner admin panel

1. **Back up your script.** In the Google Sheet, open Extensions > Apps Script and copy the file that contains `doPost` somewhere safe.
2. **Update the script.** Replace the contents of that file with `Code.gs`. Keep every other script file and trigger. `Code.gs` relies on email functions such as `queueStudentReply_` and `validStudentReplyEmail_`; if yours are in the file you are replacing, copy them back in at the end.
3. **Add the shared token.** In Project Settings > Script properties, add `APEX_ADMIN_TOKEN` with a fresh random value of at least 32 characters.
4. **Publish the change.** Choose Deploy > Manage deployments > Edit > New version > Deploy. This keeps the same `/exec` address. Saving the script alone does not publish it.
5. **Set up the website.** In the host's private environment settings, set `APEX_ADMIN_USER`, a fresh random `APEX_ADMIN_PASSWORD` of at least 24 characters, and the same `APEX_ADMIN_TOKEN`. Keep `APEX_ADMIN_LOCAL_TRIAL` unset on public hosting.
6. **Test it.** Open `/admin` over HTTPS and edit a dummy record.

Five wrong passwords block that visitor for 15 minutes. Settings are saved in a `Site Settings` tab in the Sheet, so they survive restarts and need no paid disk. Anyone who can edit the Sheet can change the UPI details there, so limit who has edit access. `/payment` appears once you publish a UPI ID or QR code in the admin panel.

## Included files

- `enquiry_form.html` and `apex-logo.png` contain the site design and branding. The trainee portraits and workflow artwork are embedded in the HTML.
- `enquiry_server.py`, `apex_admin.py`, and `apex_admin.html` serve the website and owner panel.
- `Code.gs` is a reference for the existing Google Apps Script project. The Google-hosted Sheet, scripts and triggers stay in Google Workspace.
- `render.yaml` is the starter configuration for a Render deploy. `Dockerfile` and `.dockerignore` are for Docker hosts.
- `.env.example` lists the variables. Supply your own values privately when deploying.
- `test_enquiry_server.py` holds the automated tests. Run them with `python -m unittest` (Python 3.11 or newer).
