"""Build the website with its admin panel for PHP hosting: python3 build_php.py OUTPUT_FOLDER [--client | --render]

With --client it starts with sample details, so nothing of Apex reaches another institute.
--render is only for Dockerfile.php. The other two have no connection with Render.
"""
import json
from pathlib import Path
import re
import shutil
import sys

import enquiry_server as app
import seo
from institute import BUILTIN, COURSE_PLANS, COURSE_PRACTICE, FAQS, TRAINEES, fill_page
from syllabus import SYLLABUS, slug

SOURCE = Path(__file__).parent
GUARD = "<?php http_response_code(404); exit; ?>\n"
ASSETS = ["apex-logo.png", app.BROCHURE.name, "favicon.png", "qrcode.js", "share.png", "support.webp", "support-still.webp",
          "theme.css", "theme.js", "trainee-1.webp", "trainee-2.webp"]
ABOUT = {"School": "Classes 6 to 12", **{name: about for (name, about, *_), name in
         zip(seo.PATHS[1:], ("College / Graduate", "Working Professional", "Business Owner"))}}


def default_site():
    """The Apex details, as the admin panel stores them."""
    stage_of = {course: slug(name) for name, _, _, groups in seo.STAGES for group in groups for course in seo.GROUPS[group][2]}
    courses = []
    for name in stage_of:
        length, unit = COURSE_PLANS[name][0].split()
        plan = SYLLABUS[name]
        courses.append({
            "id": slug(name), "name": name, "stage": stage_of[name], "audience": seo.audience(name), "length": int(length), "unit": unit,
            "fee": int(re.sub(r"[^0-9]", "", COURSE_PLANS[name][1])), "goal": plan["goal"], "points": COURSE_PRACTICE.get(name, []),
            "weeks": [list(week) for week in plan["weeks"]], "tools": plan["tools"], "project": plan["project"], "batch": "",
            "visible": True, "featured": name in seo.FEATURED_PROJECTS})
    return {
        "institute": {
            "name": BUILTIN["name"], "headline": BUILTIN["headline"], "about": BUILTIN["about"], "city": seo.CITY,
            "search_title": f"AI, Computer & Spoken English Courses in {seo.CITY}", "phone": BUILTIN["phone"], "whatsapp": BUILTIN["whatsapp"],
            "address": BUILTIN["address"], "hours": "", "refund": "", "modes": "both", "instagram": "", "facebook": "", "youtube": "", "logo": BUILTIN["logo"], "brochure": f"/{app.BROCHURE.name}"},
        "look": {"brand": "#0b4f9e", "accent": "#f0a63a", "themes": "both", "mascot": "/support.webp", "share": "/share.png"},
        "payment": {"upi": "demo"},
        "email": {"admin_email": "", "counsellors": "", "demo_minutes": 60, "admission_form": "", "calendar_id": "", "email_note": ""},
        "stages": [{"id": slug(name), "name": name, "about": ABOUT.get(name, ""), "learner": learner, "tab": tab}
                   for name, learner, tab, _ in seo.STAGES],
        "courses": courses, "teachers": [], "reviews": [],
        "trainees": [{"name": name, "about": about, "photo": photo} for photo, name, about in TRAINEES],
        "faqs": [{"question": question, "answer": answer} for question, answer in FAQS],
        "texts": {},
        "show": {"flow": True, "stages": True, "projects": True, "trainees": True, "teachers": True, "reviews": True},
    }


def client_site():
    site = default_site()
    site["institute"] |= {"name": "Your Institute", "headline": "Your main message to students", "about": "Two lines about your institute.",
                          "city": "Your City", "search_title": "", "phone": "+91 00000 00000", "whatsapp": "", "address": "Your full address",
                          "logo": "", "brochure": ""}
    site["look"] |= {"mascot": "", "share": ""}
    site["trainees"] = []
    return site


APEX_FILES = ["apex-logo.png", app.BROCHURE.name, "share.png", "favicon.png", "support.webp", "support-still.webp", "trainee-1.webp", "trainee-2.webp"]


def build(output, client=False, render=False):
    shutil.copytree(SOURCE / "php", output, ignore=lambda folder, names: names if folder.endswith("templates") else [])
    for name in ASSETS:
        if name == app.BROCHURE.name and not render:
            continue  # The PDF links to the Render address.
        if not client or name not in APEX_FILES:
            shutil.copy(SOURCE / name, output)
    if not client:
        shutil.copy(SOURCE / "favicon.png", output / "favicon.ico")
    button = re.search(r'<button type="button" id="courses-button".*?</button>', fill_page("{{courses_nav}}", BUILTIN, True))[0]
    course = (SOURCE / "course.html").read_text(encoding="utf-8")
    templates = {
        "home": re.sub(r' data-flagship-\w+="[^"]*"', "", app.FORM.read_text(encoding="utf-8")), "payment": app.PAYMENT_PAGE.read_text(encoding="utf-8"),
        "syllabus": (SOURCE / "syllabus.html").read_text(encoding="utf-8"), "courses-button": button, "privacy": (SOURCE / "privacy.html").read_text(encoding="utf-8"),
        "course": course.replace('<link rel="icon" href="/favicon.png">\n', "").replace('<img src="{{logo}}" alt="">', "{{logo}}"),
        **{page.stem: page.read_text(encoding="utf-8") for page in (SOURCE / "php" / "templates").glob("*.html")},
    }
    (output / "templates").mkdir(exist_ok=True)
    for name, text in templates.items():
        (output / "templates" / f"{name}.php").write_text(GUARD + text, encoding="utf-8")
    # The Google script as one file, for the panel's setup steps.
    script = "\n".join((SOURCE / name).read_text(encoding="utf-8") for name in ("Code.gs", "Automation.gs"))
    (output / "templates" / "google-script.php").write_text(GUARD + script, encoding="utf-8")
    (output / "templates" / "google-manifest.php").write_text(GUARD + (SOURCE / "appsscript.json").read_text(encoding="utf-8"), encoding="utf-8")
    site = client_site() if client else default_site()
    if not render:
        site["institute"]["brochure"] = ""
    (output / "data" / "default.php").write_text(GUARD + json.dumps(site, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    build(Path(sys.argv[1]), "--client" in sys.argv, "--render" in sys.argv)
    if "--render" in sys.argv:
        shutil.copy(SOURCE / "php-render-config.php", Path(sys.argv[1]) / "config.php")
