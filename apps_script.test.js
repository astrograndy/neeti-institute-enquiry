// Run with: node --test
// Runs Code.gs and Automation.gs against a small stand-in for Google, so no real email is ever sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const DAY = 86400000;
const source = ['Code.gs', 'Automation.gs'].map(name => fs.readFileSync(path.join(__dirname, name), 'utf8')).join('\n');

function format(date, zone, pattern) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).map(({type, value}) => [type, value]));
  if (pattern === 'H') return String(Number(parts.hour));
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return pattern === 'yyyy-MM-dd' ? day : `${day} ${parts.hour}:${parts.minute}`;
}

class Range {
  constructor(sheet, row, column, height = 1, width = 1) { Object.assign(this, {sheet, row, column, height, width}); }
  getValues() {
    return Array.from({length: this.height}, (_, r) => Array.from({length: this.width}, (_, c) =>
      this.sheet.data[this.row - 1 + r]?.[this.column - 1 + c] ?? ''));
  }
  getDisplayValues() {
    return this.getValues().map(row => row.map(value => value instanceof Date ? format(value, 'Asia/Kolkata', '') : String(value)));
  }
  setValues(values) {
    assert.equal(values.length, this.height);
    values.forEach((row, r) => {
      assert.equal(row.length, this.width);
      row.forEach((value, c) => {
        const cells = this.sheet.data[this.row - 1 + r] ??= [];
        cells[this.column - 1 + c] = typeof value === 'string' && value.startsWith("'") ? value.slice(1) : value;
      });
    });
    return this;
  }
  setValue(value) { return this.setValues([[value]]); }
  createTextFinder(text) {
    const finder = {matchCase: () => finder, matchEntireCell: () => finder,
      findNext: () => this.getValues().flat().includes(text) || null};
    return finder;
  }
  setFontWeight() { return this; }
  setDataValidation() { return this; }
  setNumberFormat() { return this; }
}

class Sheet {
  constructor(name) { this.name = name; this.data = []; }
  getName() { return this.name; }
  getLastRow() { return this.data.findLastIndex(row => row?.some(value => value !== '' && value != null)) + 1; }
  getLastColumn() { return Math.max(0, ...this.data.map(row => row.length)); }
  getMaxRows() { return 1000; }
  setFrozenRows() {}
  getRange(...position) { return new Range(this, ...position); }
  hideSheet() {}
  appendRow(row) { this.getRange(this.getLastRow() + 1, 1, 1, row.length).setValues([row]); }
}

const CLIENT_SHEET = 'client-sheet-0123456789abcdef';

function google() {
  const world = {now: Date.parse('2027-01-04T10:00:00+05:30'), quota: 100, emails: [], events: new Map(), triggers: [],
    sheets: {}, properties: {}, failEmail: false};
  class Clock extends Date {
    constructor(...values) { super(...(values.length ? values : [world.now])); }
    static [Symbol.hasInstance](value) { return Object.prototype.toString.call(value) === '[object Date]'; }
  }
  const workbook = {
    getId: () => 'sheet-id', getName: () => 'My sheet', getUrl: () => 'https://sheet.invalid', setSpreadsheetTimeZone() {},
    getSpreadsheetTimeZone: () => 'Asia/Kolkata',
    getSheetByName: name => world.sheets[name] || null,
    insertSheet: name => (world.sheets[name] = new Sheet(name))
  };
  // A second Sheet that a client shared with this account.
  world.clientSheets = {};
  const clientBook = {...workbook, getName: () => 'Client sheet', getOwner: () => ({getEmail: () => 'client@example.com'}),
    getSheetByName: name => world.clientSheets[name] || null, insertSheet: name => (world.clientSheets[name] = new Sheet(name))};
  const open = id => {
    if (id === CLIENT_SHEET) return clientBook;
    if (id !== 'sheet-id') throw new Error('You do not have permission');
    return workbook;
  };
  const lock = {tryLock: () => true, waitLock() {}, releaseLock() {}};
  const validation = {requireValueInList: () => validation, build: () => null};
  const context = vm.createContext({
    Date: Clock, console: {log() {}},
    SpreadsheetApp: {openById: id => open(id), getActiveSpreadsheet: () => workbook, flush() {}, newDataValidation: () => validation},
    LockService: {getScriptLock: () => lock, getUserLock: () => lock},
    PropertiesService: {getScriptProperties: () => ({
      getProperty: key => world.properties[key] ?? null, setProperty: (key, value) => { world.properties[key] = value; }, getProperties: () => ({...world.properties})
    })},
    ContentService: {MimeType: {JSON: 'json'}, createTextOutput: text => ({setMimeType: () => text})},
    Session: {getEffectiveUser: () => ({getEmail: () => 'owner@example.com'})},
    ScriptApp: {
      getProjectTriggers: () => [...world.triggers],
      deleteTrigger: trigger => world.triggers.splice(world.triggers.indexOf(trigger), 1),
      newTrigger: name => ({timeBased: () => ({everyMinutes: () => ({create: () => world.triggers.push({getHandlerFunction: () => name})})})})
    },
    MailApp: {
      getRemainingDailyQuota: () => world.quota,
      sendEmail: message => {
        if (world.failEmail && message.to !== 'owner@example.com') throw new Error('mail down');
        world.quota--;
        world.emails.push(message);
      }
    },
    Calendar: {Events: {
      list: calendar => { world.calendar = calendar; },
      insert: (event, calendar, options) => {
        world.calendar = calendar;
        if (world.events.has(event.id)) throw new Error('The requested identifier already exists.');
        assert.match(event.id, /^[a-v0-9]{5,}$/);
        assert.equal(options.conferenceDataVersion, 1);
        const saved = {...event, hangoutLink: event.conferenceData && 'https://meet.invalid/abc'};
        world.events.set(event.id, saved);
        return saved;
      },
      patch: (event, _calendar, id) => {
        const saved = {...world.events.get(id), ...event};
        world.events.set(id, saved);
        return saved;
      },
      remove: (_calendar, id) => {
        if (world.events.get(id).status === 'cancelled') throw new Error('Resource has been deleted');
        world.events.get(id).status = 'cancelled';
      }
    }},
    Utilities: {
      DigestAlgorithm: {SHA_1: 'sha1'}, getUuid: () => crypto.randomUUID(), formatDate: format,
      parseDate: text => new Date(text.replace(' ', 'T') + ':00+05:30'),
      computeDigest: (_, text) => [...new Int8Array(crypto.createHash('sha1').update(text).digest())]
    }
  });
  vm.runInContext(source, context);
  context.setUpInstitute();
  world.story = answers => {
    for (const [key, value] of Object.entries(answers)) world.sheets['Institute Story'].data.find(row => row[3] === key)[1] = value;
  };
  world.story({name: 'Sharma Classes', courses: 'Spoken English\nTally, GST & Excel', phone: '98765 43210',
    address: 'Main Road, Ranchi', brochure: 'https://files.invalid/brochure.pdf'});
  world.run = () => context.apexAutomation();
  world.after = days => { world.now += days * DAY; world.run(); };
  world.enquire = (id, extra = {}) => JSON.parse(context.doPost({postData: {contents: JSON.stringify({
    token: world.properties.WEBHOOK_TOKEN, request_id: id, student_name: 'Asha', mobile: '9876543210', course: 'Spoken English',
    question: 'Preferred learning mode: Online Classes (Google Meet)', ...extra
  })}}));
  const columns = world.sheets.Enquiries.data[0];
  const row = id => world.sheets.Enquiries.data.find(values => values[1] === id);
  world.get = (id, name) => row(id)[columns.indexOf(name)] ?? '';
  world.set = (id, name, value) => { row(id)[columns.indexOf(name)] = value; };
  world.to = address => world.emails.filter(message => message.to === address);
  world.queue = (tab, id) => world.sheets[tab].data.find(values => values[0] === id);
  world.context = context;
  return world;
}

const EMAIL = {student_email: 'asha@example.com'};
const CONSENT = {...EMAIL, demo_follow_up: true};

test('setup can be run twice without changing tokens or adding timers', () => {
  const world = google();
  const before = {...world.properties};
  world.context.setUpInstitute();
  assert.deepEqual(world.properties, before);
  assert.equal(world.triggers.length, 1);
  assert.ok(before.WEBHOOK_TOKEN.length >= 32 && before.WEBHOOK_TOKEN !== before.APEX_ADMIN_TOKEN);
});

test('a new enquiry alerts the owner and emails the student once', () => {
  const world = google();
  assert.equal(world.enquire('a', EMAIL).ok, true);
  assert.equal(world.enquire('a', EMAIL).duplicate, true);
  world.run();
  world.run();
  assert.equal(world.to('owner@example.com').length, 1);
  assert.match(world.to('owner@example.com')[0].body, /wa\.me\/919876543210/);
  assert.equal(world.to('asha@example.com').length, 1);
  assert.match(world.to('asha@example.com')[0].body, /brochure\.pdf/);
  assert.equal(world.get('a', 'follow_up_status'), 'New');
});

test('a phone-only enquiry still alerts the owner', () => {
  const world = google();
  world.enquire('a');
  world.run();
  assert.equal(world.emails.length, 1);
  assert.equal(world.emails[0].to, 'owner@example.com');
});

test('follow-ups go out on days 1, 3 and 7 and then the lead turns cold', () => {
  const world = google();
  world.enquire('a', CONSENT);
  world.run();
  const counts = [];
  for (let day = 1; day <= 9; day++) { world.after(1); counts.push(world.to('asha@example.com').length - 1); }
  assert.deepEqual(counts, [1, 1, 2, 2, 2, 2, 3, 3, 3]);
  assert.equal(world.get('a', 'follow_up_status'), 'Cold');
  assert.equal(world.to('owner@example.com').filter(message => /Cold/.test(message.subject)).length, 1);
});

test('follow-ups need consent and wait for daytime', () => {
  const world = google();
  world.enquire('no', EMAIL);
  world.enquire('yes', {...CONSENT, student_email: 'ravi@example.com'});
  world.run();
  world.after(1.5); // 10 PM
  assert.equal(world.to('ravi@example.com').length, 1);
  world.after(0.5); // 10 AM
  assert.equal(world.to('ravi@example.com').length, 2);
  assert.equal(world.to('asha@example.com').length, 1);
});

for (const [name, value] of [['follow_up_status', 'Opted Out'], ['follow_up_status', 'Enrolled'], ['demo_status', 'Confirmed']]) {
  test(`follow-ups stop when ${name} is ${value}`, () => {
    const world = google();
    world.enquire('a', CONSENT);
    world.run();
    world.set('a', name, value);
    world.after(1);
    world.after(7);
    assert.equal(world.to('asha@example.com').length, 1);
    assert.match(world.queue('Demo Follow-up Queue', 'a')[4], /^Stopped/);
    assert.notEqual(world.get('a', 'follow_up_status'), 'Cold');
  });
}

test('contacted leads and leads with a planned call are not turned cold', () => {
  const world = google();
  world.enquire('a');
  world.enquire('b');
  world.run();
  world.set('a', 'follow_up_status', 'Contacted');
  world.set('b', 'next_follow_up', new Date(world.now + 20 * DAY));
  world.after(9);
  assert.equal(world.get('a', 'follow_up_status'), 'Contacted');
  assert.equal(world.get('b', 'follow_up_status'), 'New');
});

test('a demo is booked only after the owner confirms it, then moved and cancelled', () => {
  const world = google();
  world.enquire('a', {...EMAIL, question: 'Hi\nPreferred learning mode: Online Classes (Google Meet)\nFree demo requested: 2027-01-10 11:00 IST'});
  world.run();
  assert.equal(world.get('a', 'demo_status'), 'Requested');
  assert.equal(world.events.size, 0);

  world.set('a', 'demo_status', 'Confirmed');
  world.run();
  world.run();
  const [event] = world.events.values();
  assert.equal(event.start.dateTime, '2027-01-10T05:30:00.000Z');
  assert.equal(event.attendees[0].email, 'asha@example.com');
  assert.equal(world.get('a', 'calendar_status'), 'Booked 2027-01-10 11:00');
  assert.equal(world.get('a', 'meet_link'), 'https://meet.invalid/abc');

  world.set('a', 'demo_at', new Date('2027-01-11T11:00:00+05:30'));
  world.run();
  assert.equal(world.events.size, 1);
  assert.equal([...world.events.values()][0].start.dateTime, '2027-01-11T05:30:00.000Z');
  assert.equal(world.get('a', 'meet_link'), 'https://meet.invalid/abc');

  world.set('a', 'demo_status', 'Cancelled');
  world.run();
  assert.equal([...world.events.values()][0].status, 'cancelled');
  world.set('a', 'demo_status', 'Confirmed');
  world.run();
  assert.equal([...world.events.values()][0].status, 'confirmed');
});

test('cancelling a demo already deleted in Google Calendar is not an error', () => {
  const world = google();
  world.enquire('a');
  world.run();
  world.set('a', 'demo_at', new Date(world.now + DAY));
  world.set('a', 'demo_status', 'Confirmed');
  world.run();
  assert.match(world.get('a', 'calendar_status'), /call the student/);
  [...world.events.values()][0].status = 'cancelled';
  world.set('a', 'demo_status', 'Cancelled');
  world.run();
  assert.equal(world.get('a', 'calendar_status'), 'Cancelled');
});

test('everything except demo bookings works without the Calendar service', () => {
  const world = google();
  const calendar = world.context.Calendar;
  delete world.context.Calendar;
  world.context.setUpInstitute();
  world.enquire('a', EMAIL);
  world.run();
  world.set('a', 'demo_at', new Date(world.now + 2 * DAY));
  world.set('a', 'demo_status', 'Confirmed');
  world.run();
  assert.equal(world.emails.length, 2);
  assert.match(world.get('a', 'calendar_status'), /Calendar API/);
  world.context.Calendar = calendar;
  world.run();
  assert.match(world.get('a', 'calendar_status'), /^Booked/);
});

test('the student gets one reminder in the last 24 hours', () => {
  const world = google();
  world.enquire('a', EMAIL);
  world.run();
  world.set('a', 'demo_status', 'Confirmed');
  world.set('a', 'demo_at', new Date(world.now + 3 * DAY));
  world.run();
  world.after(1);
  assert.equal(world.to('asha@example.com').length, 2);
  world.after(1.5);
  world.run();
  assert.equal(world.to('asha@example.com').length, 3);
  assert.match(world.to('asha@example.com')[2].subject, /^Reminder/);
  assert.match(world.to('asha@example.com')[2].body, /meet\.invalid/);
});

test('unusable demo dates are explained in the sheet', () => {
  const world = google();
  world.enquire('a');
  world.run();
  world.set('a', 'demo_status', 'Confirmed');
  world.run();
  assert.match(world.get('a', 'calendar_status'), /Enter demo_at/);
  world.set('a', 'demo_at', new Date(world.now - DAY));
  world.run();
  assert.match(world.get('a', 'calendar_status'), /past/);
  assert.equal(world.events.size, 0);
});

test('old rows copied from another sheet are left alone', () => {
  const world = google();
  world.sheets.Enquiries.appendRow([new Date(world.now - 30 * DAY), 'old', 'Old', '9876543210', 'Spoken English', 'Hi']);
  world.run();
  world.after(1);
  assert.equal(world.emails.length, 0);
  assert.equal(world.get('old', 'follow_up_status'), '');
});

test('failed emails are retried, reported and then given up', () => {
  const world = google();
  world.enquire('a', EMAIL);
  world.failEmail = true;
  for (let attempt = 0; attempt < 3; attempt++) assert.throws(world.run, /mail down/);
  assert.equal(world.queue('Student Reply Queue', 'a')[4], 'Failed');
  world.run();
});

test('student emails stop before the daily limit so owner alerts still go out', () => {
  const world = google();
  world.quota = 20;
  world.enquire('a', EMAIL);
  world.run();
  assert.deepEqual(world.emails.map(message => message.to), ['owner@example.com']);
  world.quota = 100;
  world.run();
  assert.equal(world.to('asha@example.com').length, 1);
});

test('the form cannot be used to send links or repeated emails to strangers', () => {
  const world = google();
  world.enquire('a', {...EMAIL, student_name: 'Win at http://evil.example'});
  world.enquire('b', EMAIL);
  world.run();
  assert.equal(world.to('asha@example.com').length, 1);
  assert.doesNotMatch(world.to('asha@example.com')[0].body, /evil/);
});

test('the admin panel can edit an enquiry after the automation has run', () => {
  const world = google();
  world.enquire('a', CONSENT);
  world.run();
  const call = body => JSON.parse(world.context.doPost({postData: {contents: JSON.stringify(
    {admin_token: world.properties.APEX_ADMIN_TOKEN, ...body})}}));
  const [original] = call({action: 'admin_list'}).rows;
  assert.equal(original.status, 'New');
  assert.equal(call({action: 'admin_update', ...original, original, status: 'Contacted', email: 'new@example.com'}).ok, true);
  world.after(1);
  assert.equal(world.to('new@example.com').length, 1);
});

test('every message uses the details from the story', () => {
  const world = google();
  world.enquire('a', EMAIL);
  world.run();
  const [message] = world.to('asha@example.com');
  assert.equal(message.name, 'Sharma Classes');
  assert.match(message.body, /Sharma Classes\nPhone: 98765 43210\nWhatsApp: https:\/\/wa\.me\/919876543210/);
  assert.doesNotMatch(source, /Apex Skill Academy|Hazaribagh|8002471685/);
});

test('the website gets public details only, and only with the token', () => {
  const world = google();
  world.story({counsellors: 'Asha asha@staff.example', admin_email: 'boss@example.com', fee_link: 'https://pay.invalid'});
  const ask = token => JSON.parse(world.context.doPost({postData: {contents: JSON.stringify({action: 'site_profile', token})}}));
  assert.equal(ask('wrong').ok, false);
  const {profile} = ask(world.properties.WEBHOOK_TOKEN);
  assert.deepEqual(profile.courses, ['Spoken English', 'Tally, GST & Excel']);
  assert.doesNotMatch(JSON.stringify(profile), /asha|boss|pay\.invalid/);
});

test('student emails wait until the story is filled in, but the owner is alerted', () => {
  const world = google();
  world.story({name: ''});
  world.enquire('a', EMAIL);
  world.run();
  assert.deepEqual(world.emails.map(message => message.to), ['owner@example.com']);
  assert.match(world.emails[0].body, /Institute Story tab: name/);
  world.story({name: 'Sharma Classes'});
  world.run();
  assert.equal(world.to('asha@example.com').length, 1);
});

test('running setup again keeps the story', () => {
  const world = google();
  const before = JSON.stringify(world.sheets['Institute Story'].data);
  world.context.setUpInstitute();
  assert.equal(JSON.stringify(world.sheets['Institute Story'].data), before);
});

test('counsellors take turns and are told about their own leads', () => {
  const world = google();
  world.story({counsellors: 'Asha asha@staff.example\nRavi <ravi@staff.example>', admin_email: 'boss@example.com'});
  for (const id of ['a', 'b', 'c']) world.enquire(id, {student_name: 'Student ' + id});
  world.run();
  assert.deepEqual(['a', 'b', 'c'].map(id => world.get(id, 'assigned_to')), ['Asha', 'Ravi', 'Asha']);
  assert.equal(world.to('boss@example.com').length, 1);
  assert.match(world.to('ravi@staff.example')[0].body, /Student b/);
  assert.doesNotMatch(world.to('ravi@staff.example')[0].body, /Student a/);
});

test('a sales demo never emails the address typed into the form', () => {
  const world = google();
  world.story({demo_student_email: 'seller@example.com'});
  world.enquire('a', CONSENT);
  world.run();
  world.after(1);
  world.set('a', 'demo_at', new Date(world.now + 2 * DAY));
  world.set('a', 'demo_status', 'Confirmed');
  world.run();
  assert.equal(world.to('asha@example.com').length, 0);
  assert.equal(world.to('seller@example.com').length, 3);
  assert.equal([...world.events.values()][0].attendees[0].email, 'seller@example.com');
  assert.match(world.to('owner@example.com')[0].body, /SALES DEMO MODE/);
});

test('attended students get the fee link and admission form once', () => {
  const world = google();
  world.enquire('a', EMAIL);
  world.run();
  world.set('a', 'demo_status', 'Attended');
  world.run();
  assert.equal(world.to('asha@example.com').length, 1);
  world.story({fee_link: 'https://pay.invalid/x', admission_form: 'https://form.invalid/y'});
  world.run();
  world.run();
  assert.equal(world.to('asha@example.com').length, 2);
  assert.match(world.to('asha@example.com')[1].body, /form\.invalid\/y[^]*pay\.invalid\/x/);
});

test('missed demos are nudged on days 1 and 3 only', () => {
  const world = google();
  world.enquire('a', EMAIL);
  world.run();
  world.set('a', 'demo_at', new Date(world.now));
  world.set('a', 'demo_status', 'Missed');
  const counts = [];
  for (let day = 1; day <= 6; day++) { world.after(1); counts.push(world.to('asha@example.com').length - 1); }
  assert.deepEqual(counts, [1, 1, 2, 2, 2, 2]);
});

test('course, teacher and review lines are split into their parts', () => {
  const world = google();
  world.story({courses: 'Spoken English | Speak, listen and read | 3 months | ₹3,000\nTally', teachers: 'Neha | 8 years',
    reviews: 'Good, clear; I liked it | Ravi\nHelpful', photos: 'https://x.invalid/a.jpg\nnot a link'});
  const {profile} = JSON.parse(world.context.doPost({postData: {contents: JSON.stringify(
    {action: 'site_profile', token: world.properties.WEBHOOK_TOKEN})}}));
  assert.deepEqual(profile.courses, ['Spoken English', 'Tally']);
  assert.deepEqual(profile.course_details[0], {name: 'Spoken English', about: 'Speak, listen and read', duration: '3 months', fee: '₹3,000'});
  assert.deepEqual(profile.teachers, [{name: 'Neha', about: '8 years'}]);
  assert.deepEqual(profile.reviews, [{text: 'Good, clear; I liked it', name: 'Ravi'}, {text: 'Helpful', name: ''}]);
  assert.deepEqual(profile.photos, ['https://x.invalid/a.jpg']);
});

test('setup asks for every permission and says whether Calendar works', () => {
  const world = google();
  const lines = [];
  let asked = 0;
  world.context.console = {log: text => lines.push(text)};
  world.context.ScriptApp.AuthMode = {FULL: 'FULL'};
  world.context.ScriptApp.requireAllScopes = () => { asked++; };
  world.context.Calendar.Events.list = () => ({});
  world.context.setUpInstitute();
  assert.equal(asked, 1);
  assert.ok(lines.includes('Calendar is ready.'));
  world.context.Calendar.Events.list = () => { throw new Error('no permission'); };
  world.context.setUpInstitute();
  assert.ok(lines.includes('Calendar is NOT ready: no permission'));
});

test('booking, moving and cancelling a demo emails the student in the institute name', () => {
  const world = google();
  world.enquire('a', {...EMAIL, question: 'Hi\nPreferred learning mode: Online Classes (Google Meet)\nFree demo requested: 2027-01-10 11:00 IST'});
  world.run();
  const mail = () => world.to('asha@example.com');
  world.set('a', 'demo_status', 'Confirmed');
  world.failEmail = true;
  assert.throws(() => world.run());
  assert.doesNotMatch(world.get('a', 'calendar_status'), /^Booked/);
  world.failEmail = false;
  world.run();
  world.run();
  assert.equal(mail().length, 2);
  assert.match(mail()[1].subject, /^Your free demo class is confirmed/);
  assert.match(mail()[1].body, /2027-01-10 11:00 IST[^]*meet\.invalid\/abc/);
  assert.equal(mail()[1].name, mail()[0].name);
  assert.equal(world.events.size, 1);
  world.set('a', 'demo_at', new Date('2027-01-11T11:00:00+05:30'));
  world.run();
  assert.match(mail()[2].body, /2027-01-11 11:00 IST[^]*meet\.invalid\/abc/);
  world.set('a', 'demo_status', 'Cancelled');
  world.run();
  world.run();
  assert.equal(mail().length, 4);
  assert.match(mail()[3].subject, /cancelled/);
  assert.doesNotMatch(mail()[3].body, /meet\.invalid/);
});

test('a demo confirmed for the next day does not also get a reminder at once', () => {
  const world = google();
  world.enquire('a', EMAIL);
  world.run();
  world.set('a', 'demo_at', new Date(world.now + DAY / 2));
  world.set('a', 'demo_status', 'Confirmed');
  world.run();
  world.run();
  assert.equal(world.to('asha@example.com').length, 2);
});

test('the admin panel can update the story, but only with the token and never the sales demo address', () => {
  const world = google();
  const post = body => JSON.parse(world.context.doPost({postData: {contents: JSON.stringify(body)}}));
  const story = {name: 'New Name', courses: 'Tally | Accounts | 2 months | ₹3,000', demo_student_email: 'x@example.com', other: 'x', phone: '+91 90000 00000'};
  assert.equal(post({action: 'save_story', token: 'wrong', story}).ok, false);
  const result = post({action: 'save_story', token: world.context.PropertiesService.getScriptProperties().getProperty('WEBHOOK_TOKEN'), story});
  assert.deepEqual([...result.saved].sort(), ['courses', 'name', 'phone']);
  world.sheets['Institute Story'].data = world.sheets['Institute Story'].data.filter(row => row[3] !== 'calendar_id');
  post({action: 'save_story', token: world.properties.WEBHOOK_TOKEN, story: {calendar_id: 'team@example.com', email_note: 'Follow us'}});
  const value = key => String(world.sheets['Institute Story'].data.find(row => row[3] === key)[1]).replace(/^'/, '');
  assert.equal(value('name'), 'New Name');
  assert.equal(value('phone'), '+91 90000 00000');
  assert.equal(value('demo_student_email'), '');
});

test('the admin panel sees this Google account and can run a demo from start to finish', () => {
  const world = google();
  const post = body => JSON.parse(world.context.doPost({postData: {contents: JSON.stringify({token: world.properties.WEBHOOK_TOKEN, ...body})}}));
  world.story({calendar_id: 'team@example.com', email_note: 'Follow us on Instagram'});
  assert.deepEqual(post({action: 'status'}).status, {account: 'owner@example.com', sheet: 'My sheet', sheet_url: 'https://sheet.invalid', calendar: 'ready', emails_left: 100, timer: true});
  assert.equal(post({action: 'panel_list', token: 'wrong'}).ok, false);
  world.enquire('a', EMAIL);
  world.enquire('b');
  world.run();
  const list = post({action: 'panel_list'});
  assert.deepEqual(list.rows.map(row => row.id), ['b', 'a']);
  assert.equal(list.rows[1].email, 'asha@example.com');
  assert.equal(post({action: 'panel_list', query: 'asha@'}).rows.length, 1);
  assert.equal(post({action: 'panel_update', id: 'a', changes: {demo_status: 'Free'}}).ok, false);
  assert.equal(post({action: 'panel_update', id: 'a', changes: {demo_at: 'soon'}}).ok, false);
  assert.equal(post({action: 'panel_update', id: 'zzz', changes: {}}).ok, false);
  assert.equal(post({action: 'panel_update', id: 'a', changes: {demo_status: 'Confirmed', demo_at: '2027-01-10 11:00', mobile: '1'}}).ok, true);
  world.run();
  assert.equal(world.calendar, 'team@example.com');
  assert.equal(world.get('a', 'calendar_status'), 'Booked 2027-01-10 11:00');
  assert.equal(world.get('a', 'mobile').replace(/^'/, ''), '9876543210');
  assert.match(world.to('asha@example.com').at(-1).body, /Follow us on Instagram/);
  assert.match(post({action: 'panel_list'}).rows[1].meet, /meet/);
});

test('one script serves a client website with its own token, Sheet and email', () => {
  const world = google();
  const token = 'c'.repeat(64);
  world.properties['CLIENT_' + token] = 'waiting';
  const post = body => JSON.parse(world.context.doPost({postData: {contents: JSON.stringify({token, ...body})}}));
  const lead = {request_id: 'c1', student_name: 'Ravi', mobile: '9876543211', course: 'Maths', question: 'Hi', student_email: 'ravi@example.com'};
  assert.equal(post({token: 'd'.repeat(64), action: 'status'}).error, 'unauthorized');
  assert.equal(post({token: 'constructor', action: 'status'}).error, 'unauthorized');
  assert.deepEqual(post({action: 'status'}).status, {account: 'owner@example.com', sheet: ''});
  assert.equal(post(lead).error, 'sheet_required');
  assert.equal(post({action: 'use_sheet', sheet_id: 'x'}).error, 'invalid_sheet');
  assert.equal(post({action: 'use_sheet', sheet_id: 'not-shared-0123456789abcdef'}).error, 'sheet_not_shared');
  world.properties.SPREADSHEET_ID = CLIENT_SHEET;
  assert.equal(post({action: 'use_sheet', sheet_id: CLIENT_SHEET}).error, 'sheet_in_use');
  world.properties.SPREADSHEET_ID = 'sheet-id';
  assert.equal(post({action: 'use_sheet', sheet_id: CLIENT_SHEET}).status.sheet, 'Client sheet');
  assert.equal(post({action: 'save_story', story: {name: 'Sunrise', courses: 'Maths', phone: '90000 11111', address: 'Ranchi', admin_email: 'boss@example.com'}}).ok, true);
  world.enquire('own', EMAIL);
  assert.equal(post(lead).ok, true);
  assert.deepEqual(post({action: 'panel_list'}).rows.map(row => row.id), ['c1']);
  world.run();
  assert.equal(world.to('boss@example.com').length, 1);
  assert.equal(world.to('ravi@example.com')[0].name, 'Sunrise');
  assert.equal(world.to('ravi@example.com')[0].replyTo, 'boss@example.com');
  assert.equal(world.to('asha@example.com')[0].name, 'Sharma Classes');
  assert.ok(world.to('owner@example.com').every(message => !message.body.includes('Ravi')));
  world.properties.SPREADSHEET_ID = 'deleted-sheet'; // A broken Sheet stops only its own website.
  assert.equal(post({...lead, request_id: 'c2'}).ok, true);
  assert.throws(() => world.run(), /Main Sheet/);
  assert.equal(world.to('boss@example.com').length, 2);
});

test('running setup again rewords the questions of an older story tab and keeps its answers', () => {
  const world = google();
  const row = () => world.sheets['Institute Story'].data.find(values => values[3] === 'name');
  row()[0] = 'Old question';
  world.context.setUpInstitute();
  assert.deepEqual([row()[0], row()[1]], ['Our institute is called', 'Sharma Classes']);
  assert.equal(world.sheets['Institute Story'].data.filter(values => values[3] === 'name').length, 1);
});

test('the Sheet keeps website details and pictures for hosting without a disk', () => {
  const world = google();
  const post = body => JSON.parse(world.context.doPost({postData: {contents: JSON.stringify({token: world.properties.WEBHOOK_TOKEN, ...body})}}));
  assert.deepEqual(post({action: 'store_get', name: 'site'}), {ok: true, text: null});
  const long = '{"a":"' + '=+₹'.repeat(40000) + '"}';
  assert.equal(post({action: 'store_put', name: 'site', text: long}).ok, true);
  assert.equal(post({action: 'store_put', name: 'file-ab12.png', text: '+/='}).ok, true);
  assert.equal(post({action: 'store_get', name: 'site'}).text, long);
  assert.equal(post({action: 'store_put', name: 'site', text: '{}'}).ok, true);
  assert.equal(post({action: 'store_get', name: 'site'}).text, '{}');
  assert.equal(post({action: 'store_get', name: 'file-ab12.png'}).text, '+/=');
  assert.equal(post({action: 'store_put', name: '../x', text: 'a'}).ok, false);
  assert.equal(post({action: 'store_get', name: 'auth', token: 'no'}).ok, false);
});
