<?php
// The Apex website for ordinary PHP hosting. build_php.py makes the pages; the rules here match enquiry_server.py.
declare(strict_types=1);

const HOME = 'https://apex-skill-academy.onrender.com'; // The address in the built pages, replaced below by your own.
const LEARNING_MODES = ['Online Classes (Google Meet)', 'Offline Classroom', 'Not decided yet'];
const CATEGORIES = ['', 'School student (Classes 6–12)', 'Middle school student (Classes 6–8)', 'High school student (Classes 9–12)',
    'College student or recent graduate', 'Working professional', 'Business owner or freelancer', 'Not sure yet'];

$config = (static fn() => require __DIR__ . '/config.php')();
$courses = (static fn() => require __DIR__ . '/pages/courses.php')();
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$post = $_SERVER['REQUEST_METHOD'] === 'POST';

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
    send($status, 'application/json', json_encode($result, JSON_UNESCAPED_SLASHES));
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

/** Send a built page. Its first line only stops the file from being opened directly. */
function page(string $name, string $type = 'text/html; charset=utf-8', array $changes = []): never
{
    global $config;
    $file = __DIR__ . '/pages/' . $name . '.php';
    if (!is_file($file)) {
        not_found();
    }
    $site = rtrim(trim($config['site_url']), '/');
    if ($site === '' && preg_match('/^[a-z0-9.-]+(:\d+)?$/iD', $_SERVER['HTTP_HOST'] ?? '')) {
        $site = 'https://' . $_SERVER['HTTP_HOST'];
    }
    $body = explode("\n", file_get_contents($file), 2)[1];
    send(200, $type, strtr($body, [HOME => $site] + $changes));
}

function clean(mixed $value): string
{
    return is_string($value) ? preg_replace('/^[\s\p{Z}]+|[\s\p{Z}]+$/u', '', $value) : '';
}

/** Google Sheets shows text that starts like a formula as text, instead of running it. */
function safe(string $text): string
{
    return $text !== '' && str_contains('=+-@', $text[0]) ? "'" . $text : $text;
}

function characters(string $text): int
{
    return preg_match_all('/./su', $text);
}

/** Five submissions a minute from one visitor, thirty in all. */
function allowed(): bool
{
    $file = @fopen(sys_get_temp_dir() . '/apex-' . md5(__DIR__) . '.json', 'c+');
    if (!$file || !flock($file, LOCK_EX)) {
        return true; // Better an unlimited form than one that refuses every student.
    }
    $now = time();
    $client = md5($_SERVER['REMOTE_ADDR'] ?? '');
    $recent = array_values(array_filter(json_decode(stream_get_contents($file) ?: '[]', true) ?: [], fn($entry) => $entry[0] > $now - 60));
    $allowed = count($recent) < 30 && count(array_filter($recent, fn($entry) => $entry[1] === $client)) < 5;
    if ($allowed) {
        $recent[] = [$now, $client];
    }
    ftruncate($file, 0);
    rewind($file);
    fwrite($file, json_encode($recent));
    fclose($file);
    return $allowed;
}

function save(array $enquiry, mixed $id): void
{
    global $config;
    if (!is_string($id) || !preg_match('/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/D', $id)) {
        refuse('Please reload the form and try again.');
    }
    $request = curl_init($config['webhook_url']);
    curl_setopt_array($request, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => json_encode($enquiry + ['request_id' => $id, 'token' => $config['webhook_token']]),
        CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
        CURLOPT_FOLLOWLOCATION => true, // Apps Script answers through a redirect.
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 12,
    ]);
    $answer = curl_exec($request);
    $result = is_string($answer) ? json_decode($answer, true) : null;
    if (curl_getinfo($request, CURLINFO_RESPONSE_CODE) !== 200 || !is_array($result) || ($result['ok'] ?? null) !== true) {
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
    if (!allowed()) {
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

function enquire(array $body, array $courses): never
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
    if (!isset($courses[$enquiry['course']]) && $enquiry['course'] !== 'Help me choose a course') {
        refuse('Please choose a course from the list.');
    }
    $mode = $body['learning_mode'] ?? null;
    if (!in_array($mode, LEARNING_MODES, true)) {
        refuse('Please choose a learning mode.');
    }
    $category = array_key_exists('learner_category', $body) ? $body['learner_category'] : '';
    if (!in_array($category, CATEGORIES, true)) {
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
function report_payment(array $body, array $courses): never
{
    [$name, $mobile, $course, $reference] = array_map(fn($key) => clean($body[$key] ?? null), ['student_name', 'mobile', 'course', 'reference']);
    if ($name === '' || characters($name) > 150) {
        refuse('Please enter your name.');
    }
    if (!preg_match('/^[0-9]{10}$/D', $mobile)) {
        refuse('Please enter a valid mobile number.');
    }
    if (!isset($courses[$course])) {
        refuse('Please choose a course from the list.');
    }
    if (!preg_match('/^[0-9]{12}$/D', $reference)) {
        refuse('Enter the 12-digit UPI reference number from your payment app.');
    }
    [$slug, $fee] = $courses[$course];
    save(['student_name' => safe($name), 'mobile' => $mobile, 'course' => $course,
        'question' => "PAYMENT REPORTED, check it in your UPI app\nFee: ₹$fee\nUPI reference: $reference"], $body['request_id'] ?? null);
    reply(200, ['ok' => true, 'syllabus' => "/syllabus?course=$slug&key=" . syllabus_key($slug)]);
}

$upi = trim($config['upi_id']);
$pays = $upi === 'demo' || preg_match('/^[A-Za-z0-9._-]{2,128}@[A-Za-z0-9._-]{2,64}$/D', $upi);

if ($post) {
    match ($path) {
        '/enquiries' => enquire(submission(), $courses),
        '/payments' => report_payment(submission(), $courses),
        default => not_found(),
    };
}
if ($path === '/') {
    page($pays ? 'home' : 'home-without-payment');
}
if ($path === '/payment' && $pays) {
    page($upi === 'demo' ? 'payment-demo' : 'payment', changes: ['owner@placeholder' => $upi]);
}
if ($path === '/courses') {
    page('courses-list');
}
if (preg_match('#^/courses/([a-z0-9-]*)(/?)$#D', $path, $match)) {
    if ($match[2] || $match[1] === '') { // One address for each page, so search engines do not see copies.
        header('Location: ' . rtrim('/courses/' . $match[1], '/'), true, 301);
        exit;
    }
    page('course-' . $match[1]);
}
if ($path === '/syllabus') {
    $slug = is_string($_GET['course'] ?? null) ? $_GET['course'] : '';
    $key = is_string($_GET['key'] ?? null) ? $_GET['key'] : '';
    if (in_array($slug, array_column($courses, 0), true) && $config['webhook_token'] !== '' && hash_equals(syllabus_key($slug), $key)) {
        page('syllabus-' . $slug);
    }
}
if ($path === '/robots.txt') {
    page('robots', 'text/plain; charset=utf-8');
}
if ($path === '/sitemap.xml') {
    page('sitemap', 'application/xml; charset=utf-8');
}
if ($path === '/check') {
    reply(200, ['php' => PHP_VERSION, 'curl' => function_exists('curl_init'), 'token_filled' => $config['webhook_token'] !== '',
        'google_link_ok' => (bool) preg_match('#^https://script\.google\.com/macros/s/[\w-]+/exec$#D', $config['webhook_url'])]);
}
not_found();
