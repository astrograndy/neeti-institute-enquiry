<?php
// config.php for Docker hosting such as Render. The private values come from the hosting's settings.
if (getenv('RENDER') && filter_var($_SERVER['HTTP_CF_CONNECTING_IP'] ?? '', FILTER_VALIDATE_IP)) {
    // Render sits behind Cloudflare, which sets this itself. X-Forwarded-For can be faked.
    $_SERVER['REMOTE_ADDR'] = $_SERVER['HTTP_CF_CONNECTING_IP'];
}
$value = fn(string $name) => trim((string) getenv($name));
return [
    'admin_path' => $value('ADMIN_PATH') ?: 'admin',
    'admin_user' => $value('ADMIN_USER') ?: 'admin',
    'admin_password' => $value('ADMIN_PASSWORD'),
    'webhook_url' => $value('NEETI_WEBHOOK_URL'),
    'webhook_token' => $value('NEETI_WEBHOOK_TOKEN'),
    'site_url' => $value('SITE_URL') ?: $value('RENDER_EXTERNAL_URL'),
    'upi_id' => $value('UPI_ID'),
    'keep_in_sheet' => true, // Files written here are lost when the service sleeps.
];
