<?php
// Shared by the public website and the admin panel: settings, stored details and checks.
declare(strict_types=1);

const GUARD = "<?php http_response_code(404); exit; ?>\n"; // Stops a data file from being opened in a browser.
const DATA = __DIR__ . '/data';
const UPLOADS = __DIR__ . '/uploads';
const GUIDANCE = 'Help me choose a course';

$config = (static fn() => require __DIR__ . '/config.php')();

// A Google connection made in the admin panel is used instead of the one in config.php.
$config = array_replace($config, read_data(DATA . '/connection.php') ?? []);

// Sentences of the home page that can be rewritten: key => [label, the usual words].
const TEXTS = [
    'stages_title' => ['Title above the stages', 'Where are you starting from?'],
    'stages_line' => ['Line under it', 'Choose your stage to see the courses made for it.'],
    'courses_line' => ['Line under “Courses”', 'Learn online on Google Meet or in our classroom. Choose a course to book its free demo.'],
    'projects_title' => ['Title above the projects', 'What you can build'],
    'projects_line' => ['Line under it', 'Projects from our courses, made by you.'],
    'demo_title' => ['Title above the demo steps', 'How the free demo works'],
    'step_1' => ['Step 1', 'Tell us which course interests you and when you are free.'],
    'step_2' => ['Step 2', 'A counsellor contacts you to agree the time.'],
    'step_3' => ['Step 3', 'Try the class first, then decide about joining.'],
    'trainees_title' => ['Title above the trainees', 'Meet our trainees'],
    'contact_title' => ['Title of the contact part', 'Talk to us'],
    'thanks' => ['Shown after an enquiry', 'A counsellor will call you on the number you gave.'],
    'band_title' => ['Last big line', 'Try one class before you decide'],
    'band_line' => ['Line under it', 'The demo is free, online or in the classroom.'],
];

/** The address of the admin panel, such as /admin. Each website can choose its own. */
function admin_base(): string
{
    global $config;
    $name = strtolower($config['admin_path'] ?? '');
    $taken = ['courses', 'payment', 'payments', 'enquiries', 'syllabus', 'uploads', 'templates', 'data', 'check', 'healthz'];
    return '/' . (preg_match('/^[a-z0-9-]{3,40}$/D', $name) && !in_array($name, $taken, true) ? $name : 'admin');
}

function e(string $text): string
{
    return htmlspecialchars($text, ENT_QUOTES | ENT_SUBSTITUTE);
}

function read_data(string $file): ?array
{
    return is_file($file) ? json_decode(explode("\n", file_get_contents($file), 2)[1] ?? '', true) : null;
}

function write_data(string $file, array $data): bool
{
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $new = $file . '.' . bin2hex(random_bytes(4));
    // Written beside the old file and then renamed, so a full disk cannot leave half a website.
    return @file_put_contents($new, GUARD . $json) === strlen(GUARD . $json) && rename($new, $file);
}

// ---------- Hosting that forgets its files keeps a copy in the Google Sheet ----------

/** Where the note about the last look in the Sheet is: none (nothing saved yet), old (older script) or failed. */
function store_note(string $name): string
{
    return DATA . '/note-' . $name . '.txt';
}

function store_get(string $name): ?string
{
    $note = store_note($name);
    $wait = str_starts_with($GLOBALS['path'] ?? '', '/admin') ? 10 : 300;
    if (is_file($note) && (file_get_contents($note) === 'none' || filemtime($note) > time() - $wait)) {
        return null;
    }
    $answer = google(['action' => 'store_get', 'name' => $name]);
    if (($answer['ok'] ?? false) === true && is_string($answer['text'] ?? null)) {
        return $answer['text'];
    }
    file_put_contents($note, ($answer['ok'] ?? false) === true ? 'none' : ($answer === null ? 'failed' : 'old'));
    return null;
}

/** Details named site or auth, from this computer or else from the Sheet. */
function load(string $name): ?array
{
    global $config;
    $file = DATA . "/$name.php";
    if (!is_file($file) && ($config['keep_in_sheet'] ?? false)) {
        $data = json_decode(store_get($name) ?? '', true);
        is_array($data) && write_data($file, $data);
    }
    return read_data($file);
}

/** Save the details, or stop with the reason. */
function keep(string $name, array $data): void
{
    global $config;
    if ($config['keep_in_sheet'] ?? false) {
        // Never save over details that could not be read first.
        if (load($name) === null && @file_get_contents(store_note($name)) !== 'none') {
            refuse(@file_get_contents(store_note($name)) === 'old' ? 'Not saved. This hosting keeps changes in your Google Sheet, so put the newest script there first.'
                : 'Not saved, because Google did not answer. Try again in a minute.', 502);
        }
        store_put($name, json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    }
    if (!write_data(DATA . "/$name.php", $data)) {
        refuse('The data folder cannot be written to. Ask your hosting company to allow it.', 500);
    }
}

function store_put(string $name, string $text): void
{
    if ((google(['action' => 'store_put', 'name' => $name, 'text' => $text])['ok'] ?? false) !== true) {
        refuse('Not saved, because the Google Sheet did not accept it. Try again in a minute.', 502);
    }
}

/** The institute's details: those saved in the admin panel, or the ones the website came with. */
function site(): array
{
    global $config;
    static $site;
    if (!$site && !($site = load('site'))) {
        $site = read_data(DATA . '/default.php');
        $site['payment']['upi'] = ($config['upi_id'] ?? '') ?: $site['payment']['upi'];
    }
    return $site;
}

function send(int $status, string $type, string $body): never
{
    http_response_code($status);
    header('Content-Type: ' . $type);
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    echo $body;
    exit;
}

function reply(int $status, array $result): never
{
    send($status, 'application/json', json_encode($result, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
}

function refuse(string $message, int $status = 400): never
{
    reply($status, ['ok' => false, 'message' => $message]);
}

function not_found(): never
{
    send(404, 'text/html; charset=utf-8', '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" '
        . 'content="width=device-width,initial-scale=1"><title>Page not found</title><p>This page does not exist. '
        . '<a href="/">Go to the home page</a></p></html>');
}

function clean(mixed $value): string
{
    return is_string($value) ? (preg_replace('/^[\s\p{Z}]+|[\s\p{Z}]+$/u', '', $value) ?? '') : '';
}

function characters(string $text): int
{
    return (int) preg_match_all('/./su', $text);
}

function slug(string $text): string
{
    return trim(preg_replace('/[^a-z0-9]+/', '-', strtolower($text)), '-');
}

/** At most $each tries from one visitor and $all in total within $seconds. */
function allowed(string $name, int $each, int $all, int $seconds, bool $count = true): bool
{
    $file = @fopen(sys_get_temp_dir() . '/apex-' . $name . '-' . md5(__DIR__) . '.json', 'c+');
    if (!$file || !flock($file, LOCK_EX)) {
        return true; // Better an unlimited form than one that refuses every student.
    }
    $now = time();
    $client = md5($_SERVER['REMOTE_ADDR'] ?? '');
    $recent = array_values(array_filter(json_decode(stream_get_contents($file) ?: '[]', true) ?: [], fn($entry) => $entry[0] > $now - $seconds));
    $allowed = count($recent) < $all && count(array_filter($recent, fn($entry) => $entry[1] === $client)) < $each;
    if ($allowed && $count) {
        $recent[] = [$now, $client];
    }
    ftruncate($file, 0);
    rewind($file);
    fwrite($file, json_encode($recent));
    fclose($file);
    return $allowed;
}

/** Send something to the institute's Google script. Returns its answer, or null if there was none. */
function google(array $body, ?array $link = null): ?array
{
    global $config;
    $link ??= $config;
    if ($link['webhook_url'] === '' || !function_exists('curl_init')) {
        return null;
    }
    $request = curl_init($link['webhook_url']);
    curl_setopt_array($request, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => json_encode($body + ['token' => $link['webhook_token']], JSON_UNESCAPED_UNICODE),
        CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
        CURLOPT_FOLLOWLOCATION => true, // Apps Script answers through a redirect.
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 12,
    ]);
    $answer = curl_exec($request);
    $result = is_string($answer) && curl_getinfo($request, CURLINFO_RESPONSE_CODE) === 200 ? json_decode($answer, true) : null;
    return is_array($result) ? $result : null;
}

function address(): string
{
    global $config;
    $site = rtrim(trim($config['site_url']), '/');
    if ($site === '' && preg_match('/^[a-z0-9.-]+(:\d+)?$/iD', $_SERVER['HTTP_HOST'] ?? '')) {
        $site = 'https://' . $_SERVER['HTTP_HOST'];
    }
    return $site;
}

function duration(array $course): string
{
    return $course['length'] . ' ' . ($course['length'] === 1 ? rtrim($course['unit'], 's') : $course['unit']);
}

function rupees(int $fee): string
{
    // Indian grouping: 1,25,000
    $text = (string) $fee;
    return '₹' . (strlen($text) > 3 ? preg_replace('/\B(?=(\d{2})+$)/', ',', substr($text, 0, -3)) . ',' . substr($text, -3) : $text);
}

/** Visible courses, each under its name. */
function courses(array $site): array
{
    return array_column(array_filter($site['courses'], fn($course) => $course['visible']), null, 'name');
}

// ---------- Checks for the admin panel ----------

/** Contrast between two colours, as WCAG defines it. */
function contrast(string $one, string $two): float
{
    $light = array_map(function ($colour) {
        [$r, $g, $b] = array_map(function ($part) {
            $value = hexdec($part) / 255;
            return $value <= 0.03928 ? $value / 12.92 : (($value + 0.055) / 1.055) ** 2.4;
        }, str_split(substr($colour, 1), 2));
        return 0.2126 * $r + 0.7152 * $g + 0.0722 * $b;
    }, [$one, $two]);
    return (max($light) + 0.05) / (min($light) + 0.05);
}

/** Return [the details with only known, tidy values, the problems to show]. */
function check_site(mixed $input): array
{
    $problems = [];
    $input = is_array($input) ? $input : [];
    $part = fn($value, $key) => is_array($value) && is_array($value[$key] ?? null) ? $value[$key] : [];
    $text = function (array $from, string $key, string $label, int $limit, bool $required = false) use (&$problems) {
        $value = clean($from[$key] ?? '');
        if ($value === '' && $required) {
            $problems[] = "$label is empty.";
        }
        if (characters($value) > $limit) {
            $problems[] = "$label is too long. Use up to $limit characters.";
        }
        return $value;
    };
    $file = function (array $from, string $key, string $label) use (&$problems) {
        $value = clean($from[$key] ?? '');
        if ($value !== '' && !preg_match('#^(/[a-z0-9][a-z0-9._-]*|/uploads/[a-z0-9]+\.(png|jpg|webp|pdf)|https://[^\s"\'<>]+)$#iD', $value)) {
            $problems[] = "$label is not a file or a link that starts with https://";
        }
        return $value;
    };
    $web = function (array $from, string $key, string $label) use (&$problems) {
        $value = clean($from[$key] ?? '');
        if ($value !== '' && !preg_match('#^https://[^\s"\'<>]{4,300}$#D', $value)) {
            $problems[] = "$label should start with https://";
        }
        return $value;
    };
    $rows = fn(array $from, string $key, int $most) => array_slice(array_values(array_filter($part($from, $key), 'is_array')), 0, $most);

    $from = $part($input, 'institute');
    $institute = [
        'name' => $text($from, 'name', 'Institute name', 80, true),
        'headline' => $text($from, 'headline', 'Headline', 90, true),
        'about' => $text($from, 'about', 'Short description', 300, true),
        'city' => $text($from, 'city', 'City', 60, true),
        'search_title' => $text($from, 'search_title', 'Google title', 70),
        'phone' => $text($from, 'phone', 'Phone number', 30, true),
        'whatsapp' => preg_replace('/[^0-9]/', '', $text($from, 'whatsapp', 'WhatsApp number', 30)),
        'address' => $text($from, 'address', 'Address', 250, true),
        'hours' => $text($from, 'hours', 'Opening hours', 120),
        'refund' => $text($from, 'refund', 'Refund terms', 1200),
        'modes' => in_array($from['modes'] ?? '', ['online', 'classroom'], true) ? $from['modes'] : 'both',
        'instagram' => $web($from, 'instagram', 'Instagram link'),
        'facebook' => $web($from, 'facebook', 'Facebook link'),
        'youtube' => $web($from, 'youtube', 'YouTube link'),
        'logo' => $file($from, 'logo', 'Logo'),
        'brochure' => $file($from, 'brochure', 'Brochure'),
    ];
    if (strlen($institute['whatsapp']) === 10) {
        $institute['whatsapp'] = '91' . $institute['whatsapp'];
    }
    if ($institute['whatsapp'] !== '' && !preg_match('/^[1-9][0-9]{10,14}$/D', $institute['whatsapp'])) {
        $problems[] = 'WhatsApp number should have 10 digits, or start with the country code.';
    }
    if ($institute['phone'] !== '' && !preg_match('/^\+?[0-9 ()-]{8,30}$/D', $institute['phone'])) {
        $problems[] = 'Phone number should contain only digits and spaces.';
    }

    $from = $part($input, 'look');
    $look = ['themes' => ($from['themes'] ?? '') === 'light' ? 'light' : 'both', 'mascot' => $file($from, 'mascot', 'Support picture'),
        'share' => $file($from, 'share', 'Share picture')];
    foreach (['brand' => 'Main colour', 'accent' => 'Second colour'] as $key => $label) {
        $look[$key] = strtolower(clean($from[$key] ?? ''));
        if (!preg_match('/^#[0-9a-f]{6}$/D', $look[$key])) {
            $problems[] = "$label is not a colour.";
            $look[$key] = '#0b4f9e';
        }
    }
    if (contrast($look['brand'], '#ffffff') < 4.5) {
        $problems[] = 'Main colour is too light. White text on it would be hard to read, so choose a darker one.';
    }
    if (contrast($look['accent'], '#1d1200') < 4.5) {
        $problems[] = 'Second colour is too dark. Dark text on it would be hard to read, so choose a lighter one.';
    }

    $from = $part($input, 'payment');
    $payment = ['upi' => $text($from, 'upi', 'UPI ID', 200)];
    if ($payment['upi'] !== '' && $payment['upi'] !== 'demo' && !preg_match('/^[A-Za-z0-9._-]{2,128}@[A-Za-z0-9._-]{2,64}$/D', $payment['upi'])) {
        $problems[] = 'UPI ID should look like name@bank. Write demo for a page that takes no money.';
    }

    $from = $part($input, 'email');
    $email = [
        'admin_email' => $text($from, 'admin_email', 'Alert email', 254),
        'counsellors' => $text($from, 'counsellors', 'Counsellors', 1000),
        'demo_minutes' => max(15, min(240, (int) ($from['demo_minutes'] ?? 60))),
        'admission_form' => $web($from, 'admission_form', 'Admission form'),
        'calendar_id' => $text($from, 'calendar_id', 'Calendar ID', 254),
        'email_note' => $text($from, 'email_note', 'Line for student emails', 500),
    ];
    if ($email['admin_email'] !== '' && !filter_var($email['admin_email'], FILTER_VALIDATE_EMAIL)) {
        $problems[] = 'Alert email is not a valid email address.';
    }
    if ($email['calendar_id'] !== '' && !filter_var($email['calendar_id'], FILTER_VALIDATE_EMAIL)) {
        $problems[] = 'Calendar ID should look like an email address. Leave it empty for the main calendar.';
    }

    $stages = [];
    foreach ($rows($input, 'stages', 8) as $row) {
        $name = $text($row, 'name', 'A stage name', 40, true);
        $id = slug(clean($row['id'] ?? '')) ?: (slug($name) ?: 'stage') . '-' . (count($stages) + 1);
        $stages[] = ['id' => $id, 'name' => $name, 'about' => $text($row, 'about', "Stage “{$name}” description", 60),
            'learner' => $text($row, 'learner', "Stage “{$name}” student type", 80), 'tab' => ($row['tab'] ?? null) === true];
    }
    $ids = array_column($stages, 'id');
    if (!$stages) {
        $problems[] = 'Add at least one stage, such as School.';
    } elseif (count(array_unique($ids)) < count($ids)) {
        $problems[] = 'Two stages have the same ID. Delete one and add it again.';
    }

    $courses = [];
    foreach ($rows($input, 'courses', 200) as $row) {
        $name = $text($row, 'name', 'A course name', 100, true);
        $label = 'Course “' . $name . '”';
        $id = slug(clean($row['id'] ?? '')) ?: slug($name);
        if ($id === '') {
            $id = 'course-' . (count($courses) + 1); // A name with no English letters.
        }
        $fee = is_int($row['fee'] ?? null) ? $row['fee'] : -1;
        $length = is_int($row['length'] ?? null) ? $row['length'] : 0;
        if ($fee < 1 || $fee > 999999) {
            $problems[] = "$label needs a fee between ₹1 and ₹9,99,999.";
        }
        if ($length < 1 || $length > 60) {
            $problems[] = "$label needs a duration.";
        }
        if (!in_array($row['stage'] ?? null, $ids, true)) {
            $problems[] = "$label needs a stage.";
        }
        $lines = fn(string $key, int $most) => array_slice(array_values(array_filter(array_map('clean', $part($row, $key)), 'strlen')), 0, $most);
        $weeks = [];
        foreach (array_slice($part($row, 'weeks'), 0, 104) as $week) {
            $topic = clean($week[0] ?? '');
            if (is_array($week) && $topic !== '') {
                $weeks[] = [$topic, clean($week[1] ?? '')];
            }
        }
        $points = $lines('points', 8);
        if (array_filter([...$points, ...array_merge(...$weeks ?: [[]])], fn($line) => characters($line) > 200)) {
            $problems[] = "$label has a line longer than 200 characters.";
        }
        $courses[] = ['id' => $id, 'name' => $name, 'stage' => (string) ($row['stage'] ?? ''),
            'audience' => $text($row, 'audience', "$label audience", 120), 'length' => $length,
            'unit' => in_array($row['unit'] ?? '', ['days', 'weeks', 'months'], true) ? $row['unit'] : 'weeks', 'fee' => $fee,
            'goal' => $text($row, 'goal', "$label short description", 220, true), 'points' => $points, 'weeks' => $weeks,
            'tools' => $text($row, 'tools', "$label tools", 200), 'project' => $text($row, 'project', "$label project", 200),
            'batch' => $text($row, 'batch', "$label next batch", 250), 'visible' => ($row['visible'] ?? null) === true,
            'featured' => ($row['featured'] ?? null) === true];
    }
    foreach (['name' => 'name', 'id' => 'web address'] as $key => $label) {
        foreach (array_keys(array_filter(array_count_values(array_map('strtolower', array_column($courses, $key))), fn($times) => $times > 1)) as $double) {
            $problems[] = "Two courses have the same $label: $double.";
        }
    }
    if (!array_filter($courses, fn($course) => $course['visible'])) {
        $problems[] = 'Show at least one course on the website.';
    }

    $people = fn(string $key, string $label, bool $photo) => array_map(fn($row) => [
        'name' => $text($row, 'name', "$label name", 80, true), 'about' => $text($row, 'about', "$label description", 300)]
        + ($photo ? ['photo' => $file($row, 'photo', "$label photo")] : []), $rows($input, $key, 24));
    $texts = [];
    foreach (TEXTS as $key => [$label]) {
        $texts[$key] = $text($part($input, 'texts'), $key, $label, 150);
    }
    $show = [];
    foreach (['flow', 'stages', 'projects', 'trainees', 'teachers', 'reviews'] as $key) {
        $show[$key] = ($part($input, 'show')[$key] ?? null) === true;
    }
    return [[
        'institute' => $institute, 'look' => $look, 'payment' => $payment, 'email' => $email, 'stages' => $stages, 'courses' => $courses,
        'teachers' => $people('teachers', 'Teacher', true), 'trainees' => $people('trainees', 'Trainee', true),
        'reviews' => array_map(fn($row) => ['name' => $text($row, 'name', 'Reviewer name', 80, true),
            'text' => $text($row, 'text', 'Review', 500, true)], $rows($input, 'reviews', 24)),
        'faqs' => array_map(fn($row) => ['question' => $text($row, 'question', 'A question', 150, true),
            'answer' => $text($row, 'answer', 'An answer', 800, true)], $rows($input, 'faqs', 24)),
        'texts' => $texts, 'show' => $show,
    ], array_values(array_unique($problems))];
}
