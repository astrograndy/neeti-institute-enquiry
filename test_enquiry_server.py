"""Run with: python -m unittest"""

import base64
from datetime import datetime, timedelta
from http.client import HTTPConnection
import io
import json
import os
import re
from threading import Thread
import unittest
from unittest.mock import patch

import apex_admin
import enquiry_server as app
import institute
import seo
import syllabus

VALID = {
    "student_name": "Test Student", "mobile": "9876543210", "course": "Spoken English",
    "question": "", "learning_mode": "Offline Classroom", "request_id": "test-1",
    "student_email": "student@example.com",
}


class FakeSheet:
    """Stands in for Apps Script and records what would have been saved."""

    def __init__(self):
        self.saved = []

    def __call__(self, request, timeout):
        self.saved.append(json.loads(request.data))
        return self

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def read(self, _size):
        return b'{"ok": true}'


class ServerCase(unittest.TestCase):
    def setUp(self):
        self.sheet = FakeSheet()
        self.enterContext(patch.object(app, "urlopen", self.sheet))
        self.enterContext(patch.object(app.EnquiryHandler, "log_message", lambda *_: None))
        self.start()

    def start(self, **options):
        server = app.EnquiryServer(("127.0.0.1", 0), "http://sheet.invalid", "secret", **options)
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.port = server.server_port
        return server

    def request(self, method, path, body=None, headers=None):
        connection = HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            connection.request(method, path, body, {"Content-Type": "application/json", **(headers or {})})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def submit(self, headers=None, **changes):
        return self.request("POST", "/enquiries", json.dumps({**VALID, **changes}), headers)[0]


class ServerTest(ServerCase):
    def test_valid_enquiry_is_saved(self):
        self.assertEqual(self.submit(), 200)
        self.assertEqual(self.sheet.saved[0]["mobile"], "9876543210")

    def test_every_course_has_a_plan_and_a_payable_fee(self):
        self.assertEqual({*institute.COURSE_PLANS, institute.GUIDANCE}, app.COURSES)
        for name, (duration, fee) in institute.COURSE_PLANS.items():
            self.assertRegex(fee, r"^₹[0-9,]+$", name)
            self.assertTrue(duration)
        with patch.dict(os.environ, {"UPI_ID": "apex@upi"}):
            self.assertEqual(self.request("GET", "/payment")[1].count(b"data-fee="), 29)
            self.assertNotIn(b'id="copy"', self.request("GET", "/payment")[1])

    def test_syllabus_matches_every_course_and_its_length(self):
        self.assertEqual({*syllabus.SYLLABUS}, {*institute.COURSE_PLANS})
        for name, (duration, _) in institute.COURSE_PLANS.items():
            number, unit = duration.split()
            self.assertEqual(len(syllabus.SYLLABUS[name]["weeks"]), int(number) * (4 if unit.startswith("month") else 1), name)
            self.assertTrue(all(len(week) == 2 for week in syllabus.SYLLABUS[name]["weeks"]), name)

    def test_reported_payment_is_saved_and_opens_only_its_syllabus(self):
        paid = {"student_name": "Asha", "mobile": "9876543210", "course": "Spoken English", "reference": "123456789012",
                "request_id": "pay-1"}

        def report(**changes):
            status, body = self.request("POST", "/payments", json.dumps({**paid, **changes}))
            return status, json.loads(body)
        status, result = report(fee="1")
        self.assertEqual(status, 200)
        saved = self.sheet.saved[0]
        self.assertIn("Fee: ₹2999\nUPI reference: 123456789012", saved["question"])
        self.assertNotIn("student_email", saved)
        self.assertIn(b"Introducing yourself", self.request("GET", result["syllabus"])[1])
        for path in ("/syllabus", "/syllabus?course=spoken-english", result["syllabus"].replace("spoken-english", "python-for-beginners"),
                     "/syllabus?course=spoken-english&key=%C3%A9"):
            self.assertEqual(self.request("GET", path)[0], 404, path)
        for change in ({"reference": "123"}, {"mobile": "12"}, {"course": "Free"}, {"student_name": ""}):
            self.assertEqual(report(**change)[0], 400, change)
        self.assertEqual(len(self.sheet.saved), 1)

    def test_payment_page_follows_the_upi_setting(self):
        for upi, status in (("", 404), ("not a upi id", 404), ("<b>@x", 404), ("demo", 200), ("apex@upi", 200)):
            with patch.dict(os.environ, {"UPI_ID": upi}):
                code, page = self.request("GET", "/payment")
                self.assertEqual(code, status, upi)
                self.assertEqual(b'href="/payment"' in self.request("GET", "/")[1], status == 200)
                if status == 200:
                    self.assertEqual(b"does not take real payments" in page, upi == "demo")
                    self.assertNotIn(b"{{", page)
        for path in app.STATIC:
            self.assertEqual(self.request("GET", path)[0], 200, path)

    def test_every_course_has_its_own_search_page(self):
        listed = [course for _, _, courses in seo.GROUPS for course in courses]
        self.assertEqual(sorted(listed), sorted(institute.COURSE_PLANS))
        titles, descriptions = set(), set()
        home = self.request("GET", "/")[1].decode()
        locations = re.findall(r"<loc>(.*?)</loc>", self.request("GET", "/sitemap.xml")[1].decode())
        self.assertEqual(len(locations), 32)
        for location in locations:
            path = location.removeprefix(institute.APEX_SITE)
            status, body = self.request("GET", path)
            page = body.decode()
            self.assertEqual(status, 200, path)
            self.assertIn(f'<link rel="canonical" href="{location}">', page)
            self.assertEqual(page.count("<h1"), 1, path)
            self.assertNotIn("{{", page)
            titles.add(re.search(r"<title>(.*?)</title>", page)[1])
            descriptions.add(re.search(r'name="description" content="(.*?)"', page)[1])
            for data in re.findall(r'<script type="application/ld\+json">(.*?)</script>', page):
                json.loads(data)
            if path.startswith("/courses/"):
                self.assertIn(f'href="{path}"', home)
        self.assertEqual((len(titles), len(descriptions)), (32, 32))
        self.assertEqual(self.request("GET", "/courses/none")[0], 404)
        self.assertEqual(self.request("GET", "/courses/")[0], 301)

    def test_public_address_can_change(self):
        with patch.dict(os.environ, {"SITE_URL": "https://example.com/"}):
            self.assertIn(b'rel="canonical" href="https://example.com/"', self.request("GET", "/")[1])
            self.assertIn(b"Sitemap: https://example.com/sitemap.xml", self.request("GET", "/robots.txt")[1])

    def test_email_is_required(self):
        self.assertEqual(self.submit(student_email=""), 400)
        self.assertEqual(self.sheet.saved, [])

    def test_tracking_parameters_do_not_break_links(self):
        for path in ("/?utm_source=whatsapp", "/?fbclid=1", "/healthz?x=1"):
            self.assertEqual(self.request("GET", path)[0], 200, path)
        self.assertEqual(self.request("GET", "/enquiry_server.py")[0], 404)

    def test_brochure_is_served(self):
        status, content = self.request("GET", "/apex-skill-academy-course-brochure.pdf")
        self.assertEqual((status, content[:5]), (200, b"%PDF-"))

    def test_head_sends_headers_only(self):
        self.assertEqual(self.request("HEAD", "/"), (200, b""))

    def test_deeply_nested_json_is_rejected(self):
        self.assertEqual(self.request("POST", "/enquiries", "[" * 11000)[0], 400)

    def test_question_without_a_learning_mode_is_saved(self):
        self.assertEqual(self.submit(learning_mode="Not decided yet"), 200)

    def test_unknown_course_is_rejected(self):
        self.assertEqual(self.submit(course="Not a real course"), 400)
        self.assertEqual(self.sheet.saved, [])

    def test_every_course_on_the_page_is_accepted(self):
        html = app.FORM.read_text(encoding="utf-8")
        listed = [course for stage in json.loads(seo.catalogue())["stages"] for course in stage["courses"]]
        guidance = re.search(r'data-intent="ask" data-course="(.*?)"', html)[1]
        self.assertEqual({*listed, guidance}, app.COURSES)

    def test_formulas_are_stored_as_text(self):
        self.assertEqual(self.submit(student_name="=1+1", question="@SUM(A1)"), 200)
        self.assertEqual(self.sheet.saved[0]["student_name"], "'=1+1")
        self.assertTrue(self.sheet.saved[0]["question"].startswith("'@SUM(A1)"))
        self.assertEqual(self.submit(student_email="=x@example.com"), 400)

    def test_follow_up_emails_need_their_own_consent(self):
        self.assertEqual(self.submit(demo_follow_up="yes"), 200)
        self.assertEqual(self.submit(), 200)
        self.assertIs(self.sheet.saved[0]["demo_follow_up"], True)
        self.assertNotIn("demo_follow_up", self.sheet.saved[1])

    def test_demo_must_be_in_the_future(self):
        now = datetime.now(app.IST)
        for days, expected in ((-1, 400), (1, 200)):
            slot = f"{now + timedelta(days=days):%Y-%m-%dT%H:%M}"
            self.assertEqual(self.submit(wants_demo=True, demo_time=slot), expected)

    def test_each_visitor_behind_render_has_their_own_limit(self):
        self.start(behind_render=True)
        for number in range(7):
            self.assertEqual(self.submit({"CF-Connecting-IP": f"203.0.113.{number}"}), 200)
        same = [self.submit({"CF-Connecting-IP": "198.51.100.1"}) for _ in range(6)]
        self.assertEqual(same, [200] * 5 + [429])

    def test_visitor_header_is_ignored_elsewhere(self):
        statuses = [self.submit({"CF-Connecting-IP": f"203.0.113.{n}"}) for n in range(6)]
        self.assertEqual(statuses[-1], 429)


class SheetInstituteTest(ServerCase):
    """One website for any institute, described in its Google Sheet."""

    PROFILE = {
        "name": "Sharma <Classes>", "headline": "Speak {{name}} well", "about": "Small batches.",
        "courses": ["Tally & GST", "Spoken English"], "phone": "98765 43210", "whatsapp": "919876543210",
        "address": "Main Road, Ranchi", "logo": "javascript:alert(1)",
    }

    def setUp(self):
        super().setUp()
        self.answer = {"ok": True, "profile": self.PROFILE}
        self.enterContext(patch.object(institute, "urlopen", self.sheet_answer))
        self.server = self.start(from_sheet=True)

    def sheet_answer(self, request, timeout):
        self.assertEqual(json.loads(request.data), {"action": "site_profile", "token": "secret"})
        return io.BytesIO(json.dumps(self.answer).encode())

    def page(self):
        status, content = self.request("GET", "/")
        return status, content.decode()

    def test_page_shows_only_this_institute(self):
        self.server.institute.load()
        status, page = self.page()
        self.assertEqual(status, 200)
        for text in ("Sharma &lt;Classes&gt;", "Speak {{name}} well", "<option>Tally &amp; GST</option>",
                     "wa.me/919876543210", "Main%20Road%2C%20Ranchi"):
            self.assertIn(text, page)
        for text in ("Apex", "apex", "Hazaribagh", "2,999", "8002471685", "@gmail.com", "javascript:", 'id="trainee-profile"'):
            self.assertNotIn(text, page)

    def test_privacy_page_names_only_this_institute(self):
        self.server.institute.load()
        status, content = self.request("GET", "/privacy")
        self.assertEqual(status, 200)
        self.assertIn("Sharma &lt;Classes&gt;", content.decode())
        self.assertNotRegex(content.decode(), r"Apex|apex|Hazaribagh|8002471685|\{\{(?!name)|/favicon")

    def test_optional_details_appear_only_when_given(self):
        self.server.institute.load()
        page = self.page()[1]
        for text in ("Who teaches you", "What students say", "Inside our classes", "refund terms?</summary>", "<dt>Fee"):
            self.assertNotIn(text, page)
        self.answer["profile"] = {
            **self.PROFILE, "hours": "9 to 5", "refund": "Before class two", "photos": ["https://x.invalid/a.jpg", "http://bad"],
            "teachers": [{"name": "Neha <b>", "about": "8 years"}], "reviews": [{"text": "Clear", "name": "Ravi"}, "junk"],
            "course_details": [{"name": "Tally & GST", "about": "Accounts", "duration": "2 months", "fee": "₹2,000"}],
        }
        self.server.institute.load()
        page = self.page()[1]
        for text in ("Neha &lt;b&gt;", "8 years", "Clear", "Ravi", "9 to 5", "Before class two", "2 months", "₹2,000",
                     'src="https://x.invalid/a.jpg"'):
            self.assertIn(text, page)
        self.assertNotIn("http://bad", page)

    def test_only_this_institutes_courses_are_accepted(self):
        self.server.institute.load()
        self.assertEqual(self.submit(course="Tally & GST"), 200)
        self.assertEqual(self.submit(course="Help me choose a course"), 200)
        self.assertEqual(self.submit(course="Computer Basics"), 400)

    def test_never_shows_another_institute_while_waiting(self):
        self.answer = {"ok": False, "error": "Fill these in"}
        with self.assertRaises(institute.ProfileError):
            self.server.institute.load()
        with patch.object(institute.Institute.current, "__defaults__", (0,)):
            status, page = self.page()
            self.assertEqual(status, 503)
            self.assertNotIn("Apex", page)
            self.assertEqual(self.submit(), 503)

    def test_failed_refresh_keeps_the_last_details(self):
        self.server.institute.load()
        self.answer = {"ok": False}
        with self.assertRaises(institute.ProfileError):
            self.server.institute.load()
        self.assertEqual(self.page()[0], 200)


class AdminTest(ServerCase):
    PASSWORD = "p" * 24
    SETTINGS = {
        "phone": "+91 80024 71685", "upi": "apex@upi", "qr": "", "payments_enabled": True,
        "flagship": {"duration": "6 weeks", "schedule": "Sundays", "fee": '₹1 "offer"'},
    }

    def setUp(self):
        self.stored = ""
        self.sheet_error = None
        self.enterContext(patch.dict(os.environ, {
            "APEX_ADMIN_USER": "owner", "APEX_ADMIN_PASSWORD": self.PASSWORD, "APEX_ADMIN_TOKEN": "t" * 32,
        }))
        self.enterContext(patch.object(apex_admin.Admin, "sheets", lambda _, body: self.answer(body)))
        super().setUp()

    def answer(self, body):
        if self.sheet_error:
            return 502, {"ok": False, "error": self.sheet_error}
        if body["action"] == "admin_save_settings":
            self.stored = body["settings"]
        return 200, {"ok": True, "settings": self.stored}

    def admin(self, action, password=PASSWORD, **body):
        login = base64.b64encode(f"owner:{password}".encode()).decode()
        status, content = self.request("POST", "/admin/api", json.dumps({"action": action, **body}),
                                       {"Authorization": f"Basic {login}", "X-Apex-Admin": "1"})
        return status, content

    def test_admin_needs_a_login(self):
        self.assertEqual(self.request("GET", "/admin")[0], 401)
        self.assertEqual(self.admin("get_settings")[0], 200)

    def test_admin_is_off_until_configured(self):
        with patch.dict(os.environ, {"APEX_ADMIN_PASSWORD": "short"}):
            self.start()
        self.assertEqual(self.request("GET", "/admin")[0], 404)
        self.assertEqual(self.request("GET", "/payment")[0], 404)

    def test_repeated_wrong_passwords_are_blocked(self):
        statuses = [self.admin("get_settings", password="wrong")[0] for _ in range(6)]
        self.assertEqual(statuses, [401] * 5 + [429])
        self.assertEqual(self.admin("get_settings")[0], 429)

    def test_settings_survive_a_restart(self):
        self.assertEqual(self.request("GET", "/payment")[0], 404)
        self.assertEqual(self.admin("save_settings", **self.SETTINGS)[0], 200)
        self.start()
        self.assertIn(b"apex@upi", self.request("GET", "/payment")[1])
        self.assertIn("₹1 &quot;offer&quot;".encode(), self.request("GET", "/")[1])

    def test_sheet_failure_never_shows_defaults_as_saved(self):
        self.sheet_error = "down"
        self.assertEqual(self.admin("get_settings")[0], 502)
        self.assertEqual(self.request("GET", "/payment")[0], 503)
        self.assertEqual(self.admin("save_settings", **self.SETTINGS)[0], 502)
        self.assertEqual(self.request("GET", "/")[0], 200)

    def test_invalid_settings_are_rejected(self):
        for change in ({"upi": "<script>"}, {"qr": "data:image/png;base64,AAAA"}, {"flagship": {}}, {"upi": ""}):
            self.assertEqual(self.admin("save_settings", **{**self.SETTINGS, **change})[0], 400, change)
        self.assertEqual(self.stored, "")


if __name__ == "__main__":
    unittest.main()
