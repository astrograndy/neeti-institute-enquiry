"""Serve the Apex enquiry form and forward validated submissions to Apps Script."""

from datetime import datetime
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
    def __init__(self, address, endpoint, token, trusted_proxy=None):
        self.endpoint = endpoint
        self.token = token
        self.trusted_proxy = trusted_proxy
        self.submission_limit = SubmissionLimit()
        super().__init__(address, EnquiryHandler)


def forward_enquiry(endpoint, token, raw):
    try:
        body = json.loads(raw)
    except (UnicodeError, ValueError):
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
        enquiry[field] = value

    if apex:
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
            details.append(f"Free demo requested: {slot:%Y-%m-%d %H:%M} IST")
        enquiry["question"] = "\n".join(filter(None, details))

    student_email = body.get("student_email", "")
    if not isinstance(student_email, str):
        return 400, {"ok": False, "message": "Please enter a valid email address."}
    student_email = student_email.strip()
    if student_email:
        if len(student_email) > 254 or not re.fullmatch(
            r"[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+", student_email
        ):
            return 400, {"ok": False, "message": "Please enter a valid email address."}
        enquiry["student_email"] = student_email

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
        self.wfile.write(body)

    def send_json(self, status, result, retry_after=None):
        self.send_content(status, "application/json", json.dumps(result).encode(), retry_after)

    def client_ip(self):
        peer = ip_address(self.client_address[0])
        if peer == self.server.trusted_proxy:
            try:
                return ip_address(self.headers.get("X-Real-IP", ""))
            except ValueError:
                pass
        return peer

    def render_form(self):
        phone = os.environ.get("APEX_WHATSAPP_NUMBER", "")
        chat = '<span class="chat unavailable">WhatsApp support · coming soon</span>'
        if re.fullmatch(r"[1-9][0-9]{7,14}", phone):
            message = urlencode({"text": "Hi Apex Skill Academy, I have an enquiry about your courses."})
            chat = (f'<a class="chat" href="{escape(f"https://wa.me/{phone}?{message}", quote=True)}" '
                    'target="_blank" rel="noopener noreferrer">WhatsApp Chat Support ↗</a>')
        return FORM.read_text(encoding="utf-8").replace("<!--WHATSAPP-->", chat).encode()

    def do_GET(self):
        if self.path == "/":
            self.send_content(200, "text/html; charset=utf-8", self.render_form())
        elif self.path == "/apex-logo.png":
            self.send_content(200, "image/png", LOGO.read_bytes())
        elif self.path == "/healthz":
            self.send_json(200, {"ok": True})
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path != "/enquiries":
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
    with EnquiryServer((host, port), endpoint, token, trusted_proxy) as server:
        print(f"Neeti enquiry form listening on http://{host}:{port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
