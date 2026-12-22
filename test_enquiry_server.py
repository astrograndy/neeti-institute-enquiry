"""Run with: python -m unittest"""

from datetime import datetime, timedelta
from http.client import HTTPConnection
import json
import re
from threading import Thread
import unittest
from unittest.mock import patch

import enquiry_server as app

VALID = {
    "student_name": "Test Student", "mobile": "9876543210", "course": "Spoken English",
    "question": "", "learning_mode": "Offline Classroom", "request_id": "test-1",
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


class ServerTest(unittest.TestCase):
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

    def test_valid_enquiry_is_saved(self):
        self.assertEqual(self.submit(), 200)
        self.assertEqual(self.sheet.saved[0]["mobile"], "9876543210")

    def test_tracking_parameters_do_not_break_links(self):
        for path in ("/?utm_source=whatsapp", "/?fbclid=1", "/healthz?x=1"):
            self.assertEqual(self.request("GET", path)[0], 200, path)
        self.assertEqual(self.request("GET", "/enquiry_server.py")[0], 404)

    def test_head_sends_headers_only(self):
        self.assertEqual(self.request("HEAD", "/"), (200, b""))

    def test_deeply_nested_json_is_rejected(self):
        self.assertEqual(self.request("POST", "/enquiries", "[" * 11000)[0], 400)

    def test_unknown_course_is_rejected(self):
        self.assertEqual(self.submit(course="Not a real course"), 400)
        self.assertEqual(self.sheet.saved, [])

    def test_every_course_on_the_page_is_accepted(self):
        html = app.FORM.read_text(encoding="utf-8")
        select = re.search(r'<select id="course".*?</select>', html, re.S)[0]
        basic = re.findall(r"<option>(.*?)</option>", select)
        groups = re.search(r"const courseGroups = \[(.*?)\n\];", html, re.S)[1]
        guidance = re.search(r"const guidanceOption = '(.*?)'", html)[1]
        self.assertEqual({*basic, *re.findall(r"'(.*?)'", groups), guidance}, app.COURSES)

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


if __name__ == "__main__":
    unittest.main()
