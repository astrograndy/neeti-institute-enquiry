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
from urllib.parse import urlencode
from urllib.error import URLError
from urllib.request import Request, urlopen

FORM = Path(__file__).with_name("enquiry_form.html")
LOGO = FORM.with_name("apex-logo.png")
LEARNING_MODES = ("Online Classes (Google Meet)", "Offline Classroom")
IST = timezone(timedelta(hours=5, minutes=30))
# Keep in step with the courses in enquiry_form.html; the tests compare the two lists.
COURSES = {
    "Spoken English", "Personality Development", "Interview Preparation", "Computer Basics",
    "IELTS / Communication Skills",
    "Computer Applications & Digital Basics", "Creative Coding with Scratch",
    "AI for School Projects", "Digital Safety for Students",
    "AI for Study & School Projects", "Python for Beginners", "Prompt Engineering Fundamentals",
    "Excel & Google Sheets Essentials", "Website Building with AI & No-Code",
    "AI Automation & Workflow Builder", "Prompt Engineering & AI Productivity",
    "Data Analytics with Excel, SQL & Power BI", "Build & Deploy Your First AI App",
    "Python for Automation", "AI for Career Launch",
    "AI Tools for Office Productivity", "Excel, Power Query & Reporting Automation",
    "AI Automation for Office Teams", "AI Chatbots & Knowledge Assistants",
    "AI Content Creation & Digital Marketing",
    "No-Code Automation for Small Business", "AI for Marketing & Content",
    "Website & Lead Capture Setup", "Customer Support Chatbots",
    "Business Dashboards with Google Sheets",
    "Help me choose a course",
}
FORMULA_START = ("=", "+", "-", "@")
FIELD_LIMITS = {"student_name": 150, "mobile": 40, "course": 200, "question": 1200}
REQUEST_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}")
WEBHOOK_URL = re.compile(r"https://script\.google\.com/macros/s/[\w-]+/exec")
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
    def __init__(self, address, endpoint, token, trusted_proxy=None, behind_render=False):
        self.endpoint = endpoint
        self.token = token
        self.trusted_proxy = trusted_proxy
        self.behind_render = behind_render
        self.submission_limit = SubmissionLimit()
        super().__init__(address, EnquiryHandler)


def forward_enquiry(endpoint, token, raw):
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
        if enquiry["course"] not in COURSES:
            return 400, {"ok": False, "message": "Please choose a course from the list."}
        mode = body["learning_mode"]
        if mode not in LEARNING_MODES:
            return 400, {"ok": False, "message": "Please choose a learning mode."}
        preference = body.get("demo_time")
        category = body.get("learner_category", "")
        allowed_categories = (
            "", "Middle school student (Classes 6–8)", "High school student (Classes 9–12)",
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
    if body.get("demo_follow_up") == "yes":
        enquiry["demo_follow_up"] = True

    request_id = body.get("request_id")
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

    def send_content(self, status, content_type, body, retry_after=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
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
        phone = os.environ.get("APEX_WHATSAPP_NUMBER", "")
        chat = '<span class="chat unavailable">WhatsApp<span class="chat-more"> support · coming soon</span></span>'
        if re.fullmatch(r"[1-9][0-9]{7,14}", phone):
            message = urlencode({"text": "Hi Apex Skill Academy, I have an enquiry about your courses."})
            chat = (f'<a class="chat" href="{escape(f"https://wa.me/{phone}?{message}", quote=True)}" '
                    'target="_blank" rel="noopener noreferrer">WhatsApp<span class="chat-more"> Chat Support ↗</span></a>')
        return FORM.read_text(encoding="utf-8").replace("<!--WHATSAPP-->", chat).encode()

    def route(self):
        return self.path.partition("?")[0]

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = self.route()
        if path == "/":
            self.send_content(200, "text/html; charset=utf-8", self.render_form())
        elif path == "/apex-logo.png":
            self.send_content(200, "image/png", LOGO.read_bytes())
        elif path == "/healthz":
            self.send_json(200, {"ok": True})
        else:
            self.send_error(404)

    def do_POST(self):
        if self.route() != "/enquiries":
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
        self.send_json(*forward_enquiry(self.server.endpoint, self.server.token,
                                       self.rfile.read(int(length))))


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
    with EnquiryServer((host, port), endpoint, token, trusted_proxy, behind_render) as server:
        print(f"Apex enquiry form listening on http://{host}:{port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
