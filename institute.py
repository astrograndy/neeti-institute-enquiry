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
APEX_SITE = "https://neeti-institute-enquiry.onrender.com"
BUILTIN = {
    "name": "Apex Skill Academy",
    "headline": "Build practical AI and digital skills",
    "about": "Explore courses for school, college, and work. Ask about a free demo or speak with a counsellor.",
    "courses": ["Spoken English", "Personality Development", "Interview Preparation", "Computer Basics",
                "IELTS / Communication Skills"],
    "phone": "+91 8002471685",
    "whatsapp": "918002471685",
    "address": "Yashwant Nagar, Hazaribagh, Jharkhand 825301 (near Markham College of Commerce)",
    "logo": "/apex-logo.png",
}


class ProfileError(Exception):
    """The Sheet did not give a usable institute profile."""


def check_profile(data):
    if not isinstance(data, dict):
        raise ProfileError("The profile is not readable.")
    text = {key: data.get(key, "") for key in BUILTIN if key != "courses"}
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
    return {**text, "courses": courses}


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


def fill_page(page, profile, showcase):
    """Put the institute's details into a page. Without the showcase, Apex-only content is removed."""
    name, about, phone, address, logo = (escape(profile[key]) for key in ("name", "about", "phone", "address", "logo"))
    headline = escape(profile["headline"]) or name
    meta = [f'<meta name="description" content="{about}">',
            '<meta property="og:type" content="website">',
            f'<meta property="og:title" content="{name}: {headline}">',
            f'<meta property="og:description" content="{about}">']
    if logo:
        meta += [f'<meta property="og:image" content="{logo if logo.startswith("https:") else APEX_SITE + logo}">',
                 f'<link rel="icon" href="{logo}">']
    contact = (f'<p>Contact phone: <a href="tel:{re.sub(r"[^0-9+]", "", profile["phone"])}">{phone}</a>'
               f'{" · Address: " + address if address else ""}</p>')
    if address:
        place = quote(re.sub(r"[()]", "", profile["address"]), safe="")
        contact += (f'\n  <p><a href="https://www.google.com/maps/search/?api=1&amp;query={place}" target="_blank" '
                    'rel="noopener noreferrer">Find the address on Google Maps</a> · Call to confirm visiting hours.</p>')
    courses = list(profile["courses"])
    if not showcase and GUIDANCE not in courses:
        courses.append(GUIDANCE)
    values = {
        "name": name, "headline": headline, "about": about, "meta": "\n".join(meta), "contact": contact,
        "logo": f'<img src="{logo}" alt="" width="60" height="60">' if logo else "",
        "courses": "".join(f"<option>{escape(course)}</option>" for course in courses),
        "hide_settings": "" if showcase else " hidden",
    }
    if not showcase:
        page = re.sub(r"<!--SHOWCASE-->.*?<!--/SHOWCASE-->", "", page, flags=re.S)
        page = re.sub(r'(data-flagship-\w+)="[^"]*"', r'\1=""', page)
    # One pass, so an answer that itself contains {{...}} is never filled in again.
    return re.sub(r"\{\{(\w+)\}\}", lambda match: values[match[1]], page)
