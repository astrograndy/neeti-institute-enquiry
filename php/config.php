<?php
// Your private settings. Keep this file on your hosting only. Never send it to anyone.
// Everything else (name, courses, fees, colours, photos) is filled in at /admin
return [
    // 1. Sign-in for the admin panel. Use a password of at least 10 characters.
    //    It can be changed later inside the panel.
    'admin_user' => 'admin',
    'admin_password' => '',

    // 2 and 3 can stay empty. The panel connects Google by itself, under Google account.
    // 2. The Google Apps Script link. It ends in /exec
    'webhook_url' => '',

    // 3. The value of WEBHOOK_TOKEN (Apps Script > Project Settings > Script Properties)
    'webhook_token' => '',

    // 4. Your website address, such as https://example.com
    'site_url' => '',
];
