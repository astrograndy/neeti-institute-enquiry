/**
 * Emails, follow-ups and demo bookings for the Enquiries sheet. Use together with Code.gs.
 * Run setUpInstitute once, or use the Institute menu in the Sheet. After that apexAutomation runs every 5 minutes by itself.
 */
const APEX = {
  timezone: 'Asia/Kolkata',
  followUpDays: [1, 3, 7],
  missedDemoDays: [1, 3],
  coldAfterDays: 8,
  emailHours: [9, 19], // Follow-ups go out from 9 AM until 7 PM.
  reservedEmails: 20   // Part of Gmail's daily limit kept back for alerts to the owner.
};
const STORY_TAB = 'Institute Story';
const STORY_HEADERS = ['Story', 'Fill here', 'Example', 'key (do not change)'];
// Everything that differs between institutes. The workflow below stays the same for all of them.
const STORY = [
  ['name', 'Our institute is called', 'Your institute name'],
  ['headline', 'In one line, we help students to', 'Speak English with confidence'],
  ['about', 'A little more about us', 'Small batches for school and college students. Ask about a free demo.'],
  ['courses', 'We teach these courses, one per line: name | what they learn | duration | fee', 'Spoken English | Speak with confidence | 3 months | ₹3,000\nComputer Basics'],
  ['phone', 'Students can call us on', '98765 43210'],
  ['whatsapp', 'Our WhatsApp number, if different', '98765 43210'],
  ['address', 'You can visit us at', 'Main Road, Ranchi, Jharkhand 834001'],
  ['hours', 'We are open', 'Monday to Saturday, 9 AM to 7 PM'],
  ['teachers', 'Our teachers, one per line: name | experience', 'Neha Verma | 8 years teaching English'],
  ['photos', 'Links to photos of our classes, one per line', 'https://example.com/class.jpg'],
  ['reviews', 'Real student reviews, with permission, one per line: review | name', 'I can now speak in interviews | Ravi, 2026 batch'],
  ['refund', 'Our cancellation and refund terms', 'Full refund before the second class.'],
  ['logo', 'Link to our logo image', 'https://example.com/logo.png'],
  ['admin_email', 'Send new enquiry alerts to', 'owner@gmail.com'],
  ['counsellors', 'Our counsellors, one per line with email', 'Asha asha@gmail.com\nRavi ravi@gmail.com'],
  ['demo_minutes', 'A free demo class lasts this many minutes', '60'],
  ['brochure', 'Link to our brochure', 'https://example.com/brochure.pdf'],
  ['fee_link', 'After the demo, students pay here', 'https://example.com/pay'],
  ['admission_form', 'Link to our admission form', 'https://forms.gle/example'],
  ['calendar_id', 'Calendar for demo classes, if not the main one', 'name@group.calendar.google.com'],
  ['email_note', 'A line added to every student email', 'Follow us on Instagram: @yourinstitute'],
  ['demo_student_email', 'SALES DEMO ONLY: send every student email here instead. Empty this before going live', 'my.test@gmail.com']
];
const STORY_REQUIRED = ['name', 'courses', 'phone'];
const APEX_COLUMNS = [...ENQUIRY_COLUMNS, 'follow_up_status', 'assigned_to', 'next_follow_up', 'owner_alert',
  'demo_status', 'demo_at', 'calendar_status', 'meet_link', 'calendar_event', 'demo_reminder', 'after_demo'];
const STUDENT_REPLY_HEADERS = ['request_id', 'student_email', 'student_name', 'course', 'status', 'updated_at'];
const FOLLOW_UP_HEADERS = ['request_id', 'student_email', 'student_name', 'course', 'status', 'last_day_sent'];
const REPLY_TAB = 'Student Reply Queue';
const FOLLOW_UP_TAB = 'Demo Follow-up Queue';
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------- One-time setup ----------

function setUpInstitute() {
  // Google lets people skip single permissions. This asks again until every one is allowed.
  if (ScriptApp.requireAllScopes) ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  const workbook = SpreadsheetApp.getActiveSpreadsheet();
  apexPrepare_(workbook);

  const settings = PropertiesService.getScriptProperties();
  const defaults = {
    SPREADSHEET_ID: () => workbook.getId(),
    ALERT_EMAIL: () => Session.getEffectiveUser().getEmail(),
    WEBHOOK_TOKEN: apexToken_,
    APEX_ADMIN_TOKEN: apexToken_
  };
  for (const [key, create] of Object.entries(defaults)) {
    if (!settings.getProperty(key)) settings.setProperty(key, create());
  }

  ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === 'apexAutomation')
    .forEach(trigger => ScriptApp.deleteTrigger(trigger));
  ScriptApp.newTrigger('apexAutomation').timeBased().everyMinutes(5).create();
  const site = apexInstitute_(workbook);
  console.log('Setup finished. Alerts go to ' + (site.admin_email || settings.getProperty('ALERT_EMAIL')) + '.');
  if (site.missing.length) {
    console.log('Next: fill these in the ' + STORY_TAB + ' tab: ' + site.missing.join(', ') + '. Student emails wait until then.');
  }
  if (typeof Calendar === 'undefined') {
    console.log('Demo bookings are still off. To turn them on, click + next to Services, choose Google Calendar API and click Add.');
  } else {
    try {
      Calendar.Events.list(site.calendar_id, {maxResults: 1});
      console.log('Calendar is ready.');
    } catch (error) {
      console.log('Calendar is NOT ready: ' + error.message);
    }
  }
}

/** Create the tabs, headings and choices that the workflow needs. Enquiries already there are kept. */
function apexPrepare_(workbook) {
  workbook.setSpreadsheetTimeZone(APEX.timezone);
  const sheet = workbook.getSheetByName('Enquiries') || workbook.insertSheet('Enquiries');
  const headers = sheet.getRange(1, 1, 1, APEX_COLUMNS.length);
  if (headers.getDisplayValues()[0].some((value, index) => value && value !== APEX_COLUMNS[index])) {
    throw new Error('The Enquiries tab has different column headings. Nothing was changed there.');
  }
  headers.setValues([APEX_COLUMNS]).setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.getRange(2, column_('demo_status'), sheet.getMaxRows() - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(['Requested', 'Confirmed', 'Attended', 'Missed', 'Cancelled'], true).build());
  sheet.getRange(2, column_('demo_at'), sheet.getMaxRows() - 1, 1).setNumberFormat('yyyy-mm-dd hh:mm');
  apexQueue_(workbook, REPLY_TAB, STUDENT_REPLY_HEADERS);
  apexQueue_(workbook, FOLLOW_UP_TAB, FOLLOW_UP_HEADERS);
  apexStoryTab_(workbook);
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Institute').addItem('Set up or update', 'setUpInstitute')
    .addItem('Add a client website', 'addClientWebsite').addItem('Remove a client website', 'removeClientWebsite').addToUi();
}

/** Make the token for one more website. Its owner then gives their Sheet link in the admin panel. */
function addClientWebsite() {
  const token = apexToken_().replace(/[^a-f0-9]/g, '');
  PropertiesService.getScriptProperties().setProperty(CLIENT + token, NO_SHEET);
  SpreadsheetApp.getUi().alert('Put this in config.php of the client website',
    "'webhook_url' => your web app link that ends in /exec\n\n'webhook_token' => " + token, SpreadsheetApp.getUi().ButtonSet.OK);
}

function removeClientWebsite() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.prompt('Remove a client website', 'Paste its webhook_token. Its Sheet is kept, but emails and new enquiries stop.', ui.ButtonSet.OK_CANCEL);
  if (answer.getSelectedButton() !== ui.Button.OK) return;
  const key = CLIENT + answer.getResponseText().trim();
  const settings = PropertiesService.getScriptProperties();
  const known = settings.getProperty(key) !== null;
  if (known) settings.deleteProperty(key);
  ui.alert(known ? 'The client website was removed.' : 'No client website has this token.');
}

/** Every Sheet this script works on: the owner's first, then those of client websites. */
function apexSheets_() {
  const all = PropertiesService.getScriptProperties().getProperties();
  return [['SPREADSHEET_ID', all.SPREADSHEET_ID], ...Object.entries(all).filter(([key, id]) => key.startsWith(CLIENT) && id !== NO_SHEET)];
}

/** Use another Sheet for one website, after checking that this account may change it. */
function apexUseSheet_(key, id) {
  const account = Session.getEffectiveUser().getEmail();
  if (typeof id !== 'string' || !/^[\w-]{20,100}$/.test(id)) return {ok: false, error: 'invalid_sheet', account};
  if (apexSheets_().some(([other, used]) => other !== key && used === id)) return {ok: false, error: 'sheet_in_use', account};
  let workbook;
  try {
    workbook = SpreadsheetApp.openById(id);
    apexPrepare_(workbook);
    SpreadsheetApp.flush();
  } catch (error) {
    return {ok: false, error: /column headings/.test(error.message) ? 'unexpected_sheet_headers' : 'sheet_not_shared', account};
  }
  PropertiesService.getScriptProperties().setProperty(key, id);
  return {ok: true, ...apexStatus_(workbook)};
}

/** Create the story tab, or add lines that are missing. Answers already given are never changed. */
function apexStoryTab_(workbook) {
  const sheet = workbook.getSheetByName(STORY_TAB) || workbook.insertSheet(STORY_TAB);
  sheet.getRange(1, 1, 1, STORY_HEADERS.length).setValues([STORY_HEADERS]);
  const known = apexAdminRows_(sheet, 4).map(row => row[3]);
  for (const [key, sentence, example] of STORY) {
    const row = known.indexOf(key) + 2;
    if (row < 2) sheet.appendRow([sentence, '', apexAdminLiteral_(example), key]);
    else sheet.getRange(row, 1).setValue(sentence); // The question may have been reworded.
  }
  sheet.setFrozenRows(1);
  // Plain text, so phone numbers keep their zeros and plus signs.
  sheet.getRange(2, 2, sheet.getMaxRows() - 1, 1).setNumberFormat('@');
}

function apexInstitute_(workbook) {
  const answers = Object.fromEntries(apexAdminRows_(workbook.getSheetByName(STORY_TAB), 4).map(row => [row[3], row[1].trim()]));
  const site = Object.fromEntries(STORY.map(([key]) => [key, answers[key] || '']));
  const list = text => text.split(/[\n;]/.test(text) ? /[\n;]/ : ',').map(item => item.trim()).filter(Boolean);
  const link = text => /^https:\/\/[^\s"'<>]+$/.test(text) ? text : '';
  const digits = text => text.replace(/\D/g, '').replace(/^0+/, '').replace(/^(\d{10})$/, '91$1');
  // Each line may hold several parts, such as: name | what they learn | duration | fee
  const parts = (text, ...keys) => (text.includes('|') ? text.split('\n') : list(text)).map(line => line.split('|'))
    .filter(cells => cells[0].trim())
    .map(cells => Object.fromEntries(keys.map((key, index) => [key, (cells[index] || '').trim()])));
  site.course_details = parts(site.courses, 'name', 'about', 'duration', 'fee').slice(0, 60);
  site.courses = [...new Set(site.course_details.map(course => course.name.slice(0, 150)))];
  site.teachers = parts(site.teachers, 'name', 'about');
  site.reviews = site.reviews.split('\n').filter(line => line.trim()).flatMap(line => parts(line + '|', 'text', 'name'));
  site.photos = site.photos.split('\n').map(text => link(text.trim())).filter(Boolean);
  site.counsellors = list(site.counsellors).map(text => {
    const email = (text.match(/[^\s<>()]+@[^\s<>()]+/) || [''])[0];
    return {name: text.replace(email, '').replace(/[<>()]/g, '').trim() || email, email: validStudentReplyEmail_(email) ? email : ''};
  });
  for (const key of ['logo', 'brochure', 'fee_link', 'admission_form']) site[key] = link(site[key]);
  for (const key of ['admin_email', 'demo_student_email']) if (!validStudentReplyEmail_(site[key])) site[key] = '';
  site.calendar_id = /^\S+@\S+$/.test(site.calendar_id) ? site.calendar_id : 'primary';
  site.whatsapp = digits(site.whatsapp || site.phone);
  site.demo_minutes = Math.min(480, Math.max(10, Number(site.demo_minutes) || 60));
  site.missing = STORY_REQUIRED.filter(key => !site[key].length);
  return site;
}

/** What the admin panel shows about this Google account. */
function apexStatus_(workbook) {
  const site = apexInstitute_(workbook);
  let calendar = 'Add the Google Calendar API service';
  if (typeof Calendar !== 'undefined') {
    try {
      Calendar.Events.list(site.calendar_id, {maxResults: 1});
      calendar = 'ready';
    } catch (error) {
      calendar = error.message;
    }
  }
  return {ok: true, status: {account: Session.getEffectiveUser().getEmail(), sheet: workbook.getName(), sheet_url: workbook.getUrl(), calendar,
    emails_left: MailApp.getRemainingDailyQuota(), timer: ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'apexAutomation')}};
}

const PANEL_CHOICES = {
  demo_status: ['', 'Requested', 'Confirmed', 'Attended', 'Missed', 'Cancelled'],
  follow_up_status: ['', 'New', 'Contacted', 'Enrolled', 'Cold', 'Opted Out']
};

/** Enquiries for the admin panel, newest first. */
function apexPanelList_(workbook, body) {
  const contacts = apexContacts_(workbook);
  const words = String(body.query || '').trim().toLowerCase().slice(0, 100);
  const from = Math.max(0, Number(body.offset) || 0);
  const time = value => value instanceof Date ? apexTime_(value) : String(value || '');
  const found = [...apexLeads_(workbook).values()].reverse().map(lead => ({
    id: lead.request_id, received: time(lead.received_at), name: lead.student_name, mobile: lead.mobile, course: lead.course, details: lead.question,
    email: contacts.get(lead.request_id) || '', follow_up_status: lead.follow_up_status, demo_status: lead.demo_status, demo_at: time(lead.demo_at),
    calendar: lead.calendar_status, meet: lead.meet_link
  })).filter(lead => !words || [lead.name, lead.mobile, lead.email, lead.course].some(text => text.toLowerCase().includes(words)));
  return {ok: true, rows: found.slice(from, from + 25), more: found.length > from + 25};
}

/** Change the state of one enquiry. The next automatic run then sends the email and books the calendar. */
function apexPanelUpdate_(workbook, body) {
  const given = body.changes && typeof body.changes === 'object' ? body.changes : {};
  const changes = {};
  for (const [key, choices] of Object.entries(PANEL_CHOICES)) {
    if (given[key] === undefined) continue;
    if (!choices.includes(given[key])) return {ok: false, error: 'invalid_' + key};
    changes[key] = given[key];
  }
  if (given.demo_at !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(given.demo_at)) return {ok: false, error: 'invalid_demo_at'};
    changes.demo_at = Utilities.parseDate(given.demo_at, APEX.timezone, 'yyyy-MM-dd HH:mm');
  }
  if (!apexLeads_(workbook).has(body.id)) return {ok: false, error: 'not_found'};
  apexSet_(workbook, body.id, changes);
  return {ok: true};
}

const DATA_TAB = 'Website Data';
const DATA_CELLS = 12; // A cell holds at most 50,000 characters, so a long text is split over a row.

/** Keeps the admin panel's changes for hosting that forgets its files. */
function apexStore_(workbook, body) {
  if (!/^(site|auth|file-[a-z0-9]+\.(png|jpg|webp|pdf))$/.test(body.name)) return {ok: false, error: 'invalid_name'};
  const row = apexAdminRows_(workbook.getSheetByName(DATA_TAB), DATA_CELLS + 1).findIndex(values => values[0] === body.name) + 2;
  if (body.action === 'store_get') {
    return {ok: true, text: row < 2 ? null : workbook.getSheetByName(DATA_TAB).getRange(row, 2, 1, DATA_CELLS).getDisplayValues()[0].join('')};
  }
  const chunks = typeof body.text === 'string' ? body.text.match(/[\s\S]{1,45000}/g) : null;
  if (!chunks || chunks.length > DATA_CELLS) return {ok: false, error: 'invalid_text'};
  apexLocked_(() => {
    const sheet = workbook.getSheetByName(DATA_TAB) || workbook.insertSheet(DATA_TAB);
    if (!sheet.getLastRow()) {
      sheet.appendRow(['Used by the website. Do not change anything here.']);
      sheet.hideSheet();
    }
    const place = row < 2 ? sheet.getLastRow() + 1 : row;
    sheet.getRange(place, 1, 1, DATA_CELLS + 1).setValues([[body.name, ...Array.from({length: DATA_CELLS}, (_, index) => apexAdminLiteral_(chunks[index] || ''))]]);
  });
  return {ok: true};
}

/** Keep the story in step with the website's admin panel. The sales demo address is never changed from outside. */
function apexSaveStory_(workbook, story) {
  apexStoryTab_(workbook); // Adds any line that an older sheet does not have yet.
  const sheet = workbook.getSheetByName(STORY_TAB);
  if (!story || typeof story !== 'object') return {ok: false, error: 'setup_required'};
  const allowed = STORY.map(([key]) => key).filter(key => key !== 'demo_student_email' && typeof story[key] === 'string');
  const saved = [];
  sheet.getRange(1, 1, sheet.getLastRow(), 4).getDisplayValues().forEach((row, index) => {
    if (!allowed.includes(row[3]) || story[row[3]].length > 45000) return;
    if (row[1] !== story[row[3]]) sheet.getRange(index + 1, 2).setValue(apexAdminLiteral_(story[row[3]]));
    saved.push(row[3]);
  });
  return {ok: true, saved};
}

/** The part of the story that the public website shows. Emails and links for staff stay private. */
function apexPublicProfile_(workbook) {
  const site = apexInstitute_(workbook);
  if (site.missing.length) return {ok: false, error: 'Fill these in the ' + STORY_TAB + ' tab: ' + site.missing.join(', ')};
  const open = ['name', 'headline', 'about', 'courses', 'course_details', 'phone', 'whatsapp', 'address', 'hours', 'teachers',
    'photos', 'reviews', 'refund', 'logo'];
  return {ok: true, profile: Object.fromEntries(open.map(key => [key, site[key]]))};
}

function apexToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

// ---------- Called by Code.gs when an enquiry arrives ----------

function validStudentReplyEmail_(email) {
  return email.length <= 254 && /^[^\s@,;<>=+\-][^\s@,;<>]*@[^\s@,;<>.]+(\.[^\s@,;<>.]+)+$/.test(email);
}

function queueStudentReply_(workbook, id, email, name, course) {
  apexEnqueue_(apexQueue_(workbook, REPLY_TAB, STUDENT_REPLY_HEADERS), [id, email, name, course, 'Queued']);
}

function queueUnbookedFollowUp_(workbook, id, email, name, course) {
  apexEnqueue_(apexQueue_(workbook, FOLLOW_UP_TAB, FOLLOW_UP_HEADERS), [id, email, name, course, 'Active']);
}

function apexQueue_(workbook, title, headers) {
  const sheet = workbook.getSheetByName(title) || workbook.insertSheet(title);
  if (!sheet.getLastRow()) sheet.appendRow(headers);
  return sheet;
}

function apexEnqueue_(sheet, values) {
  // The website may retry the same enquiry, so never queue it twice.
  if (apexAdminRows_(sheet, 1).some(row => row[0] === values[0])) return;
  sheet.appendRow(values.map(apexAdminLiteral_));
}

// ---------- Runs every 5 minutes ----------

function apexAutomation() {
  // A separate lock, so sending emails never makes a student's form submission wait.
  const lock = LockService.getUserLock();
  if (!lock.tryLock(1000)) return;
  const errors = [];
  try {
    for (const [key, id] of apexSheets_()) {
      try {
        apexWork_(key, id, errors);
      } catch (error) {
        // One client's deleted Sheet must not stop the others.
        errors.push((key === 'SPREADSHEET_ID' ? 'Main Sheet' : 'Client Sheet ' + id) + ': ' + error.message);
      }
    }
  } finally {
    lock.releaseLock();
  }
  // Failing the run makes Google email the owner about it.
  if (errors.length) throw new Error(errors.join('\n'));
}

function apexWork_(key, id, errors) {
  const workbook = SpreadsheetApp.openById(id);
  const site = apexInstitute_(workbook);
  const own = key === 'SPREADSHEET_ID';
  const job = {
    workbook,
    site,
    owner: site.admin_email || (!own && workbook.getOwner()?.getEmail()) || PropertiesService.getScriptProperties().getProperty('ALERT_EMAIL'),
    now: new Date(),
    errors
  };
  // Each step reads the sheet again, so it sees what the earlier steps changed.
  const studentSteps = [apexReplies_, apexDemos_, apexReminders_, apexAfterDemo_, apexFollowUps_];
  for (const step of [apexNewLeads_, ...(site.missing.length ? [] : studentSteps), apexColdLeads_]) {
    try {
      step(job, apexLeads_(job.workbook));
    } catch (error) {
      errors.push((own ? '' : 'Client Sheet ' + id + ', ') + step.name + ': ' + error.message);
    }
  }
}

function apexNewLeads_(job, leads) {
  const fresh = [];
  const {counsellors} = job.site;
  let turn = [...leads.values()].filter(lead => lead.assigned_to).length;
  for (const lead of leads.values()) {
    if (lead.owner_alert) continue;
    if (!(lead.received_at instanceof Date) || job.now - lead.received_at > 2 * DAY_MS) {
      // Rows copied from an older sheet must not trigger alerts or automatic changes.
      apexSet_(job.workbook, lead.request_id, {owner_alert: 'Skipped (old enquiry)'});
      continue;
    }
    const changes = {};
    if (!lead.follow_up_status) changes.follow_up_status = 'New';
    const slot = apexDetail_(lead, 'Free demo requested').match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}) IST$/);
    if (slot && !lead.demo_status) {
      changes.demo_status = 'Requested';
      changes.demo_at = Utilities.parseDate(slot[1], APEX.timezone, 'yyyy-MM-dd HH:mm');
    }
    if (!lead.assigned_to && counsellors.length) {
      lead.assigned_to = changes.assigned_to = counsellors[turn++ % counsellors.length].name;
    }
    if (Object.keys(changes).length) apexSet_(job.workbook, lead.request_id, changes);
    fresh.push(lead);
  }
  if (!fresh.length) return;
  const describe = list => list.map(lead => [
    lead.student_name,
    'Course: ' + lead.course,
    'Phone: ' + lead.mobile,
    /^\d{10}$/.test(lead.mobile) ? 'WhatsApp: https://wa.me/91' + lead.mobile : '',
    lead.assigned_to ? 'Counsellor: ' + lead.assigned_to : '',
    lead.question
  ].filter(Boolean).join('\n')).join('\n\n---\n\n');
  const subject = list => list.length === 1 ? 'New enquiry: ' + list[0].course : list.length + ' new enquiries';
  apexSend_(job, job.owner, subject(fresh), describe(fresh) +
    '\n\nOpen the sheet: ' + job.workbook.getUrl() +
    '\nTo book a requested demo, check demo_at and change demo_status to Confirmed.' +
    (job.site.demo_student_email ? '\n\nSALES DEMO MODE: student emails go to ' + job.site.demo_student_email + ', not to students.' : '') +
    (job.site.missing.length ? '\n\nStudent emails are waiting. Fill in the ' + STORY_TAB + ' tab: ' + job.site.missing.join(', ') + '.' : ''));
  // Marked after sending: a repeated alert is better than a missed lead.
  for (const lead of fresh) apexSet_(job.workbook, lead.request_id, {owner_alert: 'Sent ' + apexTime_(job.now)});
  for (const {name, email} of counsellors) {
    const mine = fresh.filter(lead => lead.assigned_to === name);
    if (mine.length && email && email !== job.owner) {
      apexSend_(job, email, subject(mine), 'Please contact:\n\n' + describe(mine));
    }
  }
}

function apexReplies_(job, leads) {
  const sheet = job.workbook.getSheetByName(REPLY_TAB);
  const rows = apexAdminRows_(sheet, STUDENT_REPLY_HEADERS.length);
  const today = apexTime_(job.now).slice(0, 10);
  const recent = new Set(rows.filter(row => row[4] === 'Sent' && row[5].slice(0, 10) === today).map(row => row[1].toLowerCase()));
  for (const [id, email, name, course, status] of rows) {
    const attempt = status === 'Queued' ? 1 : Number((status.match(/^Retry (\d)$/) || [])[1] || 0);
    if (!attempt || !leads.has(id)) continue;
    const mark = value => apexSetQueue_(sheet, id, 5, [value, apexTime_(job.now)]);
    if (!email || recent.has(email.toLowerCase())) {
      mark(email ? 'Skipped (already emailed today)' : 'Skipped (no email)');
      continue;
    }
    if (!apexCanEmail_()) return;
    mark('Sending');
    try {
      apexSend_(job, apexStudent_(job, email), 'We received your enquiry | ' + job.site.name, [
        apexGreeting_(name),
        'Thank you for your enquiry' + apexAbout_(course) + '. ' + (leads.get(id).assigned_to || 'A counsellor') + ' will contact you about batches, fees and the next steps.',
        job.site.brochure ? 'Course brochure: ' + job.site.brochure : '',
        apexSignature_(job)
      ].filter(Boolean).join('\n\n'));
      mark('Sent');
      recent.add(email.toLowerCase());
    } catch (error) {
      mark(attempt < 3 ? 'Retry ' + (attempt + 1) : 'Failed');
      job.errors.push('Confirmation email for ' + id + ': ' + error.message);
    }
  }
}

function apexDemos_(job, leads) {
  const contacts = apexContacts_(job.workbook);
  for (const lead of leads.values()) {
    if (typeof Calendar === 'undefined') {
      if (lead.demo_status === 'Confirmed' && !lead.calendar_status) {
        apexSet_(job.workbook, lead.request_id, {calendar_status: 'Add the Google Calendar API service first'});
      }
      continue;
    }
    const report = message => {
      if (lead.calendar_status !== message) apexSet_(job.workbook, lead.request_id, {calendar_status: message});
    };
    try {
      if (lead.demo_status === 'Cancelled' && lead.calendar_event && lead.calendar_status !== 'Cancelled') {
        try {
          Calendar.Events.remove(job.site.calendar_id, lead.calendar_event, {sendUpdates: 'none'});
        } catch (error) {
          // The owner may have deleted it in Google Calendar already.
          if (!/deleted|not found/i.test(error.message)) throw error;
        }
        const student = contacts.get(lead.request_id);
        if (student && lead.demo_at instanceof Date && lead.demo_at > job.now) apexDemoEmail_(job, lead, student, '');
        apexSet_(job.workbook, lead.request_id, {calendar_status: 'Cancelled', meet_link: '', demo_reminder: ''});
        continue;
      }
      if (lead.demo_status !== 'Confirmed') continue;
      if (!(lead.demo_at instanceof Date)) {
        report('Enter demo_at like 2027-01-10 11:00');
        continue;
      }
      const email = contacts.get(lead.request_id) || '';
      const booked = 'Booked ' + apexTime_(lead.demo_at) + (email ? '' : ' - no email, please call the student');
      if (lead.calendar_status === booked) continue;
      if (lead.demo_at <= job.now) {
        if (!lead.calendar_status.startsWith('Booked')) report('demo_at is in the past');
        continue;
      }
      if (email && !apexCanEmail_()) {
        report('Waiting for the daily email limit to reset');
        continue;
      }
      const event = apexSaveEvent_(job, lead, email && apexStudent_(job, email));
      // Marked as booked after sending, so a failed email is tried again.
      if (email) apexDemoEmail_(job, lead, email, event);
      apexSet_(job.workbook, lead.request_id, {
        calendar_status: booked, meet_link: event.hangoutLink || '', calendar_event: event.id,
        demo_reminder: email && lead.demo_at - job.now <= DAY_MS ? 'Skipped (just confirmed)' : ''
      });
    } catch (error) {
      report('Calendar error: ' + error.message);
      job.errors.push('Demo booking for ' + lead.request_id + ': ' + error.message);
    }
  }
}

/** Google's own invitation shows the account holder's name, so the institute sends its own email instead. */
function apexDemoEmail_(job, lead, email, event) {
  const when = Utilities.formatDate(lead.demo_at, APEX.timezone, "EEEE, d MMMM 'at' h:mm a") + ' IST';
  const online = apexDetail_(lead, 'Preferred learning mode').startsWith('Online');
  const link = event && (event.hangoutLink || lead.meet_link);
  apexSend_(job, apexStudent_(job, email),
    (event ? 'Your free demo class is confirmed' : 'Your free demo class is cancelled') + ' | ' + job.site.name, [
      apexGreeting_(lead.student_name),
      'Your free demo class' + apexAbout_(lead.course) + (event ? ' is confirmed for ' + when + '.' : ' on ' + when + ' is cancelled.'),
      !event ? '' : online ? (link ? 'Join on Google Meet: ' + link : 'We will send you the Google Meet link before the class.')
        : job.site.address ? 'Address: ' + job.site.address : '',
      event ? 'Need another time? Reply to this email or call us.' : 'To choose a new time, reply to this email or call us.',
      apexSignature_(job)
    ].filter(Boolean).join('\n\n'));
}

function apexSaveEvent_(job, lead, email) {
  const online = apexDetail_(lead, 'Preferred learning mode').startsWith('Online');
  // The same enquiry always gets the same event ID, so a repeated run cannot book it twice.
  // Google allows only the letters a to v and digits here.
  const id = 'demo' + Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_1, lead.request_id)
    .map(byte => ((byte + 256) % 256).toString(16).padStart(2, '0')).join('');
  const event = {
    id,
    status: 'confirmed',
    summary: 'Free demo class: ' + lead.course + ' | ' + job.site.name,
    description: 'Student: ' + lead.student_name + '\nCourse: ' + lead.course + '\nQuestions? Call ' + job.site.phone,
    location: online ? 'Google Meet' : job.site.address,
    start: {dateTime: lead.demo_at.toISOString(), timeZone: APEX.timezone},
    end: {dateTime: new Date(lead.demo_at.getTime() + job.site.demo_minutes * 60000).toISOString(), timeZone: APEX.timezone},
    attendees: email ? [{email}] : [],
    guestsCanSeeOtherGuests: false,
    reminders: {useDefault: false, overrides: [{method: 'email', minutes: 1440}, {method: 'popup', minutes: 30}]}
  };
  if (online) {
    event.conferenceData = {createRequest: {requestId: id, conferenceSolutionKey: {type: 'hangoutsMeet'}}};
  }
  const options = {conferenceDataVersion: 1, sendUpdates: 'none'};
  if (!lead.calendar_event) {
    try {
      return Calendar.Events.insert(event, job.site.calendar_id, options);
    } catch (error) {
      if (!/already exists|duplicate/i.test(error.message)) throw error;
    }
  }
  // Keep the Meet link the student already has when the slot moves.
  if (lead.meet_link) delete event.conferenceData;
  return Calendar.Events.patch(event, job.site.calendar_id, id, options);
}

function apexReminders_(job, leads) {
  const contacts = apexContacts_(job.workbook);
  for (const lead of leads.values()) {
    const email = contacts.get(lead.request_id);
    if (!email || lead.demo_reminder || lead.demo_status !== 'Confirmed' || !(lead.demo_at instanceof Date) ||
        !lead.calendar_status.startsWith('Booked')) continue;
    const wait = lead.demo_at - job.now;
    if (wait <= 0 || wait > DAY_MS) continue;
    if (!apexCanEmail_()) return;
    apexSet_(job.workbook, lead.request_id, {demo_reminder: 'Sent ' + apexTime_(job.now)});
    try {
      apexSend_(job, apexStudent_(job, email), 'Reminder: your free demo class | ' + job.site.name, [
        apexGreeting_(lead.student_name),
        'Your free demo class' + apexAbout_(lead.course) + ' is on ' +
          Utilities.formatDate(lead.demo_at, APEX.timezone, "EEEE, d MMMM 'at' h:mm a") + ' IST.',
        lead.meet_link ? 'Join on Google Meet: ' + lead.meet_link : job.site.address ? 'Address: ' + job.site.address : '',
        'Need another time? Reply to this email or call us.',
        apexSignature_(job)
      ].filter(Boolean).join('\n\n'));
    } catch (error) {
      apexSet_(job.workbook, lead.request_id, {demo_reminder: ''});
      job.errors.push('Demo reminder for ' + lead.request_id + ': ' + error.message);
    }
  }
}

/** Attended: send the fee link and admission form. Missed: offer another slot on days 1 and 3. */
function apexAfterDemo_(job, leads) {
  const contacts = apexContacts_(job.workbook);
  for (const lead of leads.values()) {
    const email = contacts.get(lead.request_id);
    if (!email || !['Attended', 'Missed'].includes(lead.demo_status) ||
        ['Closed', 'Cold', 'Opted Out', 'Enrolled'].includes(lead.follow_up_status)) continue;
    let mark, subject, message;
    if (lead.demo_status === 'Attended') {
      const {fee_link: fee, admission_form: form} = job.site;
      if (lead.after_demo.startsWith('Fee details') || (!fee && !form)) continue;
      mark = 'Fee details sent ' + apexTime_(job.now);
      subject = 'Next steps for your admission';
      message = ['Thank you for attending the demo class' + apexAbout_(lead.course) + '. If you would like to join, here are the next steps.',
        form && 'Admission form: ' + form,
        fee && 'Fee payment: ' + fee + '\nPlease confirm the fee with your counsellor before you pay.'].filter(Boolean).join('\n\n');
    } else {
      if (!(lead.demo_at instanceof Date) || !apexDaytime_(job)) continue;
      const age = (job.now - lead.demo_at) / DAY_MS;
      const due = APEX.missedDemoDays.filter(day => day <= age).pop();
      const sent = Number((lead.after_demo.match(/^Missed: day (\d+)/) || [])[1] || 0);
      if (!due || due <= sent || age > due + 3) continue;
      mark = 'Missed: day ' + due + ' sent';
      subject = 'Shall we find another time?';
      message = 'We missed you at the demo class' + apexAbout_(lead.course) + '. Reply with a day and time that suits you, and we will book a new slot.';
    }
    if (!apexCanEmail_()) return;
    apexSet_(job.workbook, lead.request_id, {after_demo: mark});
    try {
      apexSend_(job, apexStudent_(job, email), subject + ' | ' + job.site.name,
        [apexGreeting_(lead.student_name), message, apexSignature_(job)].join('\n\n'));
    } catch (error) {
      apexSet_(job.workbook, lead.request_id, {after_demo: lead.after_demo});
      job.errors.push('After-demo email for ' + lead.request_id + ': ' + error.message);
    }
  }
}

function apexFollowUps_(job, leads) {
  const daytime = apexDaytime_(job);
  const sheet = job.workbook.getSheetByName(FOLLOW_UP_TAB);
  const lastDay = APEX.followUpDays[APEX.followUpDays.length - 1];
  const messages = {
    1: 'Would you like to try a free demo class? Reply with a day and time that suits you, and we will confirm a slot.',
    3: 'A free demo class is an easy way to meet the teacher and see whether the course suits you. Reply with your preferred time, or ask us anything about fees and batches.',
    7: 'This is our last message about your enquiry. If you are still interested, reply to this email or message us on WhatsApp and we will help you choose a batch.'
  };
  for (const [id, email, name, course, status, sent] of apexAdminRows_(sheet, FOLLOW_UP_HEADERS.length)) {
    const lead = leads.get(id);
    if (status !== 'Active' || !lead || !(lead.received_at instanceof Date)) continue;
    const reason = !email ? 'no email' : lead.demo_status ? 'demo ' + lead.demo_status.toLowerCase() :
      ['Closed', 'Cold', 'Opted Out', 'Enrolled'].includes(lead.follow_up_status) ? lead.follow_up_status.toLowerCase() : '';
    if (reason) {
      apexSetQueue_(sheet, id, 5, ['Stopped: ' + reason]);
      continue;
    }
    const age = (job.now - lead.received_at) / DAY_MS;
    if (age > lastDay + 3) {
      apexSetQueue_(sheet, id, 5, ['Finished']);
      continue;
    }
    // After a gap, send only the latest message that is due instead of several at once.
    const due = APEX.followUpDays.filter(day => day <= age).pop();
    if (!daytime || !due || due <= Number(sent)) continue;
    if (!apexCanEmail_()) return;
    apexSetQueue_(sheet, id, 5, [due === lastDay ? 'Finished' : 'Active', due]);
    try {
      apexSend_(job, apexStudent_(job, email), 'Your course enquiry | ' + job.site.name, [
        apexGreeting_(name),
        'You asked us' + apexAbout_(course) + '. ' + messages[due],
        apexSignature_(job),
        'You are receiving this because you ticked "Email me follow-ups" on our form. Reply STOP and we will not send any more.'
      ].join('\n\n'));
    } catch (error) {
      apexSetQueue_(sheet, id, 5, ['Active', sent]);
      job.errors.push('Follow-up for ' + id + ': ' + error.message);
    }
  }
}

function apexColdLeads_(job, leads) {
  const cold = [...leads.values()].filter(lead => lead.owner_alert.startsWith('Sent') &&
    lead.follow_up_status === 'New' && !lead.demo_status && lead.received_at instanceof Date &&
    job.now - lead.received_at >= APEX.coldAfterDays * DAY_MS &&
    !(lead.next_follow_up instanceof Date && lead.next_follow_up >= new Date(job.now - DAY_MS)));
  if (!cold.length) return;
  apexSend_(job, job.owner, cold.length + (cold.length === 1 ? ' enquiry' : ' enquiries') + ' moved to Cold',
    'These were still marked New after ' + APEX.coldAfterDays + ' days. A phone call may still win them back:\n\n' +
    cold.map(lead => lead.student_name + ' · ' + lead.mobile + ' · ' + lead.course).join('\n') +
    '\n\nOpen the sheet: ' + job.workbook.getUrl());
  for (const lead of cold) apexSet_(job.workbook, lead.request_id, {follow_up_status: 'Cold'});
}

// ---------- Helpers ----------

function column_(name) {
  return APEX_COLUMNS.indexOf(name) + 1;
}

function apexLeads_(workbook) {
  const sheet = workbook.getSheetByName('Enquiries');
  const count = sheet.getLastRow() - 1;
  const leads = new Map();
  if (count < 1) return leads;
  const dates = ['received_at', 'demo_at', 'next_follow_up'];
  for (const row of sheet.getRange(2, 1, count, APEX_COLUMNS.length).getValues()) {
    const lead = Object.fromEntries(APEX_COLUMNS.map((name, index) =>
      [name, dates.includes(name) ? row[index] : String(row[index])]));
    if (lead.request_id) leads.set(lead.request_id, lead);
  }
  return leads;
}

function apexContacts_(workbook) {
  return new Map(apexAdminRows_(workbook.getSheetByName(REPLY_TAB), 2));
}

/** Change cells of one enquiry. Finds the row again, because it may have moved since it was read. */
function apexSet_(workbook, id, changes) {
  apexLocked_(() => {
    const sheet = workbook.getSheetByName('Enquiries');
    const row = apexAdminRows_(sheet, 2).findIndex(values => values[1] === id) + 2;
    if (row < 2) throw new Error('Enquiry ' + id + ' is no longer in the sheet.');
    for (const [name, value] of Object.entries(changes)) {
      sheet.getRange(row, column_(name)).setValue(typeof value === 'string' ? apexAdminLiteral_(value) : value);
    }
  });
}

function apexSetQueue_(sheet, id, column, values) {
  apexLocked_(() => {
    const row = apexAdminRows_(sheet, 1).findIndex(value => value[0] === id) + 2;
    if (row < 2) throw new Error('Enquiry ' + id + ' is no longer in ' + sheet.getName() + '.');
    sheet.getRange(row, column, 1, values.length).setValues([values.map(value => apexAdminLiteral_(String(value)))]);
  });
}

function apexLocked_(change) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    change();
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

/** Read a line such as "Preferred learning mode: ..." that the website adds below the question. */
function apexDetail_(lead, label) {
  const line = lead.question.split('\n').reverse().find(text => text.startsWith(label + ': '));
  return line ? line.slice(label.length + 2).trim() : '';
}

function apexDaytime_(job) {
  const hour = Number(Utilities.formatDate(job.now, APEX.timezone, 'H'));
  return hour >= APEX.emailHours[0] && hour < APEX.emailHours[1];
}

/** During a sales demo every student email goes to the seller's test address. */
function apexStudent_(job, email) {
  return job.site.demo_student_email || email;
}

function apexCanEmail_() {
  return MailApp.getRemainingDailyQuota() > APEX.reservedEmails;
}

function apexSend_(job, to, subject, body) {
  MailApp.sendEmail({to, subject, body, name: job.site.name || 'Course enquiries', replyTo: job.owner});
}

function apexGreeting_(name) {
  // Anyone can type a name into the form, so never repeat links or addresses from it in an email.
  return name && name.length <= 60 && !/[\/@:]|www|\.\w/i.test(name) ? 'Hello ' + name + ',' : 'Hello,';
}

function apexAbout_(course) {
  return course && course !== 'Help me choose a course' ? ' about ' + course : ' about our courses';
}

function apexSignature_(job) {
  return (job.site.email_note ? job.site.email_note + '\n\n' : '') + job.site.name + '\nPhone: ' + job.site.phone + '\nWhatsApp: https://wa.me/' + job.site.whatsapp;
}

function apexTime_(date) {
  return Utilities.formatDate(date, APEX.timezone, 'yyyy-MM-dd HH:mm');
}
