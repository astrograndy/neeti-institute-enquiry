<?php
// The owner's panel at /admin. Everything it changes is kept in the data and uploads folders.
declare(strict_types=1);

const AUTH = DATA . '/auth.php';

function password_ready(): bool
{
    global $config;
    return load('auth') || strlen($config['admin_password']) >= 8;
}

function password_matches(string $user, string $password): bool
{
    global $config;
    $saved = load('auth');
    if (!$saved && ($config['keep_in_sheet'] ?? false) && @file_get_contents(store_note('auth')) === 'failed') {
        refuse('Google did not answer. Try again in a minute.', 502); // The password may have been changed.
    }
    // Both are always checked, so the time taken does not tell which one was wrong.
    $right = $saved ? password_verify($password, $saved['hash']) : hash_equals($config['admin_password'], $password);
    return hash_equals(strtolower($config['admin_user']), strtolower($user)) && $right;
}

/** Changes whenever the password does, which signs out every other browser. */
function password_mark(): string
{
    global $config;
    return hash('sha256', (load('auth')['hash'] ?? '') . '|' . $config['admin_password']);
}

function body_json(int $limit): array
{
    if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > $limit) {
        refuse('This is too large to save.');
    }
    $body = json_decode(file_get_contents('php://input'), true);
    return is_array($body) ? $body : refuse('Invalid request.');
}

function version(): string
{
    return is_file(DATA . '/site.php') ? md5_file(DATA . '/site.php') : 'new';
}

/** The name, courses and contact details that the Google script uses in its emails. */
function story(array $site): array
{
    $info = $site['institute'];
    if (str_contains($info['phone'], '00000 00000')) {
        $info['name'] = ''; // Still the sample details. Without a name, the script keeps student emails waiting.
    }
    $line = fn($text) => str_replace(['|', "\n"], ['/', ' '], $text);
    return [
        'name' => $info['name'], 'headline' => $info['headline'], 'about' => $info['about'], 'phone' => $info['phone'], 'whatsapp' => $info['whatsapp'],
        'address' => $info['address'], 'hours' => $info['hours'], 'refund' => $info['refund'], 'logo' => absolute($info['logo']),
        'brochure' => absolute($info['brochure']), 'fee_link' => $site['payment']['upi'] ? address() . '/payment' : '',
        'courses' => implode("\n", array_map(fn($course) => $line($course['name']) . ' | ' . $line($course['goal']) . ' | ' . duration($course) . ' | '
            . rupees($course['fee']), courses($site))),
        'admin_email' => $site['email']['admin_email'], 'counsellors' => $site['email']['counsellors'],
        'calendar_id' => $site['email']['calendar_id'], 'email_note' => $site['email']['email_note'],
        'demo_minutes' => (string) $site['email']['demo_minutes'], 'admission_form' => $site['email']['admission_form'],
    ];
}

function send_story(array $site, ?array $before = null): string
{
    $old = $before ? story($before) : [];
    // An empty box that was empty before must not wipe an answer typed straight into the Sheet.
    $story = array_filter(story($site), fn($value, $key) => $value !== '' || ($old[$key] ?? '') !== '', ARRAY_FILTER_USE_BOTH);
    $answer = google(['action' => 'save_story', 'story' => $story]);
    return ($answer['ok'] ?? false) === true && isset($answer['saved']) ? 'saved' : ($answer === null ? 'offline' : 'old');
}

/** The Google script for this website. It already holds the secret that both sides must know. */
function google_script(): string
{
    global $config;
    if ($config['webhook_token'] === '') {
        $config['webhook_token'] = bin2hex(random_bytes(24));
        if (!write_data(DATA . '/connection.php', ['webhook_url' => $config['webhook_url'], 'webhook_token' => $config['webhook_token']])) {
            refuse('The data folder cannot be written to. Ask your hosting company to allow it.', 500);
        }
    }
    return str_replace('WEBHOOK_TOKEN: apexToken_,', 'WEBHOOK_TOKEN: () => ' . json_encode($config['webhook_token']) . ',', template('google-script'));
}

/** Ask the Google script about its account, and explain in plain words when that fails. */
function google_status(array $link): array
{
    $answer = google(['action' => 'status'], $link);
    if (is_array($answer['status'] ?? null)) {
        return $answer['status'];
    }
    refuse($answer === null ? 'Google did not answer. In Apps Script, check that the web app is deployed with “Who has access” set to Anyone.'
        : (($answer['error'] ?? '') === 'unauthorized' ? 'The secret does not match. Copy the script from step 2 again, or paste the WEBHOOK_TOKEN of your existing script.'
        : (($answer['error'] ?? '') === 'setup_required' ? 'Run setUpInstitute once in Apps Script, then try again.' : 'Your Google script is an older one. Replace it with the script from step 2 and deploy a new version.')), 502);
}

function connect(array $body): never
{
    global $config;
    if ($config['keep_in_sheet'] ?? false) {
        refuse('On this hosting, change the Google script link and token in the hosting settings.');
    }
    $link = ['webhook_url' => clean($body['url'] ?? ''), 'webhook_token' => clean($body['token'] ?? '') ?: $config['webhook_token']];
    if (!preg_match('#^https://script\.google\.com/macros/s/[\w-]+/exec$#D', $link['webhook_url'])) {
        refuse('Paste the web app link from Apps Script. It starts with https://script.google.com/macros/s/ and ends in /exec');
    }
    if ($link['webhook_token'] === '') {
        refuse('Copy the script in step 2 first.');
    }
    $status = google_status($link); // Saved only if it works.
    if (!write_data(DATA . '/connection.php', $link)) {
        refuse('The data folder cannot be written to. Ask your hosting company to allow it.', 500);
    }
    $config = array_replace($config, $link);
    send_story(site());
    reply(200, ['ok' => true, 'status' => $status]);
}

/** The buyer's only Google step: their Sheet link, the email for alerts and, if they like, a calendar. */
function use_sheet(array $body): never
{
    global $config;
    load('auth'); // Read before the Sheet changes.
    $link = clean($body['sheet'] ?? '');
    if (!preg_match('#^https://docs\.google\.com/spreadsheets/d/([\w-]{20,100})#', $link, $match)) {
        refuse('Paste the whole link of the Google Sheet. It starts with https://docs.google.com/spreadsheets/d/');
    }
    $site = site();
    $site['email']['admin_email'] = clean($body['email'] ?? '');
    $site['email']['calendar_id'] = clean($body['calendar'] ?? '');
    if (!filter_var($site['email']['admin_email'], FILTER_VALIDATE_EMAIL)) {
        refuse('Fill in the email address that should get new enquiries.');
    }
    if ($site['email']['calendar_id'] !== '' && !filter_var($site['email']['calendar_id'], FILTER_VALIDATE_EMAIL)) {
        refuse('Calendar ID should look like an email address. Leave it empty if you are not sure.');
    }
    $answer = google(['action' => 'use_sheet', 'sheet_id' => $match[1]]);
    if (($answer['ok'] ?? false) !== true) {
        $account = $answer['account'] ?? '';
        refuse(match ($answer['error'] ?? 'none') {
            'sheet_not_shared' => "The Sheet cannot be changed yet. Share it with $account as Editor, then try again.",
            'sheet_in_use' => 'Another website already uses this Sheet. Make a new one.',
            'unexpected_sheet_headers' => 'This Sheet has an Enquiries tab with other headings. Use a new, empty Sheet.',
            'none' => 'Google did not answer. Try again in a minute.',
            'unauthorized' => 'This website is not on the list of client websites. Ask the person who sold it to you.',
            default => 'The Google script is an older one. Ask the person who set it up to install the newest.',
        }, 502);
    }
    if ($config['keep_in_sheet'] ?? false) { // The new Sheet has no copy yet.
        foreach (['site' => $site, 'auth' => load('auth')] as $name => $data) {
            $data && store_put($name, json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        }
        foreach (glob(UPLOADS . '/*.{png,jpg,webp,pdf}', GLOB_BRACE) as $file) {
            store_put('file-' . basename($file), base64_encode(file_get_contents($file)));
        }
    }
    if (!write_data(DATA . '/site.php', $site)) {
        refuse('The data folder cannot be written to. Ask your hosting company to allow it.', 500);
    }
    send_story($site);
    reply(200, ['ok' => true, 'status' => google_status($config), 'email' => $site['email'], 'version' => version()]);
}

/** Pass a request about enquiries on to the Google Sheet, which keeps them. */
function enquiries(array $request): never
{
    $answer = google($request);
    if (($answer['ok'] ?? false) !== true) {
        refuse($answer === null ? 'The Google Sheet did not answer. Check the Google account section, then try again.'
            : (str_starts_with($answer['error'] ?? '', 'invalid_demo') ? 'Choose the demo date and time.' : 'The Google Sheet refused this. Check that it has the newest script.'), 502);
    }
    reply(200, $answer);
}

function upload(): never
{
    $file = $_FILES['file'] ?? null;
    if (!is_array($file) || $file['error'] !== UPLOAD_ERR_OK || $file['size'] > 5_000_000) {
        refuse('The file could not be uploaded. Use one smaller than 5 MB.');
    }
    $size = @getimagesize($file['tmp_name']);
    $type = $size ? ([IMAGETYPE_PNG => 'png', IMAGETYPE_JPEG => 'jpg', IMAGETYPE_WEBP => 'webp'][$size[2]] ?? null)
        : (file_get_contents($file['tmp_name'], false, null, 0, 5) === '%PDF-' ? 'pdf' : null);
    if (!$type || ($type === 'pdf') !== (($_POST['kind'] ?? '') === 'pdf')) {
        refuse(($_POST['kind'] ?? '') === 'pdf' ? 'Choose a PDF file.' : 'Choose a PNG, JPG or WebP picture.');
    }
    // The name is ours and the ending follows from the content, so an uploaded file can never run as a program.
    $name = bin2hex(random_bytes(8)) . '.' . $type;
    if ($GLOBALS['config']['keep_in_sheet'] ?? false) {
        if ($file['size'] > 300_000) {
            refuse($type === 'pdf' ? 'This hosting keeps files up to 300 KB. Put the PDF in Google Drive and paste its link.' : 'Use a picture smaller than 300 KB.');
        }
        store_put('file-' . $name, base64_encode(file_get_contents($file['tmp_name'])));
    }
    if (!move_uploaded_file($file['tmp_name'], UPLOADS . '/' . $name)) {
        refuse('The uploads folder cannot be written to. Ask your hosting company to allow it.', 500);
    }
    reply(200, ['ok' => true, 'link' => '/uploads/' . $name]);
}

function admin(string $path): never
{
    global $config;
    $post = $_SERVER['REQUEST_METHOD'] === 'POST';
    header('Referrer-Policy: same-origin');
    if (!password_ready()) {
        send(503, 'text/html; charset=utf-8', finish(fill(template('admin-off'), []), site()));
    }
    session_name('admin');
    session_set_cookie_params(['path' => admin_base(), 'httponly' => true, 'samesite' => 'Strict',
        'secure' => ($_SERVER['HTTPS'] ?? '') === 'on' || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https']);
    session_start(['use_strict_mode' => true, 'gc_maxlifetime' => 14400]);
    $signed = hash_equals($_SESSION['mark'] ?? '', password_mark()) && ($_SESSION['seen'] ?? 0) > time() - 14400;
    $_SESSION['key'] ??= bin2hex(random_bytes(16));
    if ($post && !hash_equals($_SESSION['key'], $_SERVER['HTTP_X_ADMIN_KEY'] ?? '')) {
        refuse('This page is old. Reload it and try again.', 403);
    }
    if ($post && $path === '/admin/login') {
        if (!allowed('login', 5, 50, 900, false)) {
            refuse('Too many wrong passwords. Try again in 15 minutes.', 429);
        }
        $body = body_json(2000);
        if (!password_matches(clean($body['user'] ?? ''), is_string($body['password'] ?? null) ? $body['password'] : '')) {
            allowed('login', 5, 50, 900);
            refuse('The username or password is wrong.', 401);
        }
        session_regenerate_id(true);
        $_SESSION = ['mark' => password_mark(), 'seen' => time(), 'key' => bin2hex(random_bytes(16))];
        reply(200, ['ok' => true]);
    }
    if (!$signed) {
        $post ? refuse('You were signed out. Sign in again.', 401) : null;
        $path === '/admin' ? send(200, 'text/html; charset=utf-8', finish(fill(template('admin-login'),
            ['key' => $_SESSION['key'], 'base' => admin_base(), 'name' => e(site()['institute']['name']), 'logo' => logo(site())]), site())) : not_found();
    }
    $_SESSION['seen'] = time();
    if (!$post) {
        if ($path === '/admin') {
            send(200, 'text/html; charset=utf-8', finish(fill(template('admin'), ['key' => $_SESSION['key'], 'base' => admin_base(), 'name' => e(site()['institute']['name']), 'logo' => logo(site()),
                'state' => json_encode(['site' => site(), 'version' => version(), 'sample' => read_data(DATA . '/default.php'), 'user' => $config['admin_user'],
                    'google' => $config['webhook_url'] !== '' && $config['webhook_token'] !== '', 'handed' => is_file(AUTH), 'link' => $config['webhook_url'],
                    'texts' => array_map(fn($text) => ['label' => $text[0], 'usual' => $text[1]], TEXTS),
                    'older' => count(glob(DATA . '/older-*.php'))], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG)]), site()));
        }
        not_found();
    }
    if ($path === '/admin/upload') {
        upload();
    }
    $body = $path === '/admin/logout' ? [] : body_json(2_000_000);
    if (!in_array($path, ['/admin/logout', '/admin/password'], true)) {
        session_write_close(); // A slow answer from Google must not hold up the rest of the panel.
    }
    switch ($path) {
        case '/admin/logout':
            session_destroy();
            reply(200, ['ok' => true]);
        case '/admin/preview':
            [$site, $problems] = check_site($body['site'] ?? null);
            $problems ? reply(400, ['ok' => false, 'problems' => $problems]) : reply(200, ['ok' => true, 'page' => render_home($site)]);
        case '/admin/save':
            [$site, $problems] = check_site($body['site'] ?? null);
            if ($problems) {
                reply(400, ['ok' => false, 'problems' => $problems]);
            }
            if (($body['version'] ?? '') !== version()) {
                refuse('Someone else saved changes after you opened this page. Reload it before you save.', 409);
            }
            $before = is_file(DATA . '/site.php') ? file_get_contents(DATA . '/site.php') : null;
            $old = read_data(DATA . '/site.php');
            keep('site', $site);
            if ($before) {
                file_put_contents(DATA . '/older-' . gmdate('Ymd-His') . '.php', $before);
                $older = glob(DATA . '/older-*.php');
                array_map('unlink', array_slice($older, 0, max(0, count($older) - 15)));
            }
            reply(200, ['ok' => true, 'site' => $site, 'version' => version(), 'emails' => send_story($site, $old)]);
        case '/admin/script':
            reply(200, ['ok' => true, 'script' => google_script(), 'manifest' => template('google-manifest')]);
        case '/admin/connect':
            connect($body);
        case '/admin/sheet':
            use_sheet($body);
        case '/admin/status':
            reply(200, ['ok' => true, 'status' => google_status($config)]);
        case '/admin/enquiries':
            enquiries(['action' => 'panel_list', 'query' => clean($body['query'] ?? ''), 'offset' => (int) ($body['offset'] ?? 0)]);
        case '/admin/enquiry':
            enquiries(['action' => 'panel_update', 'id' => clean($body['id'] ?? ''), 'changes' => is_array($body['changes'] ?? null) ? $body['changes'] : []]);
        case '/admin/undo':
            $older = glob(DATA . '/older-*.php');
            $last = end($older);
            if (!$last) {
                refuse('There is no earlier version to go back to.');
            }
            $old = read_data(DATA . '/site.php');
            keep('site', read_data($last));
            unlink($last);
            send_story(read_data(DATA . '/site.php'), $old);
            reply(200, ['ok' => true]);
        case '/admin/password':
            $new = is_string($body['new'] ?? null) ? $body['new'] : '';
            if (!allowed('login', 5, 50, 900) || !password_matches($config['admin_user'], is_string($body['old'] ?? null) ? $body['old'] : '')) {
                refuse('The current password is wrong.', 401);
            }
            if (strlen($new) < 8 || strlen($new) > 72) {
                refuse('Use a new password of 8 to 72 characters.');
            }
            keep('auth', ['hash' => password_hash($new, PASSWORD_DEFAULT)]);
            $_SESSION['mark'] = password_mark();
            reply(200, ['ok' => true]);
    }
    not_found();
}
