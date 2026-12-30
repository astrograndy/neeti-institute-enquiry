<?php
// Builds every public page from the institute's details and the page templates.
declare(strict_types=1);

function template(string $name): string
{
    return explode("\n", file_get_contents(__DIR__ . "/templates/$name.php"), 2)[1];
}

function shade(string $colour, float $amount): string
{
    // Below zero mixes with black, above zero with white.
    $to = $amount < 0 ? 0 : 255;
    return '#' . implode('', array_map(fn($part) => sprintf('%02x', (int) round(hexdec($part) + ($to - hexdec($part)) * abs($amount))),
        str_split(substr($colour, 1), 2)));
}

/** The institute's colours, and the light theme alone if it chose that. */
function finish(string $page, array $site): string
{
    $brand = $site['look']['brand'];
    $colours = ['brand' => $brand, 'brand-dark' => shade($brand, -.2), 'brand-mid' => shade($brand, -.06), 'brand-deep' => shade($brand, -.45),
        'brand-night' => shade($brand, -.55), 'brand-bright' => $brand, 'brand-link' => $brand, 'accent' => $site['look']['accent']];
    $style = '<style>:root{' . implode('', array_map(fn($name, $value) => "--$name:$value;", array_keys($colours), $colours)) . '}</style>';
    $page = str_replace('<script src="/theme.js"></script>', $style . "\n" . '<script src="/theme.js"></script>', $page);
    return $site['look']['themes'] === 'light' ? preg_replace('/<html lang="en">/', '<html lang="en" data-only="light">', $page, 1) : $page;
}

function fill(string $page, array $values): string
{
    // One pass, so an answer that itself contains {{...}} is never filled in again.
    return preg_replace_callback('/\{\{(\w+)\}\}/', fn($match) => $values[$match[1]], $page);
}

function absolute(string $link): string
{
    return $link === '' || str_starts_with($link, 'https:') ? $link : address() . $link;
}

function json_ld(array $data): string
{
    return '<script type="application/ld+json">' . json_encode(['@context' => 'https://schema.org'] + $data,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG) . '</script>';
}

function tags(string $title, string $description, string $path, array $site): string
{
    $url = e(address() . $path);
    $image = absolute($site['look']['share'] ?: $site['institute']['logo']);
    return '<title>' . e($title) . "</title>\n<meta name=\"description\" content=\"" . e($description) . "\">\n"
        . "<meta property=\"og:type\" content=\"website\">\n<meta property=\"og:title\" content=\"" . e($title) . "\">\n"
        . '<meta property="og:description" content="' . e($description) . "\">\n<link rel=\"canonical\" href=\"$url\">\n<meta property=\"og:url\" content=\"$url\">"
        . ($image ? "\n<meta property=\"og:image\" content=\"" . e($image) . '">' : '')
        . ($site['look']['share'] ? "\n<meta name=\"twitter:card\" content=\"summary_large_image\">" : '');
}

function organisation(array $site): array
{
    $info = $site['institute'];
    return array_filter(['@type' => 'EducationalOrganization', '@id' => address() . '/#organisation', 'name' => $info['name'],
        'url' => address() . '/', 'description' => $info['about'], 'telephone' => $info['phone'], 'logo' => absolute($info['logo']),
        'address' => ['@type' => 'PostalAddress', 'streetAddress' => $info['address'], 'addressLocality' => $info['city'], 'addressCountry' => 'IN']]);
}

function icon(array $site): string
{
    $logo = $site['institute']['logo'];
    return $logo ? '<link rel="icon" href="' . e($logo === '/apex-logo.png' ? '/favicon.png' : $logo) . '">' : '';
}

function logo(array $site, string $size = ''): string
{
    return $site['institute']['logo'] ? '<img src="' . e($site['institute']['logo']) . '" alt=""' . $size . '>' : '';
}

function telephone(array $site): string
{
    return preg_replace('/[^0-9+]/', '', $site['institute']['phone']);
}

function whatsapp(array $site, string $message): string
{
    return e('https://wa.me/' . $site['institute']['whatsapp'] . '?text=' . rawurlencode($message));
}

function stage_courses(array $site, string $stage): array
{
    return array_filter(courses($site), fn($course) => $course['stage'] === $stage);
}

function course_links(array $site): string
{
    $html = '';
    foreach ($site['stages'] as $stage) {
        $links = implode('', array_map(fn($course) => '<li><a href="/courses/' . $course['id'] . '">' . e($course['name']) . '</a></li>',
            stage_courses($site, $stage['id'])));
        $html .= $links ? '<div><h3>' . e($stage['name']) . "</h3><ul>$links</ul></div>" : '';
    }
    return $html;
}

/** One mountain across all stages, climbing to a flag on the last one. */
function stages(array $site): string
{
    $stages = array_values(array_filter($site['stages'], fn($stage) => $stage['tab'] && stage_courses($site, $stage['id'])));
    $count = count($stages);
    if ($count < 2) {
        return '';
    }
    $html = '';
    foreach ($stages as $index => $stage) {
        $courses = stage_courses($site, $stage['id']);
        $near = fn($place) => (int) round(188 - 124 * $place / max(1, $count - 1));
        [$left, $right] = [$near($index), $near($index + 1)];
        $last = $index === $count - 1;
        $front = $last ? "M0 $left 150 14 230 84 300 70V200H0Z" : "M0 $left 105 " . ($left - 36) . ' 195 ' . ($right + 32) . " 300 {$right}V200H0Z";
        $back = $last ? 'M0 ' . ($left - 38) . ' 60 44 300 90V200H0Z' : 'M0 ' . ($left - 38) . ' 88 ' . ($left - 68) . ' 176 ' . ($right + 2) . ' 300 ' . ($right - 38) . 'V200H0Z';
        $html .= '<a href="#courses" data-tab="' . $index . '"><span><strong>' . e($stage['name']) . '</strong><small>' . e($stage['about']) . '</small><small>'
            . count($courses) . (count($courses) === 1 ? ' course' : ' courses') . ', from ' . rupees(min(array_column($courses, 'fee')))
            . '</small></span><svg viewBox="0 -20 300 200" preserveAspectRatio="none" aria-hidden="true"><path class="far" d="' . $back . '"/><path class="near" d="' . $front . '"/>'
            . ($last ? '<path d="M150 14V-14" stroke="var(--accent)" stroke-width="4"/><path d="M150-14l30 9-30 9z" fill="var(--accent)"/>' : '') . '</svg></a>';
    }
    return $html;
}

function catalogue(array $site): string
{
    $courses = [];
    foreach (courses($site) as $name => $course) {
        $courses[$name] = ['id' => $course['id'], 'duration' => duration($course), 'fee' => rupees($course['fee']),
            'length' => $course['length'] * ['days' => 1 / 7, 'weeks' => 1, 'months' => 4][$course['unit']], 'goal' => $course['goal'],
            'points' => $course['points'], 'weeks' => array_column($course['weeks'], 0), 'audience' => $course['audience'], 'batch' => $course['batch']];
    }
    $stages = array_map(fn($stage) => ['name' => $stage['name'], 'learner' => $stage['learner'],
        'tab' => $stage['tab'] && (bool) stage_courses($site, $stage['id']), 'courses' => array_keys(stage_courses($site, $stage['id']))], $site['stages']);
    return json_encode(['stages' => $stages, 'courses' => $courses], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG);
}

function people(array $site, string $kind, string $title): string
{
    if (!$site['show'][$kind] || !$site[$kind]) {
        return '';
    }
    $html = implode('', array_map(fn($person) => $kind === 'reviews'
        ? '<div class="person"><blockquote>' . e($person['text']) . '</blockquote><p>' . e($person['name']) . '</p></div>'
        : ($person['photo'] ? portrait($person) : '<div class="person"><h3>' . e($person['name']) . '</h3><p>' . e($person['about']) . '</p></div>'), $site[$kind]));
    return "<section class=\"section\" id=\"$kind\" aria-labelledby=\"$kind-title\"><h2 id=\"$kind-title\">$title</h2><div class=\"people\">$html</div></section>\n";
}

function portrait(array $person): string
{
    return '<div class="trainee-profile"><img src="' . e($person['photo']) . '" width="280" height="360" alt="Portrait of ' . e($person['name'])
        . '" loading="lazy"><div><h3>' . e($person['name']) . '</h3><p>' . e($person['about']) . '</p></div></div>';
}

/** Where classes happen, for the middle of a sentence. */
function places(array $site): string
{
    return ['both' => 'online on Google Meet, or in our classroom', 'online' => 'online on Google Meet', 'classroom' => 'in our classroom'][$site['institute']['modes']];
}

/** Put the institute's own sentences and class types in place of the usual ones. */
function reword(string $page, array $site): string
{
    $change = [];
    if ($site['institute']['modes'] !== 'both') {
        $online = $site['institute']['modes'] === 'online';
        $change = [
            TEXTS['courses_line'][1] => 'Learn ' . places($site) . '. Choose a course to book its free demo.',
            TEXTS['band_line'][1] => 'The demo is free, ' . places($site) . '.',
            'Join online or in the classroom' => 'Join ' . places($site),
            '<label class="choice"><input type="radio" name="learning_mode" value="' . ($online ? 'Offline Classroom" disabled>In the classroom' : 'Online Classes (Google Meet)" disabled>Online (Google Meet)') . '</label>' => '',
            'name="learning_mode" value="' . ($online ? 'Online Classes (Google Meet)"' : 'Offline Classroom"') => 'name="learning_mode" checked value="' . ($online ? 'Online Classes (Google Meet)"' : 'Offline Classroom"'),
            'Email, calendar and Meet link go out' => $online ? 'Email, calendar and Meet link go out' : 'Email and calendar invitation go out',
        ];
    }
    foreach (TEXTS as $key => [, $usual]) {
        if (($site['texts'][$key] ?? '') !== '') {
            $change[$usual] = e($site['texts'][$key]);
        }
    }
    return strtr($page, $change);
}

function render_home(array $site): string
{
    $info = $site['institute'];
    $courses = courses($site);
    $projects = array_filter($courses, fn($course) => $course['featured'] && $course['project']);
    $stages = $site['show']['stages'] ? stages($site) : '';
    $trainees = $site['show']['trainees'] ? implode('', array_map(fn($person) => $person['photo'] ? portrait($person)
        : '<div class="person"><h3>' . e($person['name']) . '</h3><p>' . e($person['about']) . '</p></div>', $site['trainees'])) : '';
    $keep = ['courses' => true, 'flow' => $site['show']['flow'], 'stages' => $stages !== '', 'trainees' => $trainees !== '', 'lesson' => false,
        'brochure' => $info['brochure'] !== '', 'projects' => $site['show']['projects'] && $projects];
    $page = preg_replace_callback('/<!--SHOWCASE (\w+)-->(.*?)<!--\/SHOWCASE-->/s', fn($match) => $keep[$match[1]] ? $match[2] : '', template('home'));
    // The examples on the page name this institute's own first course.
    $example = e((string) array_key_first($courses));
    $page = str_replace(['Asha, Spoken English,', 'For example, Excel or English'], ["Asha, $example,", "For example, $example"], $page);
    $tel = telephone($site);
    $contact = '<div><dt>Call</dt><dd><a href="tel:' . $tel . '">' . e($info['phone']) . '</a></dd></div>'
        . ($info['hours'] ? '<div><dt>Open</dt><dd>' . e($info['hours']) . '</dd></div>' : '')
        . '<div><dt>Visit</dt><dd>' . e($info['address']) . '<br><a href="https://www.google.com/maps/search/?api=1&amp;query='
        . rawurlencode(preg_replace('/[()]/', '', $info['address'])) . '" target="_blank" rel="noopener noreferrer">Open in Google Maps</a>'
        . ($info['hours'] ? '' : '<br>Please call before visiting.') . '</dd></div>';
    $page = fill($page, [
        'icon' => icon($site), 'name' => e($info['name']), 'headline' => e($info['headline']), 'about' => e($info['about']),
        'logo' => logo($site, ' width="60" height="60"'), 'phone' => e($info['phone']), 'tel' => $tel, 'address' => e($info['address']),
        'brochure' => e($info['brochure']), 'contact' => "<dl>$contact</dl>", 'course_cards' => '',
        'courses' => implode('', array_map(fn($name) => '<option>' . e((string) $name) . '</option>', array_keys($courses))) . '<option>' . GUIDANCE . '</option>',
        'courses_nav' => template('courses-button'), 'people' => people($site, 'teachers', 'Who teaches you') . people($site, 'reviews', 'What students say'),
        'refund' => $info['refund'] ? '<details><summary>What are the cancellation and refund terms?</summary><p>' . nl2br(e($info['refund'])) . '</p></details>' : '',
        'flow_note' => isset($courses['AI Automation & Workflow Builder']) ? 'You build a system like this in <a href="/courses/'
            . $courses['AI Automation & Workflow Builder']['id'] . '">AI Automation &amp; Workflow Builder</a>.' : 'This is how your booking reaches us.',
    ]);
    $chat = '';
    if ($info['whatsapp']) {
        $mascot = $site['look']['mascot'];
        $picture = $mascot === '/support.webp'
            ? '<picture><source srcset="/support-still.webp" media="(prefers-reduced-motion: reduce)"><img src="/support.webp" alt="" width="112" height="112"></picture>'
            : ($mascot ? '<img src="' . e($mascot) . '" alt="" width="112" height="112">' : 'WhatsApp');
        $chat = '<a class="chat' . ($mascot ? ' helper' : '') . '" aria-label="Chat with us on WhatsApp" title="Chat with us on WhatsApp" href="'
            . whatsapp($site, "Hi {$info['name']}, I have an enquiry about your courses.") . '" target="_blank" rel="noopener noreferrer">' . $picture . '</a>';
    }
    $page = reword($page, $site);
    $title = $info['search_title'] ?: "Courses in {$info['city']} | {$info['name']}";
    $pays = $site['payment']['upi'] !== '';
    return finish(strtr($page, [
        '<!--HEAD-->' => tags($title, $info['about'], '/', $site) . "\n" . json_ld(organisation($site)),
        '<!--COURSE-LINKS-->' => course_links($site), '<!--PATHS-->' => $stages, '<!--TRAINEES-->' => $trainees, '<!--CATALOGUE-->' => catalogue($site),
        '<!--PROJECTS-->' => implode('', array_map(fn($course) => '<li><span>' . e($course['project']) . '</span><a href="/courses/' . $course['id'] . '">'
            . e($course['name']) . '</a></li>', $projects)),
        '<!--FAQS-->' => implode('', array_map(fn($faq) => '<details><summary>' . e($faq['question']) . '</summary><p>' . nl2br(e($faq['answer'])) . '</p></details>', $site['faqs'])),
        '<!--PAY-LINK-->' => $pays ? '<a href="/payment">Pay fees</a>' : '',
        '<!--SOCIAL-->' => implode(' ', array_map(fn($name) => $info[strtolower($name)]
            ? '<a href="' . e($info[strtolower($name)]) . '" target="_blank" rel="noopener noreferrer">' . $name . '</a>' : '', ['Instagram', 'Facebook', 'YouTube'])),
        '<!--PAY-->' => $pays ? '<p class="pay">Already joined? <a href="/payment">Pay your course fee</a></p>' : '',
        '<!--WHATSAPP-->' => $chat,
    ]), $site);
}

function plain_page(string $head, string $body, array $site, string $demo = '/?demo=1#contact'): string
{
    $info = $site['institute'];
    $page = str_replace('<!--PAY-LINK-->', $site['payment']['upi'] !== '' ? '<a href="/payment">Pay fees</a>' : '', template('course'));
    return finish(fill($page, ['head' => $head . "\n" . icon($site), 'body' => $body, 'name' => e($info['name']), 'logo' => logo($site),
        'address' => e($info['address']), 'phone' => e($info['phone']), 'tel' => telephone($site), 'demo_link' => $demo]), $site);
}

function render_privacy(array $site): string
{
    $info = $site['institute'];
    $body = fill(template('privacy'), ['name' => e($info['name']), 'phone' => e($info['phone']), 'tel' => telephone($site)]);
    return plain_page(tags("Privacy | {$info['name']}", "What {$info['name']} collects on this website, how it is used, and how to see, correct or delete your details.",
        '/privacy', $site), $body, $site);
}

function breadcrumb(array $steps): array
{
    return ['@type' => 'BreadcrumbList', 'itemListElement' => array_map(fn($name, $path, $number) => ['@type' => 'ListItem', 'position' => $number,
        'name' => $name, 'item' => address() . $path], array_keys($steps), $steps, range(1, count($steps)))];
}

function where(array $site): string
{
    $info = $site['institute'];
    $place = places($site) . ($info['modes'] === 'online' ? '' : ' at ' . $info['address']);
    return '<section><h2>Where we teach</h2><p>Learn ' . e($place) . '.</p><p>Call <a href="tel:'
        . telephone($site) . '">' . e($info['phone']) . '</a> to ask about the next batch.' . ($info['hours'] ? '' : ' Please call before visiting.') . '</p></section>';
}

function bullets(array $items): string
{
    return implode('', array_map(fn($item) => '<li>' . e($item) . '</li>', $items));
}

function render_course(array $course, array $site): string
{
    ['name' => $institute, 'city' => $city] = $site['institute'];
    $path = '/courses/' . $course['id'];
    $stage = array_column($site['stages'], null, 'id')[$course['stage']];
    $others = array_filter(stage_courses($site, $course['stage']), fn($other) => $other['id'] !== $course['id']);
    $facts = array_filter(['For' => rtrim($course['audience'] ?: $stage['learner'], '.'), 'Duration' => duration($course), 'Fee' => rupees($course['fee']) . ' for the full course',
        'Where' => ucfirst(str_replace('our classroom', "our $city classroom", places($site))), 'Next batch' => $course['batch']]);
    $body = '<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> <span aria-hidden="true">/</span> <a href="/courses">Courses</a></nav><h1>'
        . e($course['name']) . '</h1><p class="goal">' . e($course['goal']) . '</p><dl>'
        . implode('', array_map(fn($name, $value) => "<dt>$name</dt><dd>" . e($value) . '</dd>', array_keys($facts), $facts))
        . '</dl><p><a class="button primary" href="/?course=' . $course['id'] . '#contact">Book free demo</a></p>'
        . ($course['points'] ? '<section><h2>What you will practise</h2><ul>' . bullets($course['points']) . '</ul></section>' : '')
        . ($course['weeks'] ? '<section><h2>What you learn each week</h2><ol class="plan">' . bullets(array_column($course['weeks'], 0)) . '</ol></section>' : '')
        . where($site) . '<section>' . ($others ? '<h2>More courses: ' . e($stage['name']) . '</h2><ul>' . implode('', array_map(fn($other) =>
            '<li><a href="/courses/' . $other['id'] . '">' . e($other['name']) . '</a></li>', $others)) . '</ul>' : '') . '<p><a href="/courses">See all courses</a></p></section>';
    $titles = ["{$course['name']} Course in $city | $institute", "{$course['name']} Course | $institute", "{$course['name']} | $institute"];
    $title = array_values(array_filter($titles, fn($title) => characters($title) <= 65))[0] ?? $titles[2];
    $about = $course['goal'] . ' ' . duration($course) . ', ' . rupees($course['fee']) . '. ' . ['both' => "Online or in $city.", 'online' => 'Online classes.', 'classroom' => "In $city."][$site['institute']['modes']];
    $about .= characters($about) <= 145 ? ' Book a free demo.' : '';
    $schedule = ['@type' => 'Schedule', 'repeatFrequency' => 'Weekly', 'repeatCount' => max(1, count($course['weeks']))];
    return plain_page(tags($title, $about, $path, $site) . "\n" . json_ld(['@graph' => [
        ['@type' => 'Course', '@id' => address() . $path, 'url' => address() . $path, 'name' => $course['name'], 'description' => $course['goal'],
            'provider' => organisation($site), 'offers' => ['@type' => 'Offer', 'category' => 'Paid', 'price' => (string) $course['fee'], 'priceCurrency' => 'INR'],
            'hasCourseInstance' => array_map(fn($mode) => ['@type' => 'CourseInstance', 'courseMode' => $mode, 'courseSchedule' => $schedule],
                ['both' => ['Online', 'Onsite'], 'online' => ['Online'], 'classroom' => ['Onsite']][$site['institute']['modes']])],
        breadcrumb(['Home' => '/', 'Courses' => '/courses', $course['name'] => $path])]]), $body, $site, '/?course=' . $course['id'] . '#contact');
}

function render_courses(array $site): string
{
    ['name' => $institute, 'city' => $city] = $site['institute'];
    $body = '<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a></nav><h1>Courses in ' . e($city)
        . ($site['institute']['modes'] === 'both' ? ' and online' : '') . '</h1><p class="goal">Choose a course to see what you learn, how long it takes and what it costs.</p>';
    foreach ($site['stages'] as $stage) {
        $items = implode('', array_map(fn($course) => '<article><h3><a href="/courses/' . $course['id'] . '">' . e($course['name']) . '</a></h3><p>'
            . e($course['goal']) . '</p><p class="facts">' . duration($course) . ', ' . rupees($course['fee']) . '</p></article>', stage_courses($site, $stage['id'])));
        $body .= $items ? '<section><h2>' . e($stage['name']) . "</h2>$items</section>" : '';
    }
    $names = array_keys(courses($site));
    return plain_page(tags("All Courses and Fees in $city | $institute", 'Compare ' . count($names) . ' courses with fees and duration. Learn ' . places($site) . '. Book a free demo.', '/courses', $site)
        . "\n" . json_ld(['@graph' => [breadcrumb(['Home' => '/', 'Courses' => '/courses'])]]), $body . where($site), $site);
}

function render_payment(array $site): string
{
    $upi = $site['payment']['upi'];
    $name = $site['institute']['name'];
    return finish(fill(template('payment'), [
        'name' => e($name), 'logo' => logo($site), 'upi' => e($upi), 'qr' => '', 'upi_line' => '',
        'demo' => $upi === 'demo' ? '<p class="demo">Demo only. This QR code does not take real payments.</p>' : '',
        'course_options' => implode('', array_map(fn($course) => '<option data-fee="' . $course['fee'] . '">' . e($course['name']) . '</option>', courses($site))),
        'proof' => $site['institute']['whatsapp'] ? 'Send the receipt <a href="' . whatsapp($site, "Hi $name, I have paid my course fee. Here is the receipt.")
            . '" target="_blank" rel="noopener noreferrer">on WhatsApp</a>, so we can confirm your seat.' : 'Keep the payment receipt and share it with your counsellor.',
    ]), $site);
}

function render_syllabus(array $course, array $site): string
{
    $page = $course['weeks'] ? template('syllabus') : preg_replace('#<h2>Week by week</h2>\s*<ol.*?</ol>#s', '', template('syllabus'));
    $page = $course['tools'] ? $page : str_replace('<dt>You will use</dt><dd>{{tools}}</dd>', '', $page);
    $page = $course['project'] ? $page : preg_replace('#<section class="project">.*?</section>#s', '', $page);
    return finish(fill($page, [
        'name' => e($site['institute']['name']), 'logo' => logo($site), 'course' => e($course['name']), 'goal' => e($course['goal']),
        'duration' => duration($course), 'tools' => e($course['tools']), 'project' => e($course['project']), 'contact' => '<a href="/#contact">Contact us</a>',
        'weeks' => implode('', array_map(fn($week) => '<li><h3>' . e($week[0]) . '</h3><p>' . e($week[1]) . '</p></li>', $course['weeks'])),
    ]), $site);
}

function sitemap(array $site): string
{
    $paths = ['/', '/courses', ...array_map(fn($course) => '/courses/' . $course['id'], array_values(courses($site))), '/privacy'];
    return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n"
        . implode('', array_map(fn($path) => '<url><loc>' . e(address() . $path) . "</loc></url>\n", $paths)) . "</urlset>\n";
}
