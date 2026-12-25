"""The institute shown on the website: Apex by default, or the one described in the Google Sheet."""
from html import escape
import json
import re
from threading import Event, Thread
from urllib.error import URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

GUIDANCE = "Help me choose a course"
REFRESH_SECONDS = 600
RETRY_SECONDS = 15
APEX_SITE = "https://apex-skill-academy.onrender.com"
# The length and full fee of each Apex course, for the course cards and the payment page.
COURSE_PLANS = {
    "Computer Applications & Digital Basics": ("3 months", "₹2,499"),
    "Creative Coding with Scratch": ("2 months", "₹1,999"),
    "AI for School Projects": ("4 weeks", "₹999"),
    "Digital Safety for Students": ("2 weeks", "₹499"),
    "AI for Study & School Projects": ("4 weeks", "₹1,199"),
    "Python for Beginners": ("2 months", "₹2,999"),
    "Prompt Engineering Fundamentals": ("4 weeks", "₹1,499"),
    "Excel & Google Sheets Essentials": ("6 weeks", "₹1,999"),
    "Website Building with AI & No-Code": ("6 weeks", "₹2,499"),
    "AI Automation & Workflow Builder": ("4 weeks", "₹2,999"),
    "Prompt Engineering & AI Productivity": ("4 weeks", "₹2,499"),
    "Data Analytics with Excel, SQL & Power BI": ("3 months", "₹7,999"),
    "Python for Automation": ("2 months", "₹4,999"),
    "AI for Career Launch": ("4 weeks", "₹1,999"),
    "AI Tools for Office Productivity": ("4 weeks", "₹2,999"),
    "Excel, Power Query & Reporting Automation": ("6 weeks", "₹3,999"),
    "AI Automation for Office Teams": ("6 weeks", "₹5,999"),
    "AI Chatbots & Knowledge Assistants": ("6 weeks", "₹5,999"),
    "AI Content Creation & Digital Marketing": ("2 months", "₹5,999"),
    "No-Code Automation for Small Business": ("4 weeks", "₹4,999"),
    "AI for Marketing & Content": ("4 weeks", "₹3,999"),
    "Website & Lead Capture Setup": ("4 weeks", "₹4,999"),
    "Customer Support Chatbots": ("4 weeks", "₹4,999"),
    "Business Dashboards with Google Sheets": ("4 weeks", "₹3,999"),
    "Spoken English": ("3 months", "₹2,999"),
    "Personality Development": ("2 months", "₹1,999"),
    "Interview Preparation": ("4 weeks", "₹1,499"),
    "Computer Basics": ("2 months", "₹1,999"),
    "IELTS / Communication Skills": ("2 months", "₹5,999"),
}
# What visitors practise in each course, as shown on its card and page.
COURSE_PRACTICE = {
    "Computer Applications & Digital Basics": ["Format a document", "Build a spreadsheet", "Organise files in a shared folder"],
    "Creative Coding with Scratch": ["Build a Scratch animation", "Use loops and conditions", "Make a short interactive game"],
    "AI for School Projects": ["Turn a topic into research questions", "Check AI answers against sources", "Present your findings"],
    "Digital Safety for Students": ["Spot suspicious links", "Create safer passwords", "Recognise misleading AI content"],
    "AI for Study & School Projects": ["Make a revision quiz", "Check sources", "Prepare an original presentation"],
    "Python for Beginners": ["Write a script with variables", "Use loops and functions", "Build a short quiz"],
    "Prompt Engineering Fundamentals": ["Write a prompt with context", "Compare two outputs", "Check claims against evidence"],
    "Excel & Google Sheets Essentials": ["Write spreadsheet formulas", "Build a chart", "Summarise a table"],
    "Website Building with AI & No-Code": ["Design a landing page", "Add an enquiry form", "Test it on a phone"],
    "AI Automation & Workflow Builder": ["Capture leads with a form", "Connect Sheets and email", "Stop reminders after booking"],
    "Prompt Engineering & AI Productivity": ["Build a prompt library", "Draft a short report", "Check AI output before sharing"],
    "Data Analytics with Excel, SQL & Power BI": ["Clean a dataset", "Query it with SQL", "Build a Power BI dashboard"],
    "Python for Automation": ["Read a spreadsheet with Python", "Clean data", "Generate a report"],
    "AI for Career Launch": ["Build a portfolio page", "Tailor a CV", "Practise a mock interview"],
    "AI Tools for Office Productivity": ["Summarise meeting notes", "Draft work emails", "Verify outputs before sharing"],
    "Excel, Power Query & Reporting Automation": ["Import data with Power Query", "Clean recurring reports", "Refresh a dashboard"],
    "AI Automation for Office Teams": ["Map a team process", "Automate an approval", "Log and test the results"],
    "AI Chatbots & Knowledge Assistants": ["Prepare a source library", "Test an FAQ assistant", "Route unanswered questions"],
    "AI Content Creation & Digital Marketing": ["Plan a content calendar", "Draft campaign assets", "Review copy for accuracy"],
    "No-Code Automation for Small Business": ["Capture enquiries", "Set up staff alerts", "Track follow-ups"],
    "AI for Marketing & Content": ["Define a target audience", "Draft a campaign", "Measure responses"],
    "Website & Lead Capture Setup": ["Build a landing page", "Connect a lead form", "Test enquiry delivery"],
    "Customer Support Chatbots": ["Write customer FAQs", "Design a handoff", "Test sample conversations"],
    "Business Dashboards with Google Sheets": ["Organise business data", "Build a KPI dashboard", "Share a weekly report"],
}
# (question, answer)
FAQS = [
    ("Can I join as a beginner?",
     "Tell us what you already know when you ask or book. Your counsellor will suggest a course at the right level."),
    ("Does the demo class cost anything?",
     "No. The demo is free, and booking one does not commit you to joining."),
    ("How do I find out the fees?",
     "Fees that are fixed are shown with the course. Your counsellor will confirm the fee, what it includes, and the cancellation and refund terms before you pay."),
    ("How do I change my demo time?",
     "Call or message us with your name, course and current slot. We will confirm the next available time.")
]
# (photo, name, about)
TRAINEES = [
    ("/trainee-1.webp", "Pawan Kumar Gupta", "AI Automation & Workflow Design. Learning interests include prompt engineering, AI productivity, and IELTS preparation"),
    ("/trainee-2.webp", "Abhishek Kumar", "Computer Applications & Digital Basics. Learning focus: documents, spreadsheets, and everyday computer skills")
]
BUILTIN = {
    "name": "Apex Skill Academy",
    "headline": "Build practical AI and digital skills",
    "about": "AI, computer and spoken English courses in Hazaribagh, Jharkhand, and online. Book a free demo or speak with a counsellor.",
    "courses": ["Spoken English", "Personality Development", "Interview Preparation", "Computer Basics",
                "IELTS / Communication Skills"],
    # The same descriptions as the course brochure.
    "course_details": [
        {"name": "Spoken English", "about": "Practise everyday conversations, pronunciation, and speaking with confidence."},
        {"name": "Personality Development", "about": "Explore self-presentation and communication in academic and work settings."},
        {"name": "Interview Preparation", "about": "Practise introducing yourself and answering common interview questions."},
        {"name": "Computer Basics", "about": "Build confidence with everyday computer tasks and digital tools."},
        {"name": "IELTS / Communication Skills", "about": "Ask about English communication practice and IELTS preparation options."},
    ],
    "teachers": [], "reviews": [], "photos": [], "hours": "", "refund": "",
    "phone": "+91 8002471685",
    "whatsapp": "918002471685",
    "address": "Yashwant Nagar, Hazaribagh, Jharkhand 825301 (near Markham College of Commerce)",
    "logo": "/apex-logo.png",
}
for _course in BUILTIN["course_details"]:
    _course["duration"], _course["fee"] = COURSE_PLANS[_course["name"]]


class ProfileError(Exception):
    """The Sheet did not give a usable institute profile."""


def check_profile(data):
    if not isinstance(data, dict):
        raise ProfileError("The profile is not readable.")
    text = {key: data.get(key, "") for key, value in BUILTIN.items() if isinstance(value, str)}
    courses = data.get("courses")
    if not all(isinstance(value, str) for value in text.values()) or not isinstance(courses, list):
        raise ProfileError("The profile is not readable.")
    courses = [course.strip() for course in courses if isinstance(course, str) and 0 < len(course.strip()) <= 200]
    if not text["name"].strip() or not text["phone"].strip() or not courses:
        raise ProfileError("The name, phone and courses are required.")
    if not re.fullmatch(r"[1-9][0-9]{7,14}", text["whatsapp"]):
        text["whatsapp"] = ""
    if not re.fullmatch(r"https://[^\s\"'<>]+", text["logo"]):
        text["logo"] = ""
    details = {item["name"]: item for item in records(data.get("course_details"), "name", "about", "duration", "fee")}
    photos = data.get("photos")
    return {
        **text, "courses": courses,
        "course_details": [details.get(course, {"name": course}) for course in courses],
        "teachers": records(data.get("teachers"), "name", "about"),
        "reviews": records(data.get("reviews"), "text", "name"),
        "photos": [link for link in photos if isinstance(link, str) and re.fullmatch(r"https://[^\s\"'<>]+", link)][:8]
        if isinstance(photos, list) else [],
    }


def records(value, *keys):
    """Keep the readable entries of a list, with text in every field."""
    if not isinstance(value, list):
        return []
    clean = [{key: item[key].strip() if isinstance(item.get(key), str) else "" for key in keys}
             for item in value if isinstance(item, dict)]
    return [item for item in clean if item[keys[0]]]


class Institute:
    def __init__(self, endpoint, token, from_sheet=False):
        self.endpoint = endpoint
        self.token = token
        self.from_sheet = from_sheet
        self.profile = None if from_sheet else BUILTIN
        self.ready = Event()
        if not from_sheet:
            self.ready.set()

    def current(self, wait=8):
        """Return the profile, or None if the Sheet has not answered yet."""
        self.ready.wait(wait)
        return self.profile

    def load(self):
        request = Request(self.endpoint, data=json.dumps({"action": "site_profile", "token": self.token}).encode(),
                          headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urlopen(request, timeout=12) as response:
                result = json.loads(response.read(200000))
        except (URLError, OSError, ValueError) as error:
            raise ProfileError("The Sheet connection is unavailable.") from error
        if not isinstance(result, dict) or result.get("ok") is not True:
            raise ProfileError(result.get("error") if isinstance(result, dict) else "The Sheet gave no answer.")
        self.profile = check_profile(result.get("profile"))
        self.ready.set()

    def keep_fresh(self):
        """Load now, then pick up changes from the Sheet every 10 minutes. Old details stay if a refresh fails."""
        def refresh():
            while True:
                try:
                    self.load()
                    pause = REFRESH_SECONDS
                except ProfileError as error:
                    print(f"Institute details not loaded: {error}", flush=True)
                    pause = REFRESH_SECONDS if self.profile else RETRY_SECONDS
                Event().wait(pause)
        if self.from_sheet:
            Thread(target=refresh, daemon=True).start()


def course_card(course):
    name, about = escape(course["name"]), escape(course.get("about", ""))
    facts = "".join(f"<dt>{label}</dt><dd>{escape(course[key])}</dd>"
                    for key, label in (("duration", "Duration"), ("fee", "Fee")) if course.get(key))
    return (f'<article class="course-card"><h3>{name}</h3>{f"<p>{about}</p>" if about else ""}'
            f'{f"<dl>{facts}</dl>" if facts else ""}'
            f'<button type="button" data-intent="demo" data-course="{name}" aria-label="Book a free demo of {name}">'
            'Book free demo</button></article>')


def people_section(profile):
    """Teachers, photos and reviews. Each appears only when the institute has given real ones."""
    parts = []
    if profile["teachers"]:
        parts.append(("teachers", "Who teaches you", '<div class="people">' + "".join(
            f'<div class="person"><h3>{escape(item["name"])}</h3><p>{escape(item["about"])}</p></div>'
            for item in profile["teachers"]) + "</div>"))
    if profile["photos"]:
        parts.append(("photos", "Inside our classes", '<div class="photos">' + "".join(
            f'<img src="{escape(link)}" alt="Class at {escape(profile["name"])}" loading="lazy">'
            for link in profile["photos"]) + "</div>"))
    if profile["reviews"]:
        parts.append(("reviews", "What students say", '<div class="people">' + "".join(
            f'<div class="person"><blockquote>{escape(item["text"])}</blockquote><p>{escape(item["name"])}</p></div>'
            for item in profile["reviews"]) + "</div>"))
    return "\n".join(f'<section class="section" id="{key}" aria-labelledby="{key}-title"><h2 id="{key}-title">{title}</h2>'
                     f"{content}</section>" for key, title, content in parts)


def fill_page(page, profile, showcase):
    """Put the institute's details into a page. Without the showcase, Apex-only content is removed."""
    name, about, phone, address, logo = (escape(profile[key]) for key in ("name", "about", "phone", "address", "logo"))
    headline = escape(profile["headline"]) or name
    icon = f'<link rel="icon" href="{"/favicon.png" if showcase else logo}">' if logo else ""
    tel = re.sub(r"[^0-9+]", "", profile["phone"])
    contact = [f'<dt>Call</dt><dd><a href="tel:{tel}">{phone}</a></dd>']
    if profile["hours"]:
        contact.append(f'<dt>Open</dt><dd>{escape(profile["hours"])}</dd>')
    if address:
        place = quote(re.sub(r"[()]", "", profile["address"]), safe="")
        contact.append(f'<dt>Visit</dt><dd>{address}<br><a href="https://www.google.com/maps/search/?api=1&amp;query={place}" '
                       'target="_blank" rel="noopener noreferrer">Open in Google Maps</a>'
                       f'{"" if profile["hours"] else "<br>Please call before visiting."}</dd>')
    courses = list(profile["courses"])
    if GUIDANCE not in courses:
        courses.append(GUIDANCE)
    values = {
        "name": name, "headline": headline, "about": about, "tel": tel, "address": address,
        "courses_nav": ('<button type="button" id="courses-button" aria-expanded="false" aria-controls="mega">Courses'
                        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" '
                        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 9l7 7 7-7"/></svg></button>'
                        if showcase else '<a href="#courses">Courses</a>'),
        "icon": icon, "phone": phone,
        "contact": "<dl>" + "".join(f"<div>{item}</div>" for item in contact) + "</dl>",
        "course_cards": "\n    ".join(course_card(course) for course in profile["course_details"]) if not showcase else "",
        "people": people_section(profile),
        "refund": (f'<details><summary>What are the cancellation and refund terms?</summary><p>{escape(profile["refund"])}</p></details>'
                   if profile["refund"] else ""),
        "logo": f'<img src="{logo}" alt="" width="60" height="60">' if logo else "",
        "courses": "".join(f"<option>{escape(course)}</option>" for course in courses),
        "hide_settings": "" if showcase else " hidden",
        "brochure": "/apex-skill-academy-course-brochure.pdf",
        "flow_note": 'You build a system like this in <a href="/courses/ai-automation-workflow-builder">AI Automation &amp; Workflow Builder</a>.',
    }
    if not showcase:
        page = re.sub(r"<!--SHOWCASE[^>]*-->.*?<!--/SHOWCASE-->", "", page, flags=re.S)
    # One pass, so an answer that itself contains {{...}} is never filled in again.
    return re.sub(r"\{\{(\w+)\}\}", lambda match: values[match[1]], page)
