/**
 * Emails, follow-ups and demo bookings for the Enquiries sheet. Use together with Code.gs.
 * Run setUpApex once. After that apexAutomation runs every 5 minutes by itself.
 */
const APEX = {
  name: 'Apex Skill Academy',
  phone: '+91 8002471685',
  whatsapp: 'https://wa.me/918002471685',
  address: 'Yashwant Nagar, near Markham College of Commerce, Hazaribagh, Jharkhand 825301',
  brochure: 'https://neeti-institute-enquiry.onrender.com/apex-skill-academy-course-brochure.pdf',
  timezone: 'Asia/Kolkata',
  demoMinutes: 60,
  followUpDays: [1, 3, 7],
  coldAfterDays: 8,
  emailHours: [9, 19], // Follow-ups go out from 9 AM until 7 PM.
  reservedEmails: 20   // Part of Gmail's daily limit kept back for alerts to the owner.
};
const APEX_COLUMNS = [...ENQUIRY_COLUMNS, 'follow_up_status', 'assigned_to', 'next_follow_up', 'owner_alert',
  'demo_status', 'demo_at', 'calendar_status', 'meet_link', 'calendar_event', 'demo_reminder'];
const STUDENT_REPLY_HEADERS = ['request_id', 'student_email', 'student_name', 'course', 'status', 'updated_at'];
const FOLLOW_UP_HEADERS = ['request_id', 'student_email', 'student_name', 'course', 'status', 'last_day_sent'];
const REPLY_TAB = 'Student Reply Queue';
const FOLLOW_UP_TAB = 'Demo Follow-up Queue';
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------- One-time setup ----------

function setUpApex() {
  const workbook = SpreadsheetApp.getActiveSpreadsheet();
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
  console.log('Setup finished. Alerts go to ' + settings.getProperty('ALERT_EMAIL') +
    '. Copy both tokens from Project Settings > Script properties to Render.');
  if (typeof Calendar === 'undefined') {
    console.log('Demo bookings are still off. To turn them on, click + next to Services, choose Google Calendar API and click Add.');
  }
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
    const settings = PropertiesService.getScriptProperties();
    const job = {
      workbook: SpreadsheetApp.openById(settings.getProperty('SPREADSHEET_ID')),
      owner: settings.getProperty('ALERT_EMAIL'),
      now: new Date(),
      errors
    };
    // Each step reads the sheet again, so it sees what the earlier steps changed.
    for (const step of [apexNewLeads_, apexReplies_, apexDemos_, apexReminders_, apexFollowUps_, apexColdLeads_]) {
      try {
        step(job, apexLeads_(job.workbook));
      } catch (error) {
        errors.push(step.name + ': ' + error.message);
      }
    }
  } finally {
    lock.releaseLock();
  }
  // Failing the run makes Google email the owner about it.
  if (errors.length) throw new Error(errors.join('\n'));
}

function apexNewLeads_(job, leads) {
  const fresh = [];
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
    if (Object.keys(changes).length) apexSet_(job.workbook, lead.request_id, changes);
    fresh.push(lead);
  }
  if (!fresh.length) return;
  apexSend_(job, job.owner, fresh.length === 1 ? 'New enquiry: ' + fresh[0].course : fresh.length + ' new enquiries',
    fresh.map(lead => [
      lead.student_name,
      'Course: ' + lead.course,
      'Phone: ' + lead.mobile,
      /^\d{10}$/.test(lead.mobile) ? 'WhatsApp: https://wa.me/91' + lead.mobile : '',
      lead.question
    ].filter(Boolean).join('\n')).join('\n\n---\n\n') +
    '\n\nOpen the sheet: ' + job.workbook.getUrl() +
    '\nTo book a requested demo, check demo_at and change demo_status to Confirmed.');
  // Marked after sending: a repeated alert is better than a missed lead.
  for (const lead of fresh) apexSet_(job.workbook, lead.request_id, {owner_alert: 'Sent ' + apexTime_(job.now)});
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
      apexSend_(job, email, 'We received your enquiry | ' + APEX.name, [
        apexGreeting_(name),
        'Thank you for your enquiry' + apexAbout_(course) + '. A counsellor will contact you about batches, fees and the next steps.',
        'Course brochure: ' + APEX.brochure,
        apexSignature_()
      ].join('\n\n'));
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
          Calendar.Events.remove('primary', lead.calendar_event, {sendUpdates: 'all'});
        } catch (error) {
          // The owner may have deleted it in Google Calendar already.
          if (!/deleted|not found/i.test(error.message)) throw error;
        }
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
      const event = apexSaveEvent_(lead, email);
      apexSet_(job.workbook, lead.request_id, {
        calendar_status: booked, meet_link: event.hangoutLink || '', calendar_event: event.id, demo_reminder: ''
      });
    } catch (error) {
      report('Calendar error: ' + error.message);
      job.errors.push('Demo booking for ' + lead.request_id + ': ' + error.message);
    }
  }
}

function apexSaveEvent_(lead, email) {
  const online = apexDetail_(lead, 'Preferred learning mode').startsWith('Online');
  // The same enquiry always gets the same event ID, so a repeated run cannot book it twice.
  // Google allows only the letters a to v and digits here.
  const id = 'demo' + Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_1, lead.request_id)
    .map(byte => ((byte + 256) % 256).toString(16).padStart(2, '0')).join('');
  const event = {
    id,
    status: 'confirmed',
    summary: 'Free demo class: ' + lead.course + ' | ' + APEX.name,
    description: 'Student: ' + lead.student_name + '\nCourse: ' + lead.course + '\nQuestions? Call ' + APEX.phone,
    location: online ? 'Google Meet' : APEX.address,
    start: {dateTime: lead.demo_at.toISOString(), timeZone: APEX.timezone},
    end: {dateTime: new Date(lead.demo_at.getTime() + APEX.demoMinutes * 60000).toISOString(), timeZone: APEX.timezone},
    attendees: email ? [{email}] : [],
    guestsCanSeeOtherGuests: false,
    reminders: {useDefault: false, overrides: [{method: 'email', minutes: 1440}, {method: 'popup', minutes: 30}]}
  };
  if (online) {
    event.conferenceData = {createRequest: {requestId: id, conferenceSolutionKey: {type: 'hangoutsMeet'}}};
  }
  const options = {conferenceDataVersion: 1, sendUpdates: 'all'};
  if (!lead.calendar_event) {
    try {
      return Calendar.Events.insert(event, 'primary', options);
    } catch (error) {
      if (!/already exists|duplicate/i.test(error.message)) throw error;
    }
  }
  // Keep the Meet link the student already has when the slot moves.
  if (lead.meet_link) delete event.conferenceData;
  return Calendar.Events.patch(event, 'primary', id, options);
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
      apexSend_(job, email, 'Reminder: your free demo class | ' + APEX.name, [
        apexGreeting_(lead.student_name),
        'Your free demo class' + apexAbout_(lead.course) + ' is on ' +
          Utilities.formatDate(lead.demo_at, APEX.timezone, "EEEE, d MMMM 'at' h:mm a") + ' IST.',
        lead.meet_link ? 'Join on Google Meet: ' + lead.meet_link : 'Address: ' + APEX.address,
        'Need another time? Reply to this email or call us.',
        apexSignature_()
      ].join('\n\n'));
    } catch (error) {
      apexSet_(job.workbook, lead.request_id, {demo_reminder: ''});
      job.errors.push('Demo reminder for ' + lead.request_id + ': ' + error.message);
    }
  }
}

function apexFollowUps_(job, leads) {
  const hour = Number(Utilities.formatDate(job.now, APEX.timezone, 'H'));
  const daytime = hour >= APEX.emailHours[0] && hour < APEX.emailHours[1];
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
      apexSend_(job, email, 'Your course enquiry | ' + APEX.name, [
        apexGreeting_(name),
        'You asked us' + apexAbout_(course) + '. ' + messages[due],
        apexSignature_(),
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

function apexCanEmail_() {
  return MailApp.getRemainingDailyQuota() > APEX.reservedEmails;
}

function apexSend_(job, to, subject, body) {
  MailApp.sendEmail({to, subject, body, name: APEX.name, replyTo: job.owner});
}

function apexGreeting_(name) {
  // Anyone can type a name into the form, so never repeat links or addresses from it in an email.
  return name && name.length <= 60 && !/[\/@:]|www|\.\w/i.test(name) ? 'Hello ' + name + ',' : 'Hello,';
}

function apexAbout_(course) {
  return course && course !== 'Help me choose a course' ? ' about ' + course : ' about our courses';
}

function apexSignature_() {
  return APEX.name + '\nPhone: ' + APEX.phone + '\nWhatsApp: ' + APEX.whatsapp;
}

function apexTime_(date) {
  return Utilities.formatDate(date, APEX.timezone, 'yyyy-MM-dd HH:mm');
}
