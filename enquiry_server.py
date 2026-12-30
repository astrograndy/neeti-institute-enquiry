"""Serve the Apex enquiry form and forward validated submissions to Apps Script."""

from datetime import datetime, timedelta, timezone
from html import escape
import json
import os
import re
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address
from pathlib import Path
from threading import Lock
from time import monotonic
from urllib.parse import parse_qs, urlencode
from urllib.error import URLError
from urllib.request import Request, urlopen

from institute import BUILTIN, COURSE_PLANS, GUIDANCE, Institute, fill_page
import seo
import syllabus
from apex_admin import ADMIN_PAGE, MAX_REQUEST, UPI, Admin, SheetError, qr_image

FORM = Path(__file__).with_name("enquiry_form.html")
LOGO = FORM.with_name("apex-logo.png")
PAYMENT_PAGE = FORM.with_name("payment.html")
STATIC = {
    "/qrcode.js": ("text/javascript; charset=utf-8", FORM.with_name("qrcode.js")),
    "/theme.js": ("text/javascript; charset=utf-8", FORM.with_name("theme.js")),
    "/support.webp": ("image/webp", FORM.with_name("support.webp")),
    "/support-still.webp": ("image/webp", FORM.with_name("support-still.webp")),
    "/trainee-1.webp": ("image/webp", FORM.with_name("trainee-1.webp")),
    "/trainee-2.webp": ("image/webp", FORM.with_name("trainee-2.webp")),
    "/share.png": ("image/png", FORM.with_name("share.png")),
    "/favicon.png": ("image/png", FORM.with_name("favicon.png")),
    "/favicon.ico": ("image/png", FORM.with_name("favicon.png")),
    "/theme.css": ("text/css; charset=utf-8", FORM.with_name("theme.css")),
}
BROCHURE = FORM.with_name("apex-skill-academy-course-brochure.pdf")
LEARNING_MODES = ("Online Classes (Google Meet)", "Offline Classroom", "Not decided yet")
IST = timezone(timedelta(hours=5, minutes=30))
# Keep in step with the courses in enquiry_form.html; the tests compare the two lists.
COURSES = {
    *BUILTIN["courses"], GUIDANCE,
    "Computer Applications & Digital Basics", "Creative Coding with Scratch",
    "AI for School Projects", "Digital Safety for Students",
    "AI for Study & School Projects", "Python for Beginners", "Prompt Engineering Fundamentals",
    "Excel & Google Sheets Essentials", "Website Building with AI & No-Code",
    "AI Automation & Workflow Builder", "Prompt Engineering & AI Productivity",
    "Data Analytics with Excel, SQL & Power BI",
    "Python for Automation", "AI for Career Launch",
    "AI Tools for Office Productivity", "Excel, Power Query & Reporting Automation",
    "AI Automation for Office Teams", "AI Chatbots & Knowledge Assistants",
    "AI Content Creation & Digital Marketing",
    "No-Code Automation for Small Business", "AI for Marketing & Content",
    "Website & Lead Capture Setup", "Customer Support Chatbots",
    "Business Dashboards with Google Sheets",
}
WAITING_PAGE = (b'<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="5">'
                b'<meta name="viewport" content="width=device-width,initial-scale=1"><title>One moment</title>'
                b'<p>The enquiry form is starting. This page reloads by itself.</p></html>')
DEMO_UPI = "demo"
FORMULA_START = ("=", "+", "-", "@")
FIELD_LIMITS = {"student_name": 150, "mobile": 40, "course": 200, "question": 1200}
REQUEST_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}")
WEBHOOK_URL = re.compile(r"https://script\.google\.com/macros/s/[\w-]+/exec")
# How long browsers keep a file, in seconds. Styles and scripts are short, so a new release shows up quickly.
IMAGE_AGE, SCRIPT_AGE = 86400, 300
RATE_WINDOW = 60
CLIENT_LIMIT = 5
TOTAL_LIMIT = 30


class SubmissionLimit:
    def __init__(self):
        self.recent = deque()
        self.lock = Lock()

    def allow(self, client, now):
        with self.lock:
            while self.recent and self.recent[0][0] <= now - RATE_WINDOW:
                self.recent.popleft()
            if len(self.recent) >= TOTAL_LIMIT:
                return False
            if sum(address == client for _, address in self.recent) >= CLIENT_LIMIT:
                return False
            self.recent.append((now, client))
            return True


class EnquiryServer(ThreadingHTTPServer):
    def __init__(self, address, endpoint, token, trusted_proxy=None, behind_render=False, from_sheet=False):
        self.endpoint = endpoint
        self.token = token
        self.trusted_proxy = trusted_proxy
        self.behind_render = behind_render
        self.admin_local_trial = (address[0] == "127.0.0.1" and not trusted_proxy and not behind_render and
                                  os.getenv("APEX_ADMIN_LOCAL_TRIAL") == "1")
        self.admin = Admin(endpoint, local_trial=self.admin_local_trial)
        self.institute = Institute(endpoint, token, from_sheet)
        self.submission_limit = SubmissionLimit()
        super().__init__(address, EnquiryHandler)


def payment_upi():
    """The UPI ID from UPI_ID, "demo" for a page that takes no money, or nothing."""
    upi = os.environ.get("UPI_ID", "").strip()
    return upi if upi == DEMO_UPI or UPI.fullmatch(upi) else ""


def forward_enquiry(endpoint, token, raw, courses=COURSES):
    try:
        body = json.loads(raw)
    except (UnicodeError, ValueError, RecursionError):
        return 400, {"ok": False, "message": "Invalid submission."}
    if not isinstance(body, dict):
        return 400, {"ok": False, "message": "Invalid submission."}
    if body.get("website"):
        return 200, {"ok": True}

    apex = "learning_mode" in body
    enquiry = {}
    for field, limit in FIELD_LIMITS.items():
        value = body.get(field)
        value = value.strip() if isinstance(value, str) else ""
        if (not value and not (apex and field == "question")) or len(value.encode("utf-16-le", errors="surrogatepass")) // 2 > limit:
            return 400, {"ok": False, "message": "Please check the enquiry fields and try again."}
        if field == "mobile" and not (
            re.fullmatch(r"[0-9]{10}", value) if apex else
            re.fullmatch(r"\+?[0-9 ()-]+", value) and 7 <= sum(c.isdigit() for c in value) <= 15
        ):
            return 400, {"ok": False, "message": "Please enter a valid mobile number."}
        if field != "mobile" and value.startswith(FORMULA_START):
            value = "'" + value  # Google Sheets then shows it as text instead of running it.
        enquiry[field] = value

    if apex:
        if enquiry["course"] not in courses:
            return 400, {"ok": False, "message": "Please choose a course from the list."}
        mode = body["learning_mode"]
        if mode not in LEARNING_MODES:
            return 400, {"ok": False, "message": "Please choose a learning mode."}
        preference = body.get("demo_time")
        category = body.get("learner_category", "")
        allowed_categories = (
            "", "School student (Classes 6–12)", "Middle school student (Classes 6–8)", "High school student (Classes 9–12)",
            "College student or recent graduate", "Working professional",
            "Business owner or freelancer", "Not sure yet",
        )
        if category not in allowed_categories:
            return 400, {"ok": False, "message": "Please choose a valid learner category."}
        details = [enquiry["question"], f"Preferred learning mode: {mode}"]
        if category:
            details.append(f"Learner category: {category}")
        if body.get("wants_demo") is True:
            try:
                if not isinstance(preference, str) or not re.fullmatch(
                    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}", preference
                ):
                    raise ValueError
                slot = datetime.fromisoformat(preference)
            except ValueError:
                return 400, {"ok": False, "message": "Please choose a valid demo date and time."}
            if slot.replace(tzinfo=IST) <= datetime.now(IST):
                return 400, {"ok": False, "message": "Please choose a demo date and time in the future."}
            details.append(f"Free demo requested: {slot:%Y-%m-%d %H:%M} IST")
        enquiry["question"] = "\n".join(filter(None, details))

    student_email = body.get("student_email", "")
    if not isinstance(student_email, str):
        return 400, {"ok": False, "message": "Please enter a valid email address."}
    student_email = student_email.strip()
    if student_email:
        if len(student_email) > 254 or student_email.startswith(FORMULA_START) or not re.fullmatch(
            r"[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+", student_email
        ):
            return 400, {"ok": False, "message": "Please enter a valid email address."}
        enquiry["student_email"] = student_email
    else:
        return 400, {"ok": False, "message": "Please enter your email address."}
    if body.get("demo_follow_up") == "yes":
        enquiry["demo_follow_up"] = True

    return save_enquiry(endpoint, token, enquiry, body.get("request_id"))


def forward_payment(endpoint, token, raw, fees):
    """Save the details of a UPI payment that a student reports. Only the owner can see whether it arrived."""
    try:
        body = json.loads(raw)
    except ValueError:
        body = None
    if not isinstance(body, dict):
        return 400, {"ok": False, "message": "Invalid submission."}
    name, mobile, course, reference = (
        body[key].strip() if isinstance(body.get(key), str) else ""
        for key in ("student_name", "mobile", "course", "reference"))
    if not 0 < len(name) <= 150:
        return 400, {"ok": False, "message": "Please enter your name."}
    if not re.fullmatch(r"[0-9]{10}", mobile):
        return 400, {"ok": False, "message": "Please enter a valid mobile number."}
    if course not in fees:
        return 400, {"ok": False, "message": "Please choose a course from the list."}
    if not re.fullmatch(r"[0-9]{12}", reference):
        return 400, {"ok": False, "message": "Enter the 12-digit UPI reference number from your payment app."}
    return save_enquiry(endpoint, token, {
        "student_name": "'" + name if name.startswith(FORMULA_START) else name, "mobile": mobile, "course": course,
        "question": f"PAYMENT REPORTED, check it in your UPI app\nFee: ₹{fees[course]}\nUPI reference: {reference}",
    }, body.get("request_id"))


def save_enquiry(endpoint, token, enquiry, request_id):
    if not isinstance(request_id, str) or not REQUEST_ID.fullmatch(request_id):
        return 400, {"ok": False, "message": "Please reload the form and try again."}
    request = Request(
        endpoint,
        data=json.dumps({**enquiry, "request_id": request_id, "token": token}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(request, timeout=12) as response:
            result = json.loads(response.read(8192))
        if isinstance(result, dict) and result.get("ok") is True:
            return 200, {"ok": True}
    except (URLError, OSError, ValueError):
        pass
    return 502, {"ok": False, "message": "We couldn’t confirm your submission. Please try again."}


class EnquiryHandler(BaseHTTPRequestHandler):
    timeout = 15

    def send_content(self, status, content_type, body, retry_after=None, max_age=0):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", f"public, max-age={max_age}" if max_age else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        if retry_after is not None:
            self.send_header("Retry-After", str(retry_after))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status, result, retry_after=None):
        self.send_content(status, "application/json", json.dumps(result).encode(), retry_after)

    def client_ip(self):
        peer = ip_address(self.client_address[0])
        header = None
        if peer == self.server.trusted_proxy:
            header = "X-Real-IP"
        elif self.server.behind_render:
            # Render sits behind Cloudflare, which sets this itself. X-Forwarded-For can be faked.
            header = "CF-Connecting-IP"
        if header:
            try:
                return ip_address(self.headers.get(header, ""))
            except ValueError:
                pass
        return peer

    def render_form(self):
        settings = self.server.admin.settings()
        institute = self.server.institute
        profile = institute.current()
        if not profile:
            return None
        phone = profile["whatsapp"] if institute.from_sheet else settings["phone"]
        chat = '<span class="chat unavailable">WhatsApp<span class="chat-more"> support · coming soon</span></span>'
        if re.fullmatch(r"[1-9][0-9]{7,14}", phone):
            message = urlencode({"text": f"Hi {profile['name']}, I have an enquiry about your courses."})
            chat = (f'<a class="chat" href="{escape(f"https://wa.me/{phone}?{message}", quote=True)}" '
                    'target="_blank" rel="noopener noreferrer">WhatsApp<span class="chat-more"> Chat Support ↗</span></a>')
            if not institute.from_sheet:
                chat = (chat.replace('class="chat"', 'class="chat helper" aria-label="Chat with us on WhatsApp" title="Chat with us on WhatsApp"')
                        .replace(">WhatsApp<", '><picture><source srcset="/support-still.webp" media="(prefers-reduced-motion: reduce)"><img src="/support.webp" alt="" width="112" height="112"></picture><')
                        .replace('<span class="chat-more"> Chat Support ↗</span>', ""))
        if institute.from_sheet and not phone:
            chat = ""
        page = fill_page(FORM.read_text(encoding="utf-8"), profile, showcase=not institute.from_sheet)
        page = page.replace("<!--WHATSAPP-->", chat).replace("<!--HEAD-->", seo.home_head(profile, institute.from_sheet))
        page = page.replace("<!--COURSE-LINKS-->", seo.course_links()).replace("<!--PATHS-->", seo.paths())
        page = page.replace("<!--PROJECTS-->", seo.projects()).replace("<!--TRAINEES-->", seo.trainees())
        page = page.replace("<!--FAQS-->", seo.faqs()).replace("<!--CATALOGUE-->", seo.catalogue())
        if self.takes_payments():
            page = page.replace("<!--PAY-LINK-->", '<a href="/payment">Pay fees</a>')
            page = page.replace("<!--PAY-->", '<p class="pay">Already joined? <a href="/payment">Pay your course fee</a></p>')
        for key, value in ({} if institute.from_sheet else settings["flagship"]).items():
            replacement = f'data-flagship-{key}="{escape(value, quote=True)}"'
            page = re.sub(rf'data-flagship-{key}="[^"]*"', lambda _: replacement, page, count=1)
        return page.encode()

    def route(self):
        return self.path.partition("?")[0]

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = self.route()
        if path == "/":
            page = self.render_form()
            if page:
                self.send_content(200, "text/html; charset=utf-8", page)
            else:
                self.send_content(503, "text/html; charset=utf-8", WAITING_PAGE, retry_after=5)
        elif path == "/apex-logo.png":
            self.send_content(200, "image/png", LOGO.read_bytes(), max_age=IMAGE_AGE)
        elif path == f"/{BROCHURE.name}":
            self.send_content(200, "application/pdf", BROCHURE.read_bytes())
        elif path == "/syllabus":
            query = parse_qs(self.path.partition("?")[2])
            course = syllabus.find(self.server.token, query.get("course", [""])[0], query.get("key", [""])[0])
            profile = self.server.institute.current()
            if not course or not profile or self.server.institute.from_sheet:
                self.send_error(404)
                return
            page = syllabus.render(course, COURSE_PLANS[course][0], profile["name"], profile["logo"],
                                   '<a href="/#contact">Contact us</a>')
            self.send_content(200, "text/html; charset=utf-8", page.encode())
        elif path in STATIC:
            kind, file = STATIC[path]
            self.send_content(200, kind, file.read_bytes(), max_age=IMAGE_AGE if kind.startswith("image/") else SCRIPT_AGE)
        elif path == "/robots.txt":
            self.send_content(200, "text/plain; charset=utf-8", seo.robots(self.server.institute.from_sheet).encode())
        elif path == "/sitemap.xml" and seo.site(self.server.institute.from_sheet):
            self.send_content(200, "application/xml; charset=utf-8", seo.sitemap(self.server.institute.from_sheet).encode())
        elif (path == "/courses" or path.startswith("/courses/")) and not self.server.institute.from_sheet:
            self.send_course(path)
        elif path == "/privacy":
            profile = self.server.institute.current()
            if not profile:
                self.send_content(503, "text/html; charset=utf-8", WAITING_PAGE, 5)
                return
            self.send_page(seo.render_privacy(profile, self.server.institute.from_sheet))
        elif path == "/healthz":
            self.send_json(200, {"ok": True})
        elif path == "/admin":
            if self.require_admin():
                institute = self.server.institute
                profile = institute.current() or {**BUILTIN, "name": "Institute", "logo": ""}
                page = fill_page(ADMIN_PAGE.read_text(encoding="utf-8"), profile, showcase=not institute.from_sheet)
                self.send_content(200, "text/html; charset=utf-8", page.encode())
        elif path == "/payment":
            settings = self.payment_settings()
            if not settings:
                return
            page = self.render_payment(settings)
            self.send_content(200, "text/html; charset=utf-8", page.encode())
        elif path == "/payment/qr":
            settings = self.payment_settings()
            if not settings:
                return
            kind, image = qr_image(settings["qr"])
            if kind:
                self.send_content(200, kind, image)
            else:
                self.send_error(404)
        else:
            self.send_error(404)

    def send_course(self, path):
        name = path.removeprefix("/courses").strip("/")
        if name and name not in seo.COURSE_SLUGS:
            self.send_error(404)
        elif path != (f"/courses/{name}" if name else "/courses"):
            # One address for each page, so search engines do not see copies.
            self.send_response(301)
            self.send_header("Location", f"/courses/{name}" if name else "/courses")
            self.send_header("Content-Length", "0")
            self.end_headers()
        else:
            profile = self.server.institute.current()
            page = seo.render_course(seo.COURSE_SLUGS[name], profile) if name else seo.render_courses(profile)
            self.send_page(page)

    def takes_payments(self):
        return payment_upi() or (self.server.admin.enabled and self.server.admin.settings()["payments_enabled"])

    def send_page(self, page):
        if self.takes_payments():
            page = page.replace("<!--PAY-LINK-->", '<a href="/payment">Pay fees</a>')
        self.send_content(200, "text/html; charset=utf-8", page.encode())

    def fees(self, profile):
        """Courses with a single plain amount, which can go into a QR code. "From ₹500 a month" cannot."""
        fees = ({course["name"]: course.get("fee", "") for course in profile["course_details"]}
                if self.server.institute.from_sheet else {name: fee for name, (_, fee) in COURSE_PLANS.items()})
        fees = {name: re.sub(r"[₹,\s]", "", fee) for name, fee in fees.items()}
        return {name: fee for name, fee in fees.items() if re.fullmatch(r"[0-9]{1,6}", fee)}

    def render_payment(self, settings):
        profile = self.server.institute.current() or {**BUILTIN, "name": "Institute", "logo": "", "whatsapp": ""}
        phone = profile["whatsapp"] if self.server.institute.from_sheet else settings["phone"]
        proof = "Keep the payment receipt and share it with your counsellor."
        if re.fullmatch(r"[1-9][0-9]{7,14}", phone):
            message = urlencode({"text": f"Hi {profile['name']}, I have paid my course fee. Here is the receipt."})
            proof = (f'Send the receipt <a href="{escape(f"https://wa.me/{phone}?{message}", quote=True)}" '
                     'target="_blank" rel="noopener noreferrer">on WhatsApp</a>, so we can confirm your seat.')
        options = "".join(f'<option data-fee="{fee}">{escape(name)}</option>' for name, fee in self.fees(profile).items())
        upi, demo = escape(settings["upi"]), settings["upi"] == DEMO_UPI
        values = {
            "name": escape(profile["name"]), "upi": upi, "proof": proof,
            "course_options": options,
            "logo": f'<img src="{escape(profile["logo"])}" alt="">' if profile["logo"] else "",
            "demo": '<p class="demo">Demo only. This QR code does not take real payments.</p>' if demo else "",
            "qr": '<img src="/payment/qr" alt="Payment QR code">' if settings["qr"] else "",
            "upi_line": (f'<div class="id"><strong>{upi}</strong><button type="button" id="copy">Copy UPI ID</button></div>'
                         # A bare UPI ID invites any amount, so it is shown only where fees are not fixed.
                         if upi and not demo and (settings["qr"] or not options) else ""),
        }
        page = PAYMENT_PAGE.read_text(encoding="utf-8")
        return re.sub(r"\{\{(\w+)\}\}", lambda match: values[match[1]], page)

    def payment_settings(self):
        """Return the settings if payments are published; otherwise send the error page."""
        admin = self.server.admin
        if admin.enabled:
            try:
                admin.load()
            except SheetError:
                self.send_error(503, "Payment details are temporarily unavailable")
                return None
            if admin.settings()["payments_enabled"]:
                return admin.settings()
        if payment_upi():
            return {**admin.settings(), "upi": payment_upi(), "qr": ""}
        self.send_error(404)
        return None

    def require_admin(self):
        admin = self.server.admin
        local_host = self.headers.get("Host", "").split(":", 1)[0] in ("127.0.0.1", "localhost")
        if not admin.enabled or (self.server.admin_local_trial and not local_host):
            self.send_error(404)
        elif admin.guard.blocked(self.client_ip()):
            self.send_error(429, "Too many wrong passwords. Try again in 15 minutes.")
        elif admin.authorized(self.headers.get("Authorization", "")):
            return True
        else:
            if self.headers.get("Authorization"):
                admin.guard.fail(self.client_ip())
            self.send_response(401)
            self.send_header("WWW-Authenticate", 'Basic realm="Institute owner"')
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()
        return False

    def post_admin(self):
        if not self.require_admin():
            return
        length = self.headers.get("Content-Length", "")
        if (self.headers.get_content_type() != "application/json" or
                self.headers.get("X-Apex-Admin") != "1" or
                not re.fullmatch(r"[0-9]{1,6}", length) or not 0 < int(length) <= MAX_REQUEST):
            self.send_json(400, {"ok": False, "error": "Invalid request."})
            return
        try:
            body = json.loads(self.rfile.read(int(length)))
            if not isinstance(body, dict):
                raise ValueError
        except (ValueError, UnicodeError, RecursionError):
            self.send_json(400, {"ok": False, "error": "Invalid request."})
            return
        admin = self.server.admin
        action = body.get("action")
        if action in ("get_settings", "save_settings"):
            try:
                if action == "save_settings":
                    admin.save(body)
                else:
                    admin.load()
                self.send_json(200, {"ok": True, "settings": admin.settings()})
            except ValueError as error:
                self.send_json(400, {"ok": False, "error": str(error)})
            except SheetError as error:
                self.send_json(502, {"ok": False, "error": str(error)})
        elif action in ("admin_list", "admin_update"):
            self.send_json(*admin.sheets(body))
        else:
            self.send_json(400, {"ok": False, "error": "Unknown action."})

    def do_POST(self):
        if self.route() == "/admin/api":
            self.post_admin()
            return
        if self.route() not in ("/enquiries", "/payments"):
            self.send_error(404)
            return
        length = self.headers.get("Content-Length", "")
        if (
            self.headers.get_content_type() != "application/json"
            or not re.fullmatch(r"[0-9]{1,5}", length)
            or not 0 < int(length) <= 12000
        ):
            self.send_json(400, {"ok": False, "message": "Invalid submission."})
            return
        if not self.server.submission_limit.allow(self.client_ip(), monotonic()):
            self.send_json(429, {"ok": False, "message": "Too many attempts. Try again in a minute."},
                           retry_after=RATE_WINDOW)
            return
        raw = self.rfile.read(int(length))
        institute = self.server.institute
        profile = institute.current()
        if not profile:
            self.send_json(503, {"ok": False, "message": "The form is still starting. Please try again in a minute."})
            return
        if self.route() == "/payments":
            status, result = forward_payment(self.server.endpoint, self.server.token, raw, self.fees(profile))
            if status == 200 and not institute.from_sheet:
                result["syllabus"] = syllabus.link(self.server.token, json.loads(raw)["course"].strip())
            self.send_json(status, result)
            return
        courses = {*profile["courses"], GUIDANCE} if institute.from_sheet else COURSES
        self.send_json(*forward_enquiry(self.server.endpoint, self.server.token, raw, courses))


def main():
    endpoint = os.environ.get("NEETI_WEBHOOK_URL", "")
    token = os.environ.get("NEETI_WEBHOOK_TOKEN", "")
    if not WEBHOOK_URL.fullmatch(endpoint) or not token:
        raise SystemExit("Set NEETI_WEBHOOK_URL to the Apps Script /exec URL and set NEETI_WEBHOOK_TOKEN.")
    host = os.environ.get("NEETI_HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    proxy = os.environ.get("NEETI_TRUSTED_PROXY")
    try:
        trusted_proxy = ip_address(proxy) if proxy else None
    except ValueError:
        raise SystemExit("NEETI_TRUSTED_PROXY must be a single IP address.")
    behind_render = os.environ.get("RENDER") == "true"
    from_sheet = os.environ.get("INSTITUTE_FROM_SHEET") == "1"
    with EnquiryServer((host, port), endpoint, token, trusted_proxy, behind_render, from_sheet) as server:
        print(f"Apex enquiry form listening on http://{host}:{port}", flush=True)
        server.admin.load_in_background()
        server.institute.keep_fresh()
        server.serve_forever()


if __name__ == "__main__":
    main()
