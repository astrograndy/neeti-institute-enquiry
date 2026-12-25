<?php
// The owner's panel at /admin. Everything it changes is kept in the data and uploads folders.
declare(strict_types=1);

const AUTH = DATA . '/auth.php';

function password_ready(): bool
{
    global $config;
    return is_file(AUTH) || strlen($config['admin_password']) >= 10;
}

function password_matches(string $user, string $password): bool
{
    global $config;
    $saved = read_data(AUTH);
    // Both are always checked, so the time taken does not tell which one was wrong.
    $right = $saved ? password_verify($password, $saved['hash']) : hash_equals($config['admin_password'], $password);
    return hash_equals($config['admin_user'], $user) && $right;
}

/** Changes whenever the password does, which signs out every other browser. */
function password_mark(): string
{
    global $config;
    return hash('sha256', (read_data(AUTH)['hash'] ?? '') . '|' . $config['admin_password']);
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
function send_story(array $site): string
{
    $info = $site['institute'];
    $line = fn($text) => str_replace(['|', "\n"], ['/', ' '], $text);
    $answer = google(['action' => 'save_story', 'story' => [
        'name' => $info['name'], 'headline' => $info['headline'], 'about' => $info['about'], 'phone' => $info['phone'], 'whatsapp' => $info['whatsapp'],
        'address' => $info['address'], 'hours' => $info['hours'], 'refund' => $info['refund'], 'logo' => absolute($info['logo']),
        'brochure' => absolute($info['brochure']), 'fee_link' => $site['payment']['upi'] ? address() . '/payment' : '',
        'courses' => implode("\n", array_map(fn($course) => $line($course['name']) . ' | ' . $line($course['goal']) . ' | ' . duration($course) . ' | '
            . rupees($course['fee']), courses($site))),
        'admin_email' => $site['email']['admin_email'], 'counsellors' => $site['email']['counsellors'],
        'demo_minutes' => (string) $site['email']['demo_minutes'], 'admission_form' => $site['email']['admission_form'],
    ]]);
    return ($answer['ok'] ?? false) === true && isset($answer['saved']) ? 'saved' : ($answer === null ? 'offline' : 'old');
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
    session_set_cookie_params(['path' => '/admin', 'httponly' => true, 'samesite' => 'Strict',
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
            ['key' => $_SESSION['key'], 'name' => e(site()['institute']['name']), 'logo' => logo(site())]), site())) : not_found();
    }
    $_SESSION['seen'] = time();
    if (!$post) {
        if ($path === '/admin') {
            send(200, 'text/html; charset=utf-8', finish(fill(template('admin'), ['key' => $_SESSION['key'], 'name' => e(site()['institute']['name']), 'logo' => logo(site()),
                'state' => json_encode(['site' => site(), 'version' => version(), 'sample' => read_data(DATA . '/default.php'), 'user' => $config['admin_user'],
                    'google' => $config['webhook_url'] !== '' && $config['webhook_token'] !== '', 'handed' => is_file(AUTH),
                    'older' => count(glob(DATA . '/older-*.php'))], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG)]), site()));
        }
        not_found();
    }
    if ($path === '/admin/upload') {
        upload();
    }
    $body = $path === '/admin/logout' ? [] : body_json(2_000_000);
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
            if (is_file(DATA . '/site.php')) {
                copy(DATA . '/site.php', DATA . '/older-' . gmdate('Ymd-His') . '.php');
                $older = glob(DATA . '/older-*.php');
                array_map('unlink', array_slice($older, 0, max(0, count($older) - 15)));
            }
            if (!write_data(DATA . '/site.php', $site)) {
                refuse('The data folder cannot be written to. Ask your hosting company to allow it.', 500);
            }
            reply(200, ['ok' => true, 'site' => $site, 'version' => version(), 'emails' => send_story($site)]);
        case '/admin/undo':
            $older = glob(DATA . '/older-*.php');
            $last = end($older);
            if (!$last || !rename($last, DATA . '/site.php')) {
                refuse('There is no earlier version to go back to.');
            }
            send_story(read_data(DATA . '/site.php'));
            reply(200, ['ok' => true]);
        case '/admin/password':
            $new = is_string($body['new'] ?? null) ? $body['new'] : '';
            if (!allowed('login', 5, 50, 900) || !password_matches($config['admin_user'], is_string($body['old'] ?? null) ? $body['old'] : '')) {
                refuse('The current password is wrong.', 401);
            }
            if (strlen($new) < 10 || strlen($new) > 72) {
                refuse('Use a new password of 10 to 72 characters.');
            }
            if (!write_data(AUTH, ['hash' => password_hash($new, PASSWORD_DEFAULT)])) {
                refuse('The data folder cannot be written to. Ask your hosting company to allow it.', 500);
            }
            $_SESSION['mark'] = password_mark();
            reply(200, ['ok' => true]);
    }
    not_found();
}
