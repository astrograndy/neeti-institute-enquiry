"""What search engines read: titles, structured data, the course pages, the sitemap and robots.txt."""
from html import escape
import json
import os
from pathlib import Path
import re

from institute import APEX_SITE, COURSE_PLANS, COURSE_PRACTICE, FAQS, TRAINEES
from syllabus import SYLLABUS, slug

PAGE = Path(__file__).with_name("course.html")
PRIVACY = Path(__file__).with_name("privacy.html")
CITY = "Hazaribagh"
# (section title, who the courses are for, courses). Keep in step with the tabs in enquiry_form.html.
GROUPS = [
    ("Classes 6–8", "Middle school students (Classes 6–8)", [
        "Computer Applications & Digital Basics", "Creative Coding with Scratch", "AI for School Projects",
        "Digital Safety for Students"]),
    ("Classes 9–12", "High school students (Classes 9–12)", [
        "AI for Study & School Projects", "Python for Beginners", "Prompt Engineering Fundamentals",
        "Excel & Google Sheets Essentials", "Website Building with AI & No-Code"]),
    ("College and graduates", "College students and recent graduates", [
        "AI Automation & Workflow Builder", "Prompt Engineering & AI Productivity",
        "Data Analytics with Excel, SQL & Power BI", "Python for Automation", "AI for Career Launch"]),
    ("Working professionals", "Working professionals", [
        "AI Tools for Office Productivity", "Excel, Power Query & Reporting Automation", "AI Automation for Office Teams",
        "AI Chatbots & Knowledge Assistants", "AI Content Creation & Digital Marketing"]),
    ("Business owners", "Business owners and freelancers", [
        "No-Code Automation for Small Business", "AI for Marketing & Content", "Website & Lead Capture Setup",
        "Customer Support Chatbots", "Business Dashboards with Google Sheets"]),
    ("English and basic skills", "Anyone who wants to improve", [
        "Spoken English", "Personality Development", "Interview Preparation", "Computer Basics",
        "IELTS / Communication Skills"]),
]
# The tabs of the home page: name, what the form saves about the visitor, whether it has a tab, and its groups above.
STAGES = [
    ("School", "School student (Classes 6–12)", True, (0, 1)),
    ("College / Graduate", "College student or recent graduate", True, (2,)),
    ("Working Professional", "Working professional", True, (3,)),
    ("Business Owner", "Business owner or freelancer", True, (4,)),
    ("English & Basic Skills", "", False, (5,)),
]
INTERMEDIATE = {
    "Data Analytics with Excel, SQL & Power BI", "Python for Automation", "Excel, Power Query & Reporting Automation",
    "AI Automation for Office Teams", "AI Chatbots & Knowledge Assistants", "Business Dashboards with Google Sheets"}
FEATURED_PROJECTS = (
    "AI Automation & Workflow Builder", "Creative Coding with Scratch", "Excel, Power Query & Reporting Automation",
    "Business Dashboards with Google Sheets")
COURSE_SLUGS = {slug(course): course for course in SYLLABUS}


def site(from_sheet=False):
    """The public address, without a slash at the end. Another institute has none until SITE_URL is set."""
    return os.environ.get("SITE_URL", "").strip().rstrip("/") or ("" if from_sheet else APEX_SITE)


def json_ld(data):
    # "<" is escaped so that no text can close the script element.
    return ('<script type="application/ld+json">'
            + json.dumps({"@context": "https://schema.org", **data}, ensure_ascii=False).replace("<", "\\u003c") + "</script>")


def organisation(profile, base):
    data = {"@type": "EducationalOrganization", "name": profile["name"], "description": profile["about"],
            "telephone": profile["phone"]}
    if base:
        data |= {"@id": base + "/#organisation", "url": base + "/"}
    if profile["logo"]:
        data["logo"] = profile["logo"] if profile["logo"].startswith("https:") else base + profile["logo"]
    if base == APEX_SITE or profile["name"] == "Apex Skill Academy":
        data["address"] = {"@type": "PostalAddress", "streetAddress": "Yashwant Nagar, near Markham College of Commerce",
                           "addressLocality": CITY, "addressRegion": "Jharkhand", "postalCode": "825301",
                           "addressCountry": "IN"}
    elif profile["address"]:
        data["address"] = profile["address"]
    return data


def tags(title, description, path, base, image="/share.png"):
    """The head tags that every indexed page shares."""
    title, description = escape(title), escape(description)
    out = [f"<title>{title}</title>", f'<meta name="description" content="{description}">',
           '<meta property="og:type" content="website">', f'<meta property="og:title" content="{title}">',
           f'<meta property="og:description" content="{description}">']
    if base:
        out += [f'<link rel="canonical" href="{escape(base + path)}">',
                f'<meta property="og:url" content="{escape(base + path)}">']
    if image:
        out += [f'<meta property="og:image" content="{escape(image if image.startswith("https:") else base + image)}">',
                '<meta name="twitter:card" content="summary_large_image">']
    return "\n".join(out)


def home_head(profile, from_sheet):
    base = site(from_sheet)
    if from_sheet:
        title, image = f'{profile["headline"] or "Courses"} | {profile["name"]}', profile["logo"]
    else:
        title, image = f'AI, Computer & Spoken English Courses in {CITY} | {profile["name"]}', "/share.png"
    head = tags(title, profile["about"], "/", base, image)
    code = os.environ.get("GOOGLE_SITE_VERIFICATION", "").strip()
    if re.fullmatch(r"[\w-]{20,100}", code):
        head += f'\n<meta name="google-site-verification" content="{code}">'
    return head + "\n" + json_ld(organisation(profile, base))


def course_links():
    """Every course as a plain link, grouped, so that visitors and search engines can reach each page."""
    return "".join(f"<div><h3>{escape(title)}</h3><ul>" + "".join(
        f'<li><a href="/courses/{slug(course)}">{escape(course)}</a></li>' for course in courses) + "</ul></div>"
        for title, _, courses in GROUPS)


# Each stage's name, its groups above, and two hills that meet the next stage's at the edges.
PATHS = [
    ("School", "Classes 6 to 12", (0, 1), "M0 150 90 118 170 140 300 96V200H0Z", "M0 188 110 150 190 172 300 140V200H0Z"),
    ("College or graduate", "Skills for a first job", (2,), "M0 96 80 70 180 104 300 60V200H0Z", "M0 140 100 104 200 136 300 100V200H0Z"),
    ("Working professional", "Save time at work", (3,), "M0 60 110 34 200 70 300 28V200H0Z", "M0 100 90 70 200 104 300 64V200H0Z"),
    ("Business owner", "Bring in and keep customers", (4,), "M0 28 60 44 300 90V200H0Z", "M0 64 150 14 230 84 300 70V200H0Z"),
]


def paths():
    """The four stages on the home page. Each opens its tab in the course list."""
    cards = ""
    for tab, (name, about, groups, far, near) in enumerate(PATHS):
        courses = [course for group in groups for course in GROUPS[group][2]]
        cheapest = min((COURSE_PLANS[course][1] for course in courses), key=lambda fee: int(re.sub(r"[^0-9]", "", fee)))
        flag = '<path d="M150 14V-14" stroke="#f0a63a" stroke-width="4"/><path d="M150-14l30 9-30 9z" fill="#f0a63a"/>' if tab == 3 else ""
        cards += (f'<a href="#courses" data-tab="{tab}"><span><strong>{name}</strong><small>{about}</small>'
                  f'<small>{len(courses)} courses, from {cheapest}</small></span><svg viewBox="0 -20 300 200" preserveAspectRatio="none" '
                  f'aria-hidden="true"><path class="far" d="{far}"/><path class="near" d="{near}"/>{flag}</svg></a>')
    return cards


def projects():
    return "".join(f'<li><span>{escape(SYLLABUS[course]["project"])}</span><a href="/courses/{slug(course)}">{escape(course)}</a></li>'
                   for course in FEATURED_PROJECTS)


def audience(course):
    group, people, _ = next(entry for entry in GROUPS if course in entry[2])
    return "" if group == GROUPS[-1][0] else f"{people}, {'intermediate' if course in INTERMEDIATE else 'beginner'} level."


def catalogue():
    """The stages and courses that the home page's script shows. "<" is escaped so that no text can close the script."""
    courses = {name: {
        "id": slug(name), "duration": duration, "fee": fee, "length": len(SYLLABUS[name]["weeks"]), "goal": SYLLABUS[name]["goal"],
        "points": COURSE_PRACTICE.get(name, []), "weeks": [topic for topic, _ in SYLLABUS[name]["weeks"]],
        "audience": audience(name), "batch": ""} for name, (duration, fee) in COURSE_PLANS.items()}
    stages = [{"name": name, "learner": learner, "tab": tab, "courses": [course for group in groups for course in GROUPS[group][2]]}
              for name, learner, tab, groups in STAGES]
    return json.dumps({"stages": stages, "courses": courses}, ensure_ascii=False).replace("<", "\\u003c")


def faqs():
    return "".join(f"<details><summary>{escape(question)}</summary><p>{escape(answer)}</p></details>" for question, answer in FAQS)


def trainees():
    return "".join(f'<div class="trainee-profile"><img src="{photo}" width="280" height="360" alt="Portrait of {escape(name)}" loading="lazy">'
                   f"<div><h3>{escape(name)}</h3><p>{escape(about)}</p></div></div>" for photo, name, about in TRAINEES)


def course_title(course):
    """The most descriptive title that search results can show without cutting it."""
    options = (f"{course} Course in {CITY} | Apex Skill Academy", f"{course} Course | Apex Skill Academy",
               f"{course} | Apex Skill Academy")
    return next((title for title in options if len(title) <= 65), options[-1])


def course_description(course):
    duration, fee = COURSE_PLANS[course]
    options = (f"{SYLLABUS[course]['goal']} {duration}, {fee}. Online or in {CITY}. Book a free demo.",
               f"{SYLLABUS[course]['goal']} {duration}, {fee}. Online or in {CITY}.")
    return next((text for text in options if len(text) <= 165), options[-1])


def fill(head, body, profile, demo_link="/?demo=1#contact"):
    values = {key: escape(profile[key]) for key in ("name", "logo", "address", "phone")}
    values |= {"head": head, "tel": re.sub(r"[^0-9+]", "", profile["phone"]), "demo_link": demo_link}
    put = lambda text: re.sub(r"\{\{(\w+)\}\}", lambda match: values[match[1]], text)
    values["body"] = body if body is not None else put(PRIVACY.read_text(encoding="utf-8"))
    page = PAGE.read_text(encoding="utf-8")
    if not profile["logo"]:
        page = page.replace('<img src="{{logo}}" alt="">', "").replace('<link rel="icon" href="/favicon.png">\n', "")
    elif profile["logo"] != "/apex-logo.png":
        page = page.replace('href="/favicon.png"', 'href="{{logo}}"')
    return put(page)


def render_privacy(profile, from_sheet=False):
    base = site(from_sheet)
    head = tags(f'Privacy | {profile["name"]}', f'What {profile["name"]} collects on this website, how it is used, and how to see, correct or delete your details.',
                "/privacy", base, profile["logo"] if from_sheet else "/share.png")
    return fill(head, None, profile)


def breadcrumb(base, *steps):
    return {"@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": number, "name": name, "item": base + path}
        for number, (name, path) in enumerate(steps, 1)]}


def contact(profile):
    tel = re.sub(r"[^0-9+]", "", profile["phone"])
    return (f'<section><h2>Where we teach</h2><p>Learn online on Google Meet, or in our classroom at {escape(profile["address"])}.</p>'
            f'<p>Call <a href="tel:{tel}">{escape(profile["phone"])}</a> to ask about the next batch. Please call before visiting.</p></section>')


def render_course(course, profile):
    base, path = site(), f"/courses/{slug(course)}"
    duration, fee = COURSE_PLANS[course]
    group, audience, courses = next(entry for entry in GROUPS if course in entry[2])
    topics = [topic for topic, _ in SYLLABUS[course]["weeks"]]
    practice = COURSE_PRACTICE.get(course, [])
    body = (
        f'<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> <span aria-hidden="true">/</span> '
        f'<a href="/courses">Courses</a></nav><h1>{escape(course)}</h1><p class="goal">{escape(SYLLABUS[course]["goal"])}</p>'
        f'<dl><dt>For</dt><dd>{escape(audience)}</dd><dt>Duration</dt><dd>{duration}</dd><dt>Fee</dt><dd>{fee} for the full course</dd>'
        f'<dt>Where</dt><dd>Online on Google Meet, or in our {CITY} classroom</dd></dl>'
        f'<p><a class="button primary" href="/?course={slug(course)}#contact">Book free demo</a></p>'
        + (f'<section><h2>What you will practise</h2><ul>{"".join(f"<li>{escape(item)}</li>" for item in practice)}</ul></section>'
           if practice else "")
        + f'<section><h2>What you learn each week</h2><ol class="plan">{"".join(f"<li>{escape(topic)}</li>" for topic in topics)}</ol></section>'
        + contact(profile)
        + f'<section><h2>More courses: {escape(group)}</h2><ul>'
        + "".join(f'<li><a href="/courses/{slug(other)}">{escape(other)}</a></li>' for other in courses if other != course)
        + '</ul><p><a href="/courses">See all courses</a></p></section>')
    data = {"@graph": [
        {"@type": "Course", "@id": base + path, "url": base + path, "name": course, "description": SYLLABUS[course]["goal"],
         "inLanguage": "en", "provider": organisation(profile, base),
         "offers": {"@type": "Offer", "category": "Paid", "price": re.sub(r"[^0-9]", "", fee), "priceCurrency": "INR"},
         "hasCourseInstance": [
             {"@type": "CourseInstance", "courseMode": mode,
              "courseSchedule": {"@type": "Schedule", "repeatFrequency": "Weekly", "repeatCount": len(topics)}}
             for mode in ("Online", "Onsite")]},
        breadcrumb(base, ("Home", "/"), ("Courses", "/courses"), (course, path))]}
    return fill(tags(course_title(course), course_description(course), path, base) + "\n" + json_ld(data), body, profile,
                f"/?course={slug(course)}#contact")


def render_courses(profile):
    base = site()
    body = (f'<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a></nav><h1>Courses in {CITY} and online</h1>'
            '<p class="goal">Choose a course to see what you learn each week, how long it takes and what it costs.</p>')
    for title, _, courses in GROUPS:
        body += f"<section><h2>{escape(title)}</h2>" + "".join(
            f'<article><h3><a href="/courses/{slug(course)}">{escape(course)}</a></h3><p>{escape(SYLLABUS[course]["goal"])}</p>'
            f'<p class="facts">{COURSE_PLANS[course][0]}, {COURSE_PLANS[course][1]}</p></article>' for course in courses) + "</section>"
    data = {"@graph": [
        {"@type": "ItemList", "itemListElement": [
            {"@type": "ListItem", "position": number, "name": course, "url": f"{base}/courses/{slug(course)}"}
            for number, course in enumerate((course for _, _, courses in GROUPS for course in courses), 1)]},
        breadcrumb(base, ("Home", "/"), ("Courses", "/courses"))]}
    head = tags(f"All Courses and Fees in {CITY} | Apex Skill Academy",
                f"Compare {len(COURSE_PLANS)} AI, computer, coding, business and English courses with fees and duration. "
                f"Learn online or in {CITY}. Book a free demo.", "/courses", base)
    return fill(head + "\n" + json_ld(data), body + contact(profile), profile)


def robots(from_sheet):
    base = site(from_sheet)
    return "User-agent: *\nDisallow: /admin\n" + (f"\nSitemap: {base}/sitemap.xml\n" if base else "")


def sitemap(from_sheet):
    base = site(from_sheet)
    paths = ["/"] + ([] if from_sheet else ["/courses", *(f"/courses/{name}" for name in COURSE_SLUGS)]) + ["/privacy"]
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
            + "".join(f"<url><loc>{escape(base + path)}</loc></url>\n" for path in paths) + "</urlset>\n")
