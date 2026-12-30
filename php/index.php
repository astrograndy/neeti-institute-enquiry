<?php
// The institute website for ordinary PHP hosting. The form rules match enquiry_server.py.
declare(strict_types=1);

require __DIR__ . '/lib.php';
require __DIR__ . '/render.php';

const LEARNING_MODES = ['Online Classes (Google Meet)', 'Offline Classroom', 'Not decided yet'];

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
if ($path === '/healthz') {
    reply(200, ['ok' => true]);
}

// Inside the program the panel is always /admin, whatever address this website chose for it.
$asked = strtolower($path);
if ($asked === admin_base() || str_starts_with($asked, admin_base() . '/')) {
    if ($path !== $asked) {
        header('Location: ' . admin_base(), true, 302);
        exit;
    }
    $path = '/admin' . substr($path, strlen(admin_base()));
} elseif ($path === '/admin' || str_starts_with($path, '/admin/')) {
    not_found();
}

/** Google Sheets shows text that starts like a formula as text, instead of running it. */
function safe(string $text): string
{
    return $text !== '' && str_contains('=+-@', $text[0]) ? "'" . $text : $text;
}

function save(array $enquiry, mixed $id): void
{
    if (!is_string($id) || !preg_match('/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/D', $id)) {
        refuse('Please reload the form and try again.');
    }
    if ((google($enquiry + ['request_id' => $id])['ok'] ?? null) !== true) {
        refuse('We couldn’t confirm your submission. Please try again.', 502);
    }
}

function submission(): array
{
    $length = $_SERVER['CONTENT_LENGTH'] ?? '';
    $type = strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0]));
    if ($type !== 'application/json' || !preg_match('/^[0-9]{1,5}$/D', $length) || (int) $length < 1 || (int) $length > 12000) {
        refuse('Invalid submission.');
    }
    if (!allowed('form', 5, 30, 60)) {
        header('Retry-After: 60');
        refuse('Too many attempts. Try again in a minute.', 429);
    }
    $raw = file_get_contents('php://input');
    $body = json_decode($raw, true);
    if (!is_array($body) || !str_starts_with(ltrim($raw), '{')) {
        refuse('Invalid submission.');
    }
    return $body;
}

function enquire(array $body, array $site): never
{
    if (!empty($body['website'])) {
        reply(200, ['ok' => true]); // Only a robot fills in the hidden field.
    }
    $enquiry = [];
    foreach (['student_name' => 150, 'mobile' => 40, 'course' => 200, 'question' => 1200] as $field => $limit) {
        $value = clean($body[$field] ?? null);
        // Counted as JavaScript does: characters beyond U+FFFF count twice.
        $size = characters($value) + preg_match_all('/[\x{10000}-\x{10FFFF}]/u', $value);
        if (($value === '' && $field !== 'question') || $size > $limit) {
            refuse('Please check the enquiry fields and try again.');
        }
        if ($field === 'mobile' && !preg_match('/^[0-9]{10}$/D', $value)) {
            refuse('Please enter a valid mobile number.');
        }
        $enquiry[$field] = $field === 'mobile' ? $value : safe($value);
    }
    if (!isset(courses($site)[$enquiry['course']]) && $enquiry['course'] !== GUIDANCE) {
        refuse('Please choose a course from the list.');
    }
    $mode = $body['learning_mode'] ?? null;
    if (!in_array($mode, LEARNING_MODES, true)) {
        refuse('Please choose a learning mode.');
    }
    $category = array_key_exists('learner_category', $body) ? $body['learner_category'] : '';
    if (!in_array($category, ['', ...array_column($site['stages'], 'learner')], true)) {
        refuse('Please choose a valid learner category.');
    }
    $details = [$enquiry['question'], 'Preferred learning mode: ' . $mode, $category ? 'Learner category: ' . $category : ''];
    if (($body['wants_demo'] ?? null) === true) {
        $time = $body['demo_time'] ?? null;
        $india = new DateTimeZone('Asia/Kolkata');
        $slot = is_string($time) ? DateTimeImmutable::createFromFormat('!Y-m-d\TH:i', $time, $india) : false;
        if (!$slot || $slot->format('Y-m-d\TH:i') !== $time) {
            refuse('Please choose a valid demo date and time.');
        }
        if ($slot <= new DateTimeImmutable('now', $india)) {
            refuse('Please choose a demo date and time in the future.');
        }
        $details[] = 'Free demo requested: ' . $slot->format('Y-m-d H:i') . ' IST';
    }
    $enquiry['question'] = implode("\n", array_filter($details, fn($line) => $line !== ''));
    $email = $body['student_email'] ?? '';
    if ($email === '' || (is_string($email) && clean($email) === '')) {
        refuse('Please enter your email address.');
    }
    $email = clean($email);
    if (characters($email) > 254 || safe($email) !== $email || !preg_match('/^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/Du', $email)) {
        refuse('Please enter a valid email address.');
    }
    $enquiry['student_email'] = $email;
    if (($body['demo_follow_up'] ?? null) === 'yes') {
        $enquiry['demo_follow_up'] = true;
    }
    save($enquiry, $body['request_id'] ?? null);
    reply(200, ['ok' => true]);
}

function syllabus_key(string $slug): string
{
    global $config;
    return substr(hash_hmac('sha256', 'syllabus:' . $slug, $config['webhook_token']), 0, 24);
}

/** Save the details of a UPI payment that a student reports. Only the owner can see whether it arrived. */
function report_payment(array $body, array $site): never
{
    [$name, $mobile, $course, $reference] = array_map(fn($key) => clean($body[$key] ?? null), ['student_name', 'mobile', 'course', 'reference']);
    if ($name === '' || characters($name) > 150) {
        refuse('Please enter your name.');
    }
    if (!preg_match('/^[0-9]{10}$/D', $mobile)) {
        refuse('Please enter a valid mobile number.');
    }
    $plan = courses($site)[$course] ?? null;
    if (!$plan) {
        refuse('Please choose a course from the list.');
    }
    if (!preg_match('/^[0-9]{12}$/D', $reference)) {
        refuse('Enter the 12-digit UPI reference number from your payment app.');
    }
    save(['student_name' => safe($name), 'mobile' => $mobile, 'course' => $course,
        'question' => "PAYMENT REPORTED, check it in your UPI app\nFee: ₹{$plan['fee']}\nUPI reference: $reference"], $body['request_id'] ?? null);
    reply(200, ['ok' => true, 'syllabus' => "/syllabus?course={$plan['id']}&key=" . syllabus_key($plan['id'])]);
}

if (($config['keep_in_sheet'] ?? false) && preg_match('#^/uploads/([a-z0-9]+\.(png|jpg|webp|pdf))$#D', $path, $match)) {
    $picture = base64_decode(store_get('file-' . $match[1]) ?? '', true); // Apache sends it by itself from now on.
    $picture && file_put_contents(UPLOADS . '/' . $match[1], $picture)
        ? send(200, ['png' => 'image/png', 'jpg' => 'image/jpeg', 'webp' => 'image/webp', 'pdf' => 'application/pdf'][$match[2]], $picture) : not_found();
}
$site = site();
$pays = $site['payment']['upi'] !== '';
$by_id = array_column(courses($site), null, 'id');
$html = 'text/html; charset=utf-8';

if ($path === '/admin' || str_starts_with($path, '/admin/')) {
    require __DIR__ . '/admin.php';
    admin($path);
}
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    match (true) {
        $path === '/enquiries' => enquire(submission(), $site),
        $path === '/payments' && $pays => report_payment(submission(), $site),
        default => not_found(),
    };
}
if ($path === '/') {
    send(200, $html, render_home($site));
}
if ($path === '/payment' && $pays) {
    send(200, $html, render_payment($site));
}
if ($path === '/privacy') {
    send(200, $html, render_privacy($site));
}
if ($path === '/courses') {
    send(200, $html, render_courses($site));
}
if (preg_match('#^/courses/([a-z0-9-]*)(/?)$#D', $path, $match)) {
    if ($match[2] || $match[1] === '') { // One address for each page, so search engines do not see copies.
        header('Location: ' . rtrim('/courses/' . $match[1], '/'), true, 301);
        exit;
    }
    isset($by_id[$match[1]]) ? send(200, $html, render_course($by_id[$match[1]], $site)) : not_found();
}
if ($path === '/syllabus') {
    $id = is_string($_GET['course'] ?? null) ? $_GET['course'] : '';
    $key = is_string($_GET['key'] ?? null) ? $_GET['key'] : '';
    if (isset($by_id[$id]) && $config['webhook_token'] !== '' && hash_equals(syllabus_key($id), $key)) {
        send(200, $html, render_syllabus($by_id[$id], $site));
    }
}
if ($path === '/robots.txt') {
    send(200, 'text/plain; charset=utf-8', "User-agent: *\nDisallow: " . (admin_base() === '/admin' ? '/admin' : '') . "\n\nSitemap: " . address() . "/sitemap.xml\n");
}
if ($path === '/sitemap.xml') {
    send(200, 'application/xml; charset=utf-8', sitemap($site));
}
if ($path === '/check') {
    reply(200, ['php' => PHP_VERSION, 'curl' => function_exists('curl_init'), 'token_filled' => $config['webhook_token'] !== '',
        'google_link_ok' => (bool) preg_match('#^https://script\.google\.com/macros/s/[\w-]+/exec$#D', $config['webhook_url']),
        'admin_password_filled' => strlen($config['admin_password']) >= 8, 'can_save' => is_writable(DATA) && is_writable(UPLOADS)]);
}
not_found();
