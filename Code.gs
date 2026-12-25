const ENQUIRY_COLUMNS = ['received_at', 'request_id', 'student_name', 'mobile', 'course', 'question'];
const SETTINGS_TAB = 'Site Settings';
const CLIENT = 'CLIENT_';    // Script property of one client website: CLIENT_<its token> = its Sheet
const NO_SHEET = 'waiting'; // The client has not given a Sheet yet.

function doPost(event) {
  const raw = event && event.postData && event.postData.contents;
  if (!raw || raw.length > 500000) return reply_({ok: false, error: 'invalid_body'});

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return reply_({ok: false, error: 'invalid_json'});
  }
  if (!body || typeof body !== 'object') return reply_({ok: false, error: 'invalid_body'});

  const settings = PropertiesService.getScriptProperties();
  const token = settings.getProperty('WEBHOOK_TOKEN');
  let sheetId = settings.getProperty('SPREADSHEET_ID');
  if (['admin_list', 'admin_update', 'admin_load_settings', 'admin_save_settings'].includes(body.action)) {
    return apexAdminRequest_(body, settings, sheetId);
  }
  if (raw.length > (body.action === 'store_put' ? 500000 : body.action === 'save_story' ? 200000 : 12000)) return reply_({ok: false, error: 'invalid_body'});
  if (!token || !sheetId) return reply_({ok: false, error: 'setup_required'});
  if (body.token !== token) {
    // One script can also serve the websites of clients. Each has its own token and its own Sheet.
    sheetId = /^[a-f0-9]{32,}$/.test(body.token) ? settings.getProperty(CLIENT + body.token) : null;
    if (sheetId === null) return reply_({ok: false, error: 'unauthorized'});
  }
  if (body.action === 'use_sheet') return reply_(apexUseSheet_(body.token === token ? 'SPREADSHEET_ID' : CLIENT + body.token, body.sheet_id));
  if (sheetId === NO_SHEET) {
    return reply_(body.action === 'status' ? {ok: true, status: {account: Session.getEffectiveUser().getEmail(), sheet: ''}} : {ok: false, error: 'sheet_required'});
  }
  const panel = {
    store_get: workbook => apexStore_(workbook, body), store_put: workbook => apexStore_(workbook, body),
    save_story: workbook => apexSaveStory_(workbook, body.story), status: apexStatus_,
    panel_list: workbook => apexPanelList_(workbook, body), panel_update: workbook => apexPanelUpdate_(workbook, body)
  }[body.action];
  if (panel) return reply_(panel(SpreadsheetApp.openById(sheetId)));

  if (body.action === 'site_profile') return reply_(apexPublicProfile_(SpreadsheetApp.openById(sheetId)));

  const fields = ['request_id', 'student_name', 'mobile', 'course', 'question'];
  const limits = [100, 150, 40, 200, 2000];
  const values = fields.map(key => typeof body[key] === 'string' ? body[key].trim() : '');
  const invalidFields = fields.filter((key, index) =>
    !values[index] || values[index].length > limits[index]);
  if (invalidFields.length) {
    return reply_({ok: false, error: 'invalid_fields', fields: invalidFields});
  }

  const studentEmail = typeof body.student_email === 'string' ? body.student_email.trim() : '';
  if (body.student_email != null &&
      (typeof body.student_email !== 'string' || (studentEmail && !validStudentReplyEmail_(studentEmail)))) {
    return reply_({ok: false, error: 'invalid_student_email'});
  }
  const requestId = values[0];
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(requestId)) {
    return reply_({ok: false, error: 'invalid_request_id'});
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return reply_({ok: false, error: 'busy', retryable: true});
  try {
    const workbook = SpreadsheetApp.openById(sheetId);
    const sheet = workbook.getSheetByName('Enquiries') || workbook.insertSheet('Enquiries');
    const lastRow = sheet.getLastRow();
    if (!lastRow) sheet.appendRow(ENQUIRY_COLUMNS);
    if (lastRow && sheet.getRange(1, 1, 1, ENQUIRY_COLUMNS.length)
      .getDisplayValues()[0].some((value, index) => value !== ENQUIRY_COLUMNS[index])) {
      return reply_({ok: false, error: 'unexpected_sheet_headers'});
    }
    if (lastRow > 1 && sheet.getRange(2, 2, lastRow - 1, 1)
      .createTextFinder(requestId).matchCase(true).matchEntireCell(true).findNext()) {
      return reply_({ok: true, request_id: requestId, duplicate: true});
    }

    // Force literal text, including leading zeroes and spreadsheet formula characters.
    // Queue first so a retry can finish saving the enquiry if the append fails.
    if (studentEmail && body.demo_follow_up === true) {
      queueUnbookedFollowUp_(workbook, requestId, studentEmail, values[1], values[3]);
    }
    if (studentEmail) queueStudentReply_(workbook, requestId, studentEmail, values[1], values[3]);
    sheet.appendRow([new Date(), ...values.map(value => "'" + value)]);
    SpreadsheetApp.flush();
    return reply_({ok: true, request_id: requestId, duplicate: false});
  } catch {
    return reply_({ok: false, error: 'storage_error'});
  } finally {
    lock.releaseLock();
  }
}

function reply_(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function apexAdminRequest_(body, settings, sheetId) {
  const credential = settings.getProperty('APEX_ADMIN_TOKEN');
  if (!sheetId || !credential || credential.length < 32 || body.admin_token !== credential) {
    return reply_({ok: false, error: 'Admin Sheet access is unavailable.'});
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return reply_({ok: false, error: 'The Sheet is busy. Try again.'});
  try {
    const workbook = SpreadsheetApp.openById(sheetId);
    if (body.action === 'admin_load_settings') {
      return reply_({ok: true, settings: apexAdminRows_(workbook.getSheetByName(SETTINGS_TAB), 1).join('')});
    }
    if (body.action === 'admin_save_settings') return apexSaveSettings_(workbook, body.settings);

    const sheet = workbook.getSheetByName('Enquiries');
    if (!sheet || sheet.getLastRow() < 2) return reply_({ok: true, rows: [], more: false});
    // A new sheet has only the enquiry columns, so add the follow-up columns the admin panel uses.
    if (sheet.getLastColumn() === ENQUIRY_COLUMNS.length) {
      sheet.getRange(1, 7, 1, 3).setValues([['follow_up_status', 'assigned_to', 'next_follow_up']]);
    }
    const headers = sheet.getRange(1, 1, 1, 9).getDisplayValues()[0];
    const expected = [...ENQUIRY_COLUMNS, 'follow_up_status', 'assigned_to', 'next_follow_up'];
    if (headers.some((value, index) => value !== expected[index])) {
      return reply_({ok: false, error: 'The Enquiries tab does not have the expected columns.'});
    }
    const replies = workbook.getSheetByName('Student Reply Queue');
    const contacts = new Map(apexAdminRows_(replies, 5).map((row, index) => [row[0], {email: row[1], row: index + 2}]));
    const rows = apexAdminRows_(sheet, 15);
    const timezone = workbook.getSpreadsheetTimeZone();
    const dates = sheet.getRange(2, 9, rows.length, 1).getValues();
    const describe = (row, index) => {
      const [received, id, name, mobile, course, details, status, counsellor, next,
        , demoStatus, demoDate, calendarStatus, meet, calendarEvent] = row;
      const date = dates[index][0];
      const nextDate = date instanceof Date ? Utilities.formatDate(date, timezone, 'yyyy-MM-dd') : '';
      return {received, id, name, mobile, course, details, status, counsellor, next, nextDate,
        demoStatus, demoDate, calendarStatus, meet, calendarEvent, email: contacts.get(id)?.email || ''};
    };
    if (body.action === 'admin_list') {
      const query = String(body.query || '').trim().toLowerCase().slice(0, 200);
      const offset = Math.max(0, Number(body.offset) || 0);
      const matches = rows.map(describe).reverse().filter(row => row.id &&
        [row.name, row.email, row.mobile, row.course, row.id].some(value => value.toLowerCase().includes(query)));
      return reply_({ok: true, rows: matches.slice(offset, offset + 25), more: matches.length > offset + 25});
    }

    const index = rows.findIndex(row => row[1] === body.id && row[1]);
    if (index < 0) return reply_({ok: false, error: 'Enquiry could not be found.'});
    const current = describe(rows[index], index);
    const fields = ['name', 'mobile', 'course', 'details', 'status', 'counsellor', 'email'];
    const limits = [150, 40, 200, 2000, 40, 150, 254];
    if (!body.original || [...fields, 'nextDate'].some(key => body.original[key] !== current[key])) {
      return reply_({ok: false, error: 'This enquiry changed. Search again before editing.'});
    }
    const values = fields.map(key => typeof body[key] === 'string' ? body[key].trim() : '');
    if (values.some((value, i) => value.length > limits[i]) || !values[0] || !values[2] ||
        !/^\+?[0-9 ()-]+$/.test(values[1]) || !/^[0-9]{7,15}$/.test(values[1].replace(/\D/g, '')) ||
        (values[6] && !validStudentReplyEmail_(values[6]))) {
      return reply_({ok: false, error: 'Check the name, phone, course and email fields.'});
    }
    const [name, mobile, course, details, status, counsellor, email] = values;
    if (status !== current.status && !['New', 'Contacted', 'Closed', 'Cold', 'Opted Out', 'Enrolled'].includes(status)) {
      return reply_({ok: false, error: 'Choose a valid status.'});
    }
    let nextDate = '';
    if (body.nextDate !== current.nextDate && body.nextDate) {
      if (typeof body.nextDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.nextDate)) {
        return reply_({ok: false, error: 'Enter a valid next follow-up date.'});
      }
      nextDate = Utilities.parseDate(body.nextDate, timezone, 'yyyy-MM-dd');
      if (Utilities.formatDate(nextDate, timezone, 'yyyy-MM-dd') !== body.nextDate) {
        return reply_({ok: false, error: 'Enter a valid next follow-up date.'});
      }
    }
    const contact = contacts.get(body.id);
    if (!contact && email) {
      const queue = replies || workbook.insertSheet('Student Reply Queue');
      if (!queue.getLastRow()) queue.appendRow(STUDENT_REPLY_HEADERS);
      queue.appendRow(["'" + body.id, "'" + email, "'" + name, "'" + course, 'Added by owner']);
    } else if (contact) {
      replies.getRange(contact.row, 2, 1, 3).setValues([[email, name, course].map(apexAdminLiteral_)]);
    }
    const followUps = workbook.getSheetByName('Demo Follow-up Queue');
    const queueIndex = apexAdminRows_(followUps, 4).findIndex(row => row[0] === body.id);
    if (queueIndex >= 0) {
      followUps.getRange(queueIndex + 2, 2, 1, 3).setValues([[email, name, course].map(apexAdminLiteral_)]);
    }
    sheet.getRange(index + 2, 3, 1, 6).setValues([[name, mobile, course, details, status, counsellor].map(apexAdminLiteral_)]);
    if (body.nextDate !== current.nextDate) sheet.getRange(index + 2, 9).setValue(nextDate);
    SpreadsheetApp.flush();
    return reply_({ok: true});
  } catch {
    return reply_({ok: false, error: 'Could not complete the Sheet operation. Reload the enquiry and check its values.'});
  } finally {
    lock.releaseLock();
  }
}

// A cell holds at most 50,000 characters, so split the settings (mostly the QR image) over rows.
function apexSaveSettings_(workbook, settings) {
  if (typeof settings !== 'string' || !settings) return reply_({ok: false, error: 'Invalid settings.'});
  const sheet = workbook.getSheetByName(SETTINGS_TAB) || workbook.insertSheet(SETTINGS_TAB);
  const chunks = settings.match(/[\s\S]{1,45000}/g).map(chunk => ["'" + chunk]);
  const previousRows = sheet.getLastRow() - 1;
  sheet.getRange(1, 1).setValue('Website settings. Edit these in the admin panel, not here.');
  sheet.getRange(2, 1, chunks.length, 1).setValues(chunks);
  if (previousRows > chunks.length) {
    sheet.getRange(2 + chunks.length, 1, previousRows - chunks.length, 1).clearContent();
  }
  SpreadsheetApp.flush();
  return reply_({ok: true});
}

function apexAdminRows_(sheet, width) {
  const count = sheet ? sheet.getLastRow() - 1 : 0;
  return count > 0 ? sheet.getRange(2, 1, count, width).getDisplayValues() : [];
}

function apexAdminLiteral_(value) {
  return value ? "'" + value : '';
}
