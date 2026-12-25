// The admin panel. Every change stays in this page until "Save and publish".
const store = document.querySelector('#data');
const state = JSON.parse(store.textContent);
let site = state.site;
let changed = false;
let current = 'start';
const editor = document.querySelector('#editor');
const copy = value => JSON.parse(JSON.stringify(value));

function make(tag, options = {}, ...children) {
  const node = document.createElement(tag);
  const {text, on = {}, ...rest} = options;
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(rest)) {
    if (name in node && name !== 'list') node[name] = value; else node.setAttribute(name, value);
  }
  for (const [name, action] of Object.entries(on)) node.addEventListener(name, action);
  node.append(...children.filter(Boolean));
  return node;
}

async function send(action, body) {
  const form = body instanceof FormData;
  const response = await fetch('/admin/' + action, {method: 'POST', body: form ? body : JSON.stringify(body || {}),
    headers: {'X-Admin-Key': store.dataset.key, ...(form ? {} : {'Content-Type': 'application/json'})}});
  return response.json().catch(() => ({ok: false, message: 'The website gave no answer. Try again.'}));
}
const tell = text => { document.querySelector('#state').textContent = text; };
function touch() {
  changed = true;
  tell('You have changes that are not saved.');
}

// ---------- One control for each kind of value ----------

let fieldNumber = 0;
function field(from, spec) {
  const {key, label, hi, help, kind = 'text', full} = spec;
  const id = 'f' + (++fieldNumber);
  const set = value => { from[key] = value; touch(); spec.changed?.(value); };
  let control;
  if (kind === 'check') {
    const box = make('input', {type: 'checkbox', checked: from[key], on: {change: () => set(box.checked)}});
    return make('div', {className: 'field' + (full ? ' full' : '')}, make('label', {className: 'check'}, box, make('span', {text: label})),
      hi && make('span', {text: hi, lang: 'hi'}), help && make('small', {text: help}));
  }
  if (kind === 'area') control = make('textarea', {id, value: from[key], rows: spec.rows || 3, on: {input: () => set(control.value)}});
  else if (kind === 'lines') {
    control = make('textarea', {id, rows: spec.rows || 4, value: from[key].map(line => Array.isArray(line) ? line.filter(Boolean).join(' | ') : line).join('\n'),
      on: {input: () => set(control.value.split('\n').filter(line => line.trim()).map(line => {
        if (!spec.parts) return line.trim();
        const [first, ...rest] = line.split('|');
        return [first.trim(), rest.join('|').trim()];
      }))}});
  } else if (kind === 'number') control = make('input', {id, type: 'number', min: spec.min ?? 1, max: spec.max, inputMode: 'numeric', value: from[key] || '', on: {input: () => set(Math.round(Number(control.value)) || 0)}});
  else if (kind === 'select') {
    control = make('select', {id, on: {change: () => set(control.value)}}, ...spec.options().map(([value, text]) => new Option(text, value)));
    control.value = from[key];
  } else if (kind === 'colour') {
    const picker = make('input', {type: 'color', value: from[key], 'aria-label': label, on: {input: () => { code.value = picker.value; set(picker.value); }}});
    const code = make('input', {id, value: from[key], maxLength: 7, on: {input: () => {
      if (/^#[0-9a-f]{6}$/i.test(code.value)) picker.value = code.value;
      set(code.value);
    }}});
    control = make('div', {className: 'colour'}, picker, code);
  } else if (kind === 'picture' || kind === 'pdf') control = file(from, spec, set, id);
  else control = make('input', {id, type: spec.type || 'text', value: from[key], placeholder: spec.example || '', on: {input: () => set(control.value)}});
  return make('div', {className: 'field' + (full || kind === 'area' || kind === 'lines' ? ' full' : '')},
    make('label', {htmlFor: id, text: label}), hi && make('span', {text: hi, lang: 'hi'}), control, help && make('small', {text: help}));
}

// Phone photos are several megabytes, so they are made smaller before they are sent.
async function smaller(picture, most) {
  const image = await createImageBitmap(picture);
  const scale = Math.min(1, most / Math.max(image.width, image.height));
  if (scale === 1 && picture.size < 300000) return picture;
  const canvas = make('canvas', {width: Math.round(image.width * scale), height: Math.round(image.height * scale)});
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise(done => canvas.toBlob(done, picture.type === 'image/png' ? 'image/png' : 'image/jpeg', .86));
}

function file(from, spec, set, id) {
  const pdf = spec.kind === 'pdf';
  const box = make('div', {className: 'file'});
  const draw = message => {
    const pick = make('input', {id, type: 'file', accept: pdf ? 'application/pdf' : 'image/png,image/jpeg,image/webp', on: {change: async () => {
      const chosen = pick.files[0];
      if (!chosen) return;
      draw('Uploading...');
      try {
        const form = new FormData();
        form.append('kind', pdf ? 'pdf' : 'picture');
        form.append('file', pdf ? chosen : await smaller(chosen, spec.size || 600), pdf ? 'file.pdf' : 'picture');
        const result = await send('upload', form);
        if (result.ok) set(result.link);
        draw(result.ok ? '' : result.message);
      } catch {
        draw('This file could not be read. Try another one.');
      }
    }}});
    box.replaceChildren(...[
      from[spec.key] && (pdf ? make('a', {href: from[spec.key], target: '_blank', text: 'Open the current file'}) : make('img', {src: from[spec.key], alt: 'Current picture'})),
      pick, from[spec.key] && make('button', {type: 'button', text: 'Remove', on: {click: () => { set(''); draw(); }}}),
      message && make('small', {text: message, role: 'status'})].filter(Boolean));
  };
  draw();
  return box;
}

const fields = (from, specs) => make('div', {className: 'fields'}, ...specs.map(spec => field(from, spec)));

// ---------- Lists: courses, stages, teachers and so on ----------

function list(name, {title, note = () => '', specs, blank, noun, filter}) {
  const rows = make('div', {className: 'rows'});
  let openRow = null;
  const draw = () => {
    const items = site[name];
    rows.replaceChildren(...items.map((item, index) => {
      if (filter && item !== openRow && !filter(item)) return '';
      const heading = make('b', {text: title(item) || 'New ' + noun});
      const side = make('span', {text: note(item)});
      const move = step => {
        items.splice(index + step, 0, ...items.splice(index, 1));
        openRow = item;
        touch();
        draw();
      };
      const inside = make('div', {className: 'inside'});
      const row = make('details', {className: 'row', open: openRow === item, on: {toggle: () => {
        if (row.open && !inside.childNodes.length) fillRow();
      }}}, make('summary', {}, heading, side), inside);
      const fillRow = () => inside.append(fields(item, specs(item).map(spec => ({...spec, changed: () => {
        heading.textContent = title(item) || 'New ' + noun;
        side.textContent = note(item);
      }}))), make('div', {className: 'actions'},
        make('button', {type: 'button', text: 'Move up', disabled: index === 0, on: {click: () => move(-1)}}),
        make('button', {type: 'button', text: 'Move down', disabled: index === items.length - 1, on: {click: () => move(1)}}),
        name === 'courses' && make('button', {type: 'button', text: 'Copy', on: {click: () => {
          const twin = {...copy(item), id: '', name: item.name + ' copy', featured: false};
          items.splice(index + 1, 0, twin);
          openRow = twin;
          touch();
          draw();
        }}}),
        make('button', {type: 'button', className: 'danger', text: 'Delete', on: {click: () => {
          if (!confirm('Delete “' + (title(item) || 'this ' + noun) + '”?')) return;
          items.splice(index, 1);
          touch();
          draw();
        }}})));
      if (row.open) fillRow();
      return row;
    }).filter(Boolean));
    if (!rows.childNodes.length) rows.append(make('p', {text: site[name].length ? 'Nothing matches your search.' : 'None yet.'}));
  };
  draw();
  const add = make('button', {type: 'button', className: 'primary', text: 'Add ' + noun, on: {click: () => {
    openRow = blank();
    site[name].push(openRow);
    touch();
    draw();
    rows.lastChild.scrollIntoView({block: 'center'});
    rows.lastChild.querySelector('input, textarea')?.focus();
  }}});
  return {rows, add, draw};
}
const rupees = fee => '₹' + Number(fee || 0).toLocaleString('en-IN');
const stageName = id => site.stages.find(stage => stage.id === id)?.name || 'No stage';

const courseFields = () => [
  {key: 'name', label: 'Course name', hi: 'कोर्स का नाम', full: true},
  {key: 'fee', label: 'Full fee in ₹', hi: 'पूरी फीस, सिर्फ़ अंक', kind: 'number', max: 999999},
  {key: 'stage', label: 'Stage', hi: 'किसके लिए', kind: 'select', options: () => site.stages.map(stage => [stage.id, stage.name])},
  {key: 'length', label: 'Duration', hi: 'कितना समय', kind: 'number', max: 60},
  {key: 'unit', label: 'Days, weeks or months', hi: 'दिन, हफ़्ते या महीने', kind: 'select', options: () => [['days', 'Days'], ['weeks', 'Weeks'], ['months', 'Months']]},
  {key: 'goal', label: 'In one line, what will students be able to do?', hi: 'एक लाइन में, सीखकर क्या कर पाएँगे', kind: 'area', rows: 2},
  {key: 'points', label: 'What they practise, one per line', hi: 'क्या-क्या करेंगे, हर लाइन में एक', kind: 'lines', rows: 3, help: 'Three short lines look best.'},
  {key: 'weeks', label: 'Weekly plan, one week per line: topic | what they do', hi: 'हर हफ़्ते की एक लाइन: विषय | क्या करेंगे', kind: 'lines', parts: true, rows: 6,
    help: 'Topics are public. The part after | shows in the full syllabus, after the student reports a payment.'},
  {key: 'tools', label: 'Tools used', hi: 'क्या इस्तेमाल होगा'}, {key: 'project', label: 'Final project', hi: 'आखिरी प्रोजेक्ट'},
  {key: 'audience', label: 'Class or level', hi: 'क्लास या लेवल', example: 'Classes 9 and 10, beginner'}, {key: 'batch', label: 'Next batch', hi: 'अगला बैच', example: 'Starts 5 April, 5 to 6 PM'},
  {key: 'visible', label: 'Show on the website', hi: 'वेबसाइट पर दिखाएँ', kind: 'check'}, {key: 'featured', label: 'Show its project on the home page', hi: 'प्रोजेक्ट होम पेज पर दिखाएँ', kind: 'check'}
];
const person = photo => () => [{key: 'name', label: 'Name', hi: 'नाम'}, {key: 'about', label: 'About', hi: 'परिचय', kind: 'area', rows: 2}, ...(photo ? [{key: 'photo', label: 'Photo', hi: 'फ़ोटो', kind: 'picture', size: 500}] : [])];

// ---------- The sections ----------

const heading = (title, text, hi) => [make('h1', {text: title}), make('p', {text}), hi && make('p', {text: hi, lang: 'hi'})];
const block = (title, ...content) => make('section', {className: 'block'}, make('h2', {text: title}), ...content);

const SECTIONS = {
  start: ['Start here', 'यहाँ से शुरू करें', () => {
    const info = site.institute;
    const jobs = [
      ['Institute name, phone and address', info.name && info.phone && info.address && info.city, 'institute'],
      ['Your own logo', info.logo && info.logo.startsWith('/uploads/') || info.logo && info.name === 'Apex Skill Academy', 'look'],
      ['Courses with fees: ' + site.courses.filter(course => course.visible).length + ' on the website', site.courses.some(course => course.visible), 'courses'],
      ['UPI ID, so that fees reach you', site.payment.upi && site.payment.upi !== 'demo', 'payment'],
      ['Email for new enquiry alerts', site.email.admin_email, 'email'],
      ['Google Sheet connection, in config.php', state.google, null],
      ['Your own admin password', state.handed, 'account']
    ];
    return [...heading('Get your website ready', 'Fill in each part, press Preview, then Save and publish. Nothing changes on the website until you save.', 'हर हिस्सा भरें, Preview देखें, फिर Save and publish दबाएँ। सेव करने तक वेबसाइट पर कुछ नहीं बदलता।'),
      make('ul', {className: 'todo'}, ...jobs.map(([text, done, where]) => make('li', {className: done ? 'yes' : 'no'}, make('b', {text: done ? 'Done' : 'To do'}), make('span', {text}),
        where && !done && make('button', {type: 'button', text: 'Fill in', on: {click: () => open(where)}})))),
      block('Set up a different institute', make('p', {text: 'This clears the name, contact details, logo, photos, people, UPI ID and emails from the form. You can keep the sample courses and change their fees, or start with none. Nothing is published until you save.'}),
        make('div', {className: 'actions'},
          make('button', {type: 'button', text: 'New institute, keep sample courses', on: {click: () => fresh(true)}}),
          make('button', {type: 'button', text: 'New institute, no courses', on: {click: () => fresh(false)}})))];
  }],
  institute: ['Institute', 'नाम, फ़ोन, पता', () => [...heading('Institute', 'These appear across the website, in Google results and in emails.'), fields(site.institute, [
    {key: 'name', label: 'Institute name', hi: 'इंस्टीट्यूट का नाम'}, {key: 'city', label: 'City', hi: 'शहर'},
    {key: 'headline', label: 'Big headline', hi: 'होम पेज की बड़ी लाइन', full: true, example: 'Speak English with confidence'},
    {key: 'about', label: 'Short description', hi: 'छोटा परिचय, Google में भी दिखता है', kind: 'area'},
    {key: 'phone', label: 'Phone number', hi: 'फ़ोन नंबर', type: 'tel'}, {key: 'whatsapp', label: 'WhatsApp number', hi: 'WhatsApp नंबर', type: 'tel', help: 'Leave empty to hide the chat button.'},
    {key: 'address', label: 'Address', hi: 'पूरा पता', kind: 'area', rows: 2}, {key: 'hours', label: 'Opening hours', hi: 'खुलने का समय', example: 'Monday to Saturday, 9 AM to 7 PM'},
    {key: 'search_title', label: 'Title in Google results', hi: 'Google में दिखने वाला शीर्षक', help: 'Leave empty to use “Courses in your city”.'},
    {key: 'refund', label: 'Cancellation and refund terms', hi: 'कैंसिल और रिफंड के नियम', kind: 'area'}, {key: 'brochure', label: 'Brochure (PDF)', hi: 'ब्रोशर', kind: 'pdf', full: true}])]],
  look: ['Logo and colours', 'लोगो और रंग', () => [...heading('Logo and colours', 'Buttons, links and the mountain picture follow the main colour.'), fields(site.look, [
    {key: 'brand', label: 'Main colour', hi: 'मुख्य रंग', kind: 'colour', help: 'Use a dark colour, because white text goes on it.'},
    {key: 'accent', label: 'Second colour', hi: 'दूसरा रंग', kind: 'colour', help: 'Use a bright colour, because dark text goes on it.'},
    {key: 'themes', label: 'Themes', hi: 'थीम', kind: 'select', options: () => [['both', 'Light and dark, visitors choose'], ['light', 'Light only']]}]),
    fields(site.institute, [{key: 'logo', label: 'Logo', hi: 'लोगो', kind: 'picture', size: 400, full: true, help: 'A square picture works best.'}]),
    fields(site.look, [{key: 'mascot', label: 'Picture on the WhatsApp button', hi: 'WhatsApp बटन की तस्वीर', kind: 'picture', size: 300, full: true, help: 'Remove it to show a plain WhatsApp button.'},
      {key: 'share', label: 'Picture for shared links', hi: 'लिंक शेयर करने पर दिखने वाली तस्वीर', kind: 'picture', size: 1200, full: true, help: 'Best size: 1200 by 630. Without one, your logo is used.'}]),
    block('Parts of the home page', fields(site.show, [
      {key: 'flow', label: 'Moving picture of one booking', hi: 'बुकिंग का चलता डेमो', kind: 'check'}, {key: 'stages', label: 'Stages on the mountain', hi: 'पहाड़ वाले कार्ड', kind: 'check'},
      {key: 'projects', label: 'What you can build', hi: 'प्रोजेक्ट', kind: 'check'}, {key: 'trainees', label: 'Trainees', hi: 'ट्रेनी', kind: 'check'},
      {key: 'teachers', label: 'Teachers', hi: 'शिक्षक', kind: 'check'}, {key: 'reviews', label: 'Student reviews', hi: 'छात्रों की राय', kind: 'check'}]))]],
  courses: ['Courses and fees', 'कोर्स और फीस', () => {
    let words = '';
    const courses = list('courses', {noun: 'course', title: course => course.name, specs: courseFields,
      note: course => (course.visible ? '' : 'Hidden, ') + stageName(course.stage) + ', ' + rupees(course.fee),
      filter: course => !words || (course.name + ' ' + stageName(course.stage)).toLowerCase().includes(words),
      blank: () => ({id: '', name: '', stage: site.stages[0]?.id || '', audience: '', length: 4, unit: 'weeks', fee: 0, goal: '', points: [], weeks: [], tools: '', project: '', batch: '', visible: true, featured: false})});
    const search = make('input', {type: 'search', placeholder: 'Search your courses', 'aria-label': 'Search your courses', on: {input: () => { words = search.value.trim().toLowerCase(); courses.draw(); }}});
    return [...heading('Courses and fees', 'Open a course to change it. The payment page uses the same fee.', 'कोर्स दबाकर खोलें और बदलें। पेमेंट पेज पर यही फीस दिखेगी।'), make('div', {className: 'tools'}, search, courses.add), courses.rows];
  }],
  stages: ['Stages', 'किसके लिए', () => {
    const stages = list('stages', {noun: 'stage', title: stage => stage.name, note: stage => site.courses.filter(course => course.stage === stage.id).length + ' courses',
      specs: () => [{key: 'name', label: 'Name', hi: 'नाम', example: 'School'}, {key: 'about', label: 'Short line', hi: 'छोटी लाइन', example: 'Classes 6 to 12'},
        {key: 'learner', label: 'Student type saved with an enquiry', hi: 'Sheet में क्या लिखा जाए'}, {key: 'tab', label: 'Show as a tab and on the mountain', hi: 'टैब और पहाड़ पर दिखाएँ', kind: 'check'}],
      blank: () => ({id: 'stage-' + Date.now().toString(36), name: '', about: '', learner: '', tab: true})});
    return [...heading('Stages', 'Stages group your courses, such as School, College or Working Professional. Two to five look best.'), make('div', {className: 'tools'}, stages.add), stages.rows];
  }],
  people: ['People and reviews', 'शिक्षक, छात्र, राय', () => {
    const people = [['teachers', 'Teachers', 'teacher', true], ['trainees', 'Trainees', 'trainee', true]].map(([name, title, noun, photo]) => {
      const box = list(name, {noun, title: item => item.name, specs: person(photo), blank: () => ({name: '', about: '', photo: ''})});
      return block(title, box.add, box.rows);
    });
    const reviews = list('reviews', {noun: 'review', title: item => item.name, blank: () => ({name: '', text: ''}),
      specs: () => [{key: 'name', label: 'Name and batch', hi: 'नाम और बैच'}, {key: 'text', label: 'What they said', hi: 'क्या कहा', kind: 'area'}]});
    return [...heading('People and reviews', 'Add only real people who agreed to appear here, and only words they really said.', 'सिर्फ़ असली लोग और उनकी असली राय डालें, उनकी अनुमति से।'), ...people, block('Student reviews', reviews.add, reviews.rows)];
  }],
  questions: ['Common questions', 'सवाल-जवाब', () => {
    const faqs = list('faqs', {noun: 'question', title: item => item.question, blank: () => ({question: '', answer: ''}),
      specs: () => [{key: 'question', label: 'Question', hi: 'सवाल', full: true}, {key: 'answer', label: 'Answer', hi: 'जवाब', kind: 'area'}]});
    return [...heading('Common questions', 'These appear near the end of the home page.'), make('div', {className: 'tools'}, faqs.add), faqs.rows];
  }],
  payment: ['Payments', 'UPI', () => [...heading('Payments', 'The website makes a UPI QR code with the fee of the chosen course. Money goes straight to this UPI ID, so check it twice.', 'फीस सीधे इसी UPI ID पर जाएगी, इसलिए दो बार जाँच लें।'), fields(site.payment, [
    {key: 'upi', label: 'UPI ID', hi: 'UPI ID', full: true, example: 'name@bank', help: 'Write demo for a page that takes no money. Leave empty to hide payments. The website cannot see whether money arrived, so check your UPI app.'}])]],
  email: ['Emails and demos', 'ईमेल और डेमो', () => [...heading('Emails and demos', 'Used by your Google Sheet when it sends alerts, confirmations and reminders.'), fields(site.email, [
    {key: 'admin_email', label: 'Send new enquiry alerts to', hi: 'नई enquiry का अलर्ट किस ईमेल पर', type: 'email'}, {key: 'demo_minutes', label: 'Length of a demo class, in minutes', hi: 'डेमो क्लास कितने मिनट', kind: 'number', min: 15, max: 240},
    {key: 'counsellors', label: 'Counsellors, one per line: name and email', hi: 'काउंसलर, हर लाइन में नाम और ईमेल', kind: 'area'},
    {key: 'admission_form', label: 'Link to your admission form', hi: 'एडमिशन फ़ॉर्म का लिंक', full: true, example: 'https://forms.gle/...'}]),
    !state.google && make('p', {text: 'Google is not connected yet. Fill in webhook_url and webhook_token in config.php on your hosting.'})]],
  account: ['Password and backup', 'पासवर्ड और बैकअप', () => {
    const now = make('input', {type: 'password', autocomplete: 'current-password', id: 'old'});
    const next = make('input', {type: 'password', autocomplete: 'new-password', id: 'new'});
    const said = make('p', {role: 'status'});
    return [...heading('Password and backup', 'If you bought this website, set your own password first. Then the seller cannot sign in with the old one.', 'वेबसाइट खरीदी है, तो सबसे पहले अपना पासवर्ड बदलें।'),
      block('Change the password', make('div', {className: 'fields'}, make('div', {className: 'field'}, make('label', {htmlFor: 'old', text: 'Current password'}), now),
        make('div', {className: 'field'}, make('label', {htmlFor: 'new', text: 'New password, at least 10 characters'}), next)),
        make('div', {className: 'actions'}, make('button', {type: 'button', text: 'Change password', on: {click: async () => {
          const result = await send('password', {old: now.value, new: next.value});
          said.textContent = result.ok ? 'Password changed. Other browsers were signed out.' : result.message;
          if (result.ok) { now.value = next.value = ''; state.handed = true; }
        }}})), said),
      block('Backup', make('p', {text: 'The backup holds all text, courses and settings. Pictures and PDFs stay on your hosting.'}), make('div', {className: 'actions'},
        make('button', {type: 'button', text: 'Download backup', on: {click: () => {
          const link = make('a', {href: URL.createObjectURL(new Blob([JSON.stringify(site, null, 2)], {type: 'application/json'})), download: 'website-backup.json'});
          link.click();
        }}}),
        make('label', {className: 'field'}, make('span', {text: 'Open a backup'}), make('input', {type: 'file', accept: 'application/json', on: {change: async event => {
          try {
            const read = JSON.parse(await event.target.files[0].text());
            if (!Array.isArray(read.courses) || !read.institute || !read.look || !read.show || !read.email || !read.payment) throw new Error();
            site = read;
            touch();
            open('start');
          } catch { alert('This is not a backup of this website.'); }
        }}})))),
      block('Go back', make('p', {text: 'Return the website to how it was before the last save.'}), make('button', {type: 'button', text: 'Undo the last save', disabled: !state.older, on: {click: async () => {
        if (!confirm('Undo the last save? The website changes at once.')) return;
        const result = await send('undo');
        if (!result.ok) { alert(result.message); return; }
        changed = false;
        location.reload();
      }}}))];
  }]
};

function fresh(keepCourses) {
  if (!confirm('Clear this form for a different institute? The website changes only when you save.')) return;
  const sample = copy(state.sample);
  site = {...sample,
    institute: Object.fromEntries(Object.keys(sample.institute).map(key => [key, ''])),
    look: {...sample.look, mascot: '', share: ''}, payment: {upi: ''}, email: {...sample.email, admin_email: '', counsellors: '', admission_form: ''},
    courses: keepCourses ? sample.courses : [], teachers: [], trainees: [], reviews: []};
  touch();
  open('institute');
}

function open(name) {
  current = name;
  document.querySelectorAll('#sections button').forEach(button => {
    if (button.dataset.name === name) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  });
  editor.replaceChildren(...SECTIONS[name][2]().filter(Boolean));
  scrollTo(0, 0);
  editor.focus({preventScroll: true});
}
document.querySelector('#sections').append(...Object.entries(SECTIONS).map(([name, [title, hi]]) =>
  make('button', {type: 'button', 'data-name': name, on: {click: () => open(name)}}, make('span', {}, title, make('small', {text: hi, lang: 'hi'})))));

function showProblems(problems) {
  const box = document.querySelector('#problems');
  box.querySelector('ul').replaceChildren(...problems.map(text => make('li', {text})));
  box.showModal();
}
async function busy(button, action) {
  button.disabled = true;
  try { await action(); } catch { tell('Could not reach the website. Check your internet and try again.'); }
  button.disabled = false;
}
const saveButton = document.querySelector('#save');
saveButton.addEventListener('click', () => busy(saveButton, async () => {
  tell('Saving...');
  const result = await send('save', {site, version: state.version});
  if (result.problems) { tell('Not saved yet.'); showProblems(result.problems); return; }
  if (!result.ok) { tell(result.message); return; }
  site = result.site;
  state.version = result.version;
  state.older++;
  changed = false;
  document.querySelector('.bar .brand span').textContent = site.institute.name;
  open(current);
  tell({saved: 'Published. The website and emails now use these details.', offline: 'Published on the website. Emails still use the old details, because Google did not answer.',
    old: 'Published on the website. Emails still use the old details: put the newest script in your Google Sheet.'}[result.emails]);
}));
const previewButton = document.querySelector('#preview');
const look = document.querySelector('#look');
previewButton.addEventListener('click', () => busy(previewButton, async () => {
  const result = await send('preview', {site});
  if (result.problems) { showProblems(result.problems); return; }
  if (!result.ok) { tell(result.message); return; }
  look.querySelector('iframe').srcdoc = result.page;
  look.showModal();
}));
look.querySelectorAll('[data-size]').forEach(button => button.addEventListener('click', () => look.classList.toggle('phone', button.dataset.size === 'phone')));
document.querySelector('#logout').addEventListener('click', async () => {
  if (changed && !confirm('Sign out without saving your changes?')) return;
  changed = false;
  await send('logout');
  location.reload();
});
addEventListener('beforeunload', event => { if (changed) event.preventDefault(); });
open('start');
tell('Everything is saved.');
