# Apex Skill Academy hosting setup

Use the complete ZIP for the website and owner admin panel. Extract it into the host's application directory. The website runs as a Python web service. Its public form and submission endpoint are served by the same process.

## Start the website

1. Use Python 3.9 or newer. Start the app with `python3 enquiry_server.py`.
2. Follow "Set up the Google Sheet scripts" below to get `NEETI_WEBHOOK_URL` and `NEETI_WEBHOOK_TOKEN`. When moving to a new Google account, replace both values; never mix one account's address with another's token.
3. Use the host-assigned `PORT` (default 8000). Set `NEETI_HOST=0.0.0.0` on a managed web service or inside Docker. Keep the default loopback binding if a reverse proxy on the same VPS handles public HTTPS.
4. Check `/healthz`. Open `/` for the public form and `/#demo` for the course catalog and customer walkthrough. Submit a dummy enquiry and confirm the row appears in your Google Sheet.
5. The site's existing WhatsApp number and Hazaribagh address are already set. Use the admin panel for WhatsApp and payment settings.

## Connect the domain

Add your domain or subdomain in the hosting dashboard. At your DNS provider, add the exact records the hosting dashboard gives you. If you already have email on this domain, preserve its mail records. Wait for the host to verify DNS and issue an HTTPS certificate. Test the domain over HTTPS. If the host only serves static sites, keep the Python app on a separate web service and point a subdomain to it.

## PHP hosting with an admin panel

This is the version to give to another institute. It runs on shared hosting with PHP 8.1 or newer, cURL and Apache or LiteSpeed. No Python is needed there.

1. Run `python3 build_php.py OUTPUT_FOLDER --client`. Without `--client` the copy starts with the Apex details.
2. Upload everything inside the folder, including the hidden `.htaccess` files, to the main folder of the domain (usually `public_html`). It does not work inside a subfolder.
3. Fill in `config.php` on the hosting: the admin password and the website address, and the Google link and token if you use the first way below. Never commit or share the filled file.
4. Open `/check`. Every value should be true.
5. Sign in at `/admin` and fill in the institute's details, courses and fees. The buyer should then change the password under Password and backup.

Saving in the panel also updates the `Institute Story` tab of the Sheet, so emails use the same details. The panel shows the enquiries of that Sheet, and confirming a demo there books it.

There are two ways to connect Google:

| | Your script serves the client | The client runs their own script |
|---|---|---|
| The client does | Shares a Sheet with your Google account and pastes its link and their email at `/admin` > Google account | Follows the steps at `/admin` > Google account once |
| You do | Sheet menu Institute > Add a client website, then put your `/exec` link and the token it shows in the client's `config.php` | Nothing |
| Emails come from | Your address, in the institute's name; answers go to the client | The client's own address |
| Who can read the enquiries | The client and you, so agree this with them | Only the client |
| Limits | Google's daily limits for emails and script running time are shared by all clients | Each client has their own |

Remove a client with Institute > Remove a client website. Their Sheet stays theirs.

The panel keeps its changes in the `data` and `uploads` folders. To update the website later, upload the new files but keep the hosting's own `config.php`, `data` and `uploads`. A forgotten password can be reset by deleting `data/auth.php`; the one in `config.php` then works again.

`php/index.php` repeats the form rules in `enquiry_server.py`, so change both together.

## Set up the Google Sheet scripts

1. Open the Google Sheet in the account that should own the enquiries. Go to Extensions > Apps Script.
2. Replace everything in `Code.gs` with the bundled `Code.gs`. Click + next to Files, choose Script, name it `Automation`, and paste in the bundled `Automation.gs`. Save.
3. Open Project Settings and tick `Show "appsscript.json" manifest file in editor`. Replace everything in `appsscript.json` with the bundled `appsscript.json` and save. This turns on Google Calendar and names every permission the scripts need.
4. Choose `setUpInstitute` in the function list at the top and click Run. Google asks for permission the first time. It warns that the app is not verified because you wrote it yourself: choose Advanced, then continue. Setup prepares the Sheet, creates both tokens and starts the 5-minute timer. The log should end with `Calendar is ready.` It is safe to run again.
5. Choose Deploy > New deployment > Web app. Set "Execute as" to Me and "Who has access" to Anyone. Deploy and copy the address ending in `/exec`.
6. Open Project Settings > Script properties. In the website host's private environment settings, set:
   - `NEETI_WEBHOOK_URL` to the `/exec` address
   - `NEETI_WEBHOOK_TOKEN` to the value of `WEBHOOK_TOKEN`
   - `APEX_ADMIN_TOKEN` to the value of `APEX_ADMIN_TOKEN`
   - `APEX_ADMIN_USER` to a username you choose, and `APEX_ADMIN_PASSWORD` to a fresh random password of at least 24 characters
7. Submit a dummy enquiry with your own email. Within about 5 minutes you should get an owner alert and a confirmation email. Then open `/admin` over HTTPS and edit the dummy record.

After changing `Code.gs` later, choose Deploy > Manage deployments > Edit > New version. This keeps the same address.

## Add another institute

Every institute uses the same scripts and website code. Only the answers in its `Institute Story` tab differ.

1. Copy a Sheet that already has the scripts (File > Make a copy). The scripts are copied too; tokens and timers are not. Delete any copied enquiries and queue rows. Give the institute's own Google account ownership, or sign in to that account before copying, because emails are sent from the account that runs setup.
2. Fill the yellow column in `Institute Story`. The name, courses and phone are required.
3. Choose Institute > Set up or update in the Sheet's menu, then deploy the web app as described above.
4. Create a new Render service from this repository. Set `INSTITUTE_FROM_SHEET=1`, `NEETI_HOST=0.0.0.0` and that institute's own webhook address and tokens. Never reuse another institute's values.
5. Submit a dummy enquiry before handing over.

For a sales demo, fill in `demo_student_email`: every student email and calendar invitation then goes to that address. Empty it before real students use the form. The website picks up changes to the story within about 10 minutes. The built-in Apex site keeps its own website text and ignores the story there; its emails do use the story.

## Daily use

- **Book a demo:** in the Enquiries tab, check `demo_at` and set `demo_status` to Confirmed. The calendar event and invitation follow within about 5 minutes. Change `demo_at` to move it, or choose Cancelled to cancel it. Problems appear in `calendar_status`.
- **Someone replies STOP:** set `follow_up_status` to Opted Out. Replies are not read automatically.
- **Alerts** go to `admin_email` in the story, or to the account that ran setup if it is empty.
- Follow-ups go only to students who ticked the consent box. Leads still marked New after 8 days move to Cold.
- After a demo, set `demo_status` to Attended to send the fee link and admission form, or Missed to offer another slot on days 1 and 3.
- New leads are shared between the counsellors in the story in turn, and each counsellor is emailed their own leads.
- Institute details are in the `Institute Story` tab. Email times are at the top of `Automation.gs`; the wording is further down.

Five wrong passwords block a visitor from `/admin` for 15 minutes. Website settings are saved in a `Site Settings` tab, so they survive restarts. Anyone who can edit the Sheet can change the UPI details there, so limit who has edit access. `/payment` appears once you publish a UPI ID or QR code in the admin panel. Keep `APEX_ADMIN_LOCAL_TRIAL` unset on public hosting.

## Included files

- `enquiry_form.html` and `apex-logo.png` contain the site design and branding. The trainee portraits and workflow artwork are embedded in the HTML.
- `syllabus.txt` holds the weekly syllabus of every Apex course; `syllabus.py` and `syllabus.html` show it after a student reports a payment. The number of weeks must match the duration in `COURSE_PLANS` in `institute.py`.
- `seo.py` and `course.html` make the course pages, search tags, `/sitemap.xml` and `/robots.txt`. Set `SITE_URL` to your own domain once it works, and `GOOGLE_SITE_VERIFICATION` to the code from Google Search Console.
- `payment.html` shows the UPI QR code at `/payment` when `UPI_ID` is set. Set `UPI_ID=demo` for a page that takes no money. `qrcode.js` draws the code (MIT licence, Kazuhiko Arase).
- `enquiry_server.py`, `institute.py`, `apex_admin.py`, and `apex_admin.html` serve the website and owner panel.
- `Code.gs` saves enquiries and serves the admin panel. `Automation.gs` sends emails and books demos. Both run inside Google Apps Script.
- `render.yaml` and `Dockerfile.php` run the PHP website with its admin panel on Render. Render's free plan forgets files, so there the panel keeps its changes in a hidden `Website Data` tab of the Google Sheet (`php-render-config.php`). Copies made for ordinary hosting do not use Render at all.
- `Dockerfile` and `.dockerignore` run the older Python server on other Docker hosts.
- `.env.example` lists the variables. Supply your own values privately when deploying.
- `test_enquiry_server.py` and `apps_script.test.js` hold the automated tests. Run them with `python -m unittest` (Python 3.11 or newer) and `node --test`.
