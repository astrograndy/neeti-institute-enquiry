"""Owner-only enquiry editor and website settings for Apex, stored in the owner's Google Sheet."""
import base64
import binascii
from collections import deque
import hmac
import json
import os
from pathlib import Path
import re
from threading import Lock, Thread
from time import monotonic, sleep
from urllib.error import URLError
from urllib.request import Request, urlopen

ADMIN_PAGE = Path(__file__).with_name("apex_admin.html")
PHONE = re.compile(r"[1-9][0-9]{7,14}")
UPI = re.compile(r"[A-Za-z0-9._-]{2,128}@[A-Za-z0-9._-]{2,64}")
MAX_REQUEST = 400000
LOGIN_WINDOW = 15 * 60
LOGIN_ATTEMPTS = 5
RELOAD_WAIT = 30
FLAGSHIP_DEFAULTS = {
    "duration": "4 weeks",
    "schedule": "Saturday and Sunday, 11:00 AM–12:30 PM IST",
    "fee": "₹2,999 total, including practice exercises",
}


class SheetError(Exception):
    """The Google Sheet could not be read or changed."""


class LoginGuard:
    """Block a visitor for a while after too many wrong passwords."""

    def __init__(self):
        self.failures = deque()
        self.lock = Lock()

    def blocked(self, client):
        with self.lock:
            while self.failures and self.failures[0][0] <= monotonic() - LOGIN_WINDOW:
                self.failures.popleft()
            return sum(address == client for _, address in self.failures) >= LOGIN_ATTEMPTS

    def fail(self, client):
        with self.lock:
            self.failures.append((monotonic(), client))


class Admin:
    def __init__(self, endpoint, local_trial=False):
        self.endpoint = endpoint
        self.username = os.getenv("APEX_ADMIN_USER", "")
        self.password = os.getenv("APEX_ADMIN_PASSWORD", "")
        self.token = os.getenv("APEX_ADMIN_TOKEN", "")
        self.enabled = bool(self.username and len(self.password) >= (8 if local_trial else 24) and len(self.token) >= 32)
        self.guard = LoginGuard()
        self.saved = None
        self.next_load = 0
        self.lock = Lock()

    def settings(self):
        """Return the saved settings, or the defaults while they have not been loaded."""
        return self.saved or {
            "phone": os.getenv("APEX_WHATSAPP_NUMBER", "918002471685").strip(),
            "upi": "", "qr": "", "payments_enabled": False, "flagship": FLAGSHIP_DEFAULTS.copy(),
        }

    def load(self):
        """Fetch the settings once. Raise SheetError rather than pass defaults off as saved values."""
        with self.lock:
            if self.saved:
                return
            if monotonic() < self.next_load:
                raise SheetError("The Sheet connection is unavailable. Try again in a minute.")
            self.next_load = monotonic() + RELOAD_WAIT
            status, result = self.sheets({"action": "admin_load_settings"})
            if status != 200:
                raise SheetError(f"Could not load the settings: {result.get('error')}")
            stored = result.get("settings")
            if stored == "":
                self.saved = self.settings()
                return
            try:
                self.saved = check_settings(json.loads(stored))
            except (TypeError, ValueError, AttributeError) as error:
                raise SheetError("The Site Settings tab holds values that cannot be read.") from error

    def load_in_background(self):
        def attempt():
            for _ in range(5):
                try:
                    return self.load()
                except SheetError as error:
                    print(f"Website settings not loaded, using defaults: {error}", flush=True)
                    sleep(RELOAD_WAIT + 1)
        if self.enabled:
            Thread(target=attempt, daemon=True).start()

    def authorized(self, header):
        try:
            scheme, encoded = header.split(" ", 1)
            user, password = base64.b64decode(encoded, validate=True).split(b":", 1)
            return scheme.lower() == "basic" and hmac.compare_digest(user, self.username.encode()) and hmac.compare_digest(
                password, self.password.encode())
        except (ValueError, binascii.Error):
            return False

    def save(self, body):
        settings = check_settings(body)
        with self.lock:
            status, result = self.sheets({"action": "admin_save_settings", "settings": json.dumps(settings)})
            if status != 200:
                raise SheetError(f"Settings were not saved: {result.get('error')}")
            self.saved = settings
        return settings

    def sheets(self, body):
        request = Request(self.endpoint,
                          data=json.dumps({**body, "admin_token": self.token}, ensure_ascii=False).encode(errors="replace"),
                          headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urlopen(request, timeout=12) as response:
                result = json.loads(response.read(1500001))
            if isinstance(result, dict):
                if result.get("error") == "unauthorized":
                    result["error"] = "The Apps Script needs the updated Code.gs. See HOSTING.md."
                return (200 if result.get("ok") else 409), result
        except (URLError, OSError, ValueError):
            pass
        return 502, {"ok": False, "error": "The Sheet connection is unavailable."}


def check_settings(body):
    phone, upi, qr = (body.get(key, "") for key in ("phone", "upi", "qr"))
    enabled = body.get("payments_enabled") is True
    if not all(isinstance(value, str) for value in (phone, upi, qr)):
        raise ValueError("Invalid settings.")
    phone = re.sub(r"[+ ()-]", "", phone)
    upi = upi.strip()
    if phone and not PHONE.fullmatch(phone):
        raise ValueError("Enter an international WhatsApp number.")
    if upi and not UPI.fullmatch(upi):
        raise ValueError("Enter a valid UPI ID.")
    if qr:
        kind, data = qr_image(qr)
        if not kind or len(data) > 250000:
            raise ValueError("Upload a PNG or JPEG QR image under 250 KB.")
    if enabled and not (upi or qr):
        raise ValueError("Add a UPI ID or QR image first.")
    flagship = body.get("flagship")
    if not isinstance(flagship, dict) or any(
        not isinstance(flagship.get(key), str) or not 0 < len(flagship[key].strip()) <= 160
        for key in FLAGSHIP_DEFAULTS
    ):
        raise ValueError("Enter a course duration, schedule, and fee of up to 160 characters each.")
    return {"phone": phone, "upi": upi, "qr": qr, "payments_enabled": enabled,
            "flagship": {key: flagship[key].strip() for key in FLAGSHIP_DEFAULTS}}


def qr_image(value):
    try:
        prefix, data = value.split(",", 1)
        decoded = base64.b64decode(data, validate=True)
    except (ValueError, binascii.Error):
        return "", b""
    if prefix == "data:image/png;base64" and decoded.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", decoded
    if prefix == "data:image/jpeg;base64" and decoded.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", decoded
    return "", b""
