"""The PHP website and its admin panel, on PHP's own test server."""
from http.cookiejar import CookieJar
import json
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

import build_php


@unittest.skipUnless(shutil.which("php"), "PHP is not installed")
class AdminPanelTest(unittest.TestCase):
    base = "/admin"

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name) / "site"
        build_php.build(self.root)
        config = self.root / "config.php"
        config.write_text(config.read_text().replace("'admin_password' => ''", "'admin_password' => 'first-password'"))
        with socket.socket() as free:
            free.bind(("127.0.0.1", 0))
            self.port = free.getsockname()[1]
        server = subprocess.Popen(["php", "-S", f"127.0.0.1:{self.port}", "-t", self.root], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(server.wait)
        self.addCleanup(server.terminate)
        self.open = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar())).open
        for _ in range(50):
            try:
                self.get("/check")
                break
            except URLError:
                time.sleep(0.05)

    def get(self, path):
        with self.open(f"http://127.0.0.1:{self.port}{path}") as response:
            return response.read().decode()

    def post(self, action, body):
        request = Request(f"http://127.0.0.1:{self.port}{self.base}/{action}", json.dumps(body).encode(), {"X-Admin-Key": self.key})
        try:
            with self.open(request) as response:
                return response.status, json.loads(response.read())
        except HTTPError as error:
            return error.code, json.loads(error.read())

    def sign_in(self, password="first-password"):
        self.key = re.search(r'data-key="(\w+)"', self.get("/admin"))[1]
        status, _ = self.post("login", {"user": "Admin", "password": password})
        self.key = re.search(r'data-key="(\w+)"', self.get("/admin"))[1]
        return status

    def test_a_new_institute_replaces_everything(self):
        self.assertEqual(self.sign_in("wrong"), 401)
        self.assertEqual(self.post("save", {})[0], 401)
        self.assertEqual(self.sign_in(), 200)
        site = build_php.default_site()
        site["institute"] |= {"name": "Sunrise <Coaching>", "headline": "Score better", "about": "Small batches", "city": "Ranchi", "search_title": "",
                              "phone": "+91 90000 11111", "whatsapp": "9000011111", "address": "Main Road", "logo": "", "brochure": ""}
        site["look"] |= {"brand": "#7a1f3d", "mascot": "", "share": ""}
        site["trainees"] = []
        site["courses"] = [{**site["courses"][0], "id": "", "name": "Class 10 Maths", "fee": 125000}]
        site["show"]["projects"] = False
        status, result = self.post("save", {"site": site, "version": "new"})
        self.assertEqual((status, result.get("problems")), (200, None))
        for path in ("/", "/courses", "/courses/class-10-maths", "/payment", "/privacy"):
            page = self.get(path)
            self.assertIn("Sunrise &lt;Coaching&gt;", page)
            self.assertIn("--brand:#7a1f3d", page)
            self.assertNotRegex(page, r"Apex|Hazaribagh|8002471685|\{\{|<!--[A-Z]")
        self.assertIn("₹1,25,000", self.get("/courses"))
        self.assertEqual(self.post("save", {"site": site, "version": "new"})[0], 409)

    def test_course_and_privacy_pages_share_the_header_and_footer(self):
        course = self.get("/courses/python-for-beginners")
        self.assertIn('class="button primary" href="/?course=python-for-beginners#contact">Book', course)
        for page in (course, self.get("/courses"), self.get("/privacy")):
            for link in ("/", "/courses", "/#faq", "/payment", "/privacy", "tel:+918002471685"):
                self.assertIn(f'href="{link}"', page)
        self.assertIn('href="/privacy"', self.get("/"))

    def test_a_client_copy_has_nothing_of_apex(self):
        site = self.root.parent / "client"
        build_php.build(site, client=True)
        self.assertNotRegex((site / "data" / "default.php").read_text(), r"Apex|Hazaribagh|8002471685|trainee-")
        self.assertFalse((site / "apex-logo.png").exists())
        for file in [*site.glob("*.php"), *site.glob("*.js"), *site.glob("templates/*.php")]:
            self.assertNotRegex(file.read_text(), r"Apex Skill|Hazaribagh|8002471685", file)

    def test_hosting_copies_do_not_need_render(self):
        for file in self.root.rglob("*"):
            if file.is_file():
                self.assertNotIn(b"onrender", file.read_bytes(), file)
        self.assertNotIn("keep_in_sheet", (self.root / "config.php").read_text())

    def test_the_panel_can_have_another_address(self):
        config = self.root / "config.php"
        config.write_text(config.read_text().replace("'admin_path' => 'admin'", "'admin_path' => 'office'"))
        for path in ("/admin", "/admin/save"):
            with self.assertRaises(HTTPError):
                self.get(path)
        page = self.get("/Office")
        self.assertIn('data-base="/office"', page)
        self.key = re.search(r'data-key="(\w+)"', page)[1]
        self.base = "/office"
        self.assertEqual(self.post("login", {"user": "admin", "password": "first-password"})[0], 200)
        self.assertIn('id="sections"', self.get("/office"))

    def test_own_wording_and_class_type(self):
        self.sign_in()
        site = build_php.default_site()
        site["institute"]["modes"] = "online"
        site["texts"] = {"band_title": "Come & see {{name}} <b>"}
        self.assertEqual(self.post("save", {"site": site, "version": "new"})[0], 200)
        page = self.get("/")
        self.assertIn("Come &amp; see {{name}} &lt;b&gt;", page)
        self.assertNotRegex(page, "(?i)in (the|our) classroom")
        self.assertEqual(page.count('name="learning_mode"'), 1)

    def test_every_editable_sentence_is_on_the_page(self):
        texts = re.search(r"const TEXTS = \[(.*?)\n\];", (self.root / "lib.php").read_text(), re.S)[1]
        page = self.get("/")
        for sentence in re.findall(r"\['.*?', '(.*?)'\]", texts):
            self.assertEqual(page.count(sentence), 1, sentence)

    def test_mistakes_are_named_and_nothing_is_saved(self):
        self.sign_in()
        site = build_php.default_site()
        site["courses"][0]["fee"] = 0
        site["look"]["brand"] = "#ffff00"
        site["payment"]["upi"] = "nobody"
        status, result = self.post("save", {"site": site, "version": "new"})
        self.assertEqual((status, len(result["problems"])), (400, 3))
        self.assertFalse((self.root / "data" / "site.php").exists())

    def test_a_new_password_ends_the_old_one(self):
        self.sign_in()
        self.assertEqual(self.post("password", {"old": "first-password", "new": "short"})[0], 400)
        self.assertEqual(self.post("password", {"old": "first-password", "new": "buyer-password"})[0], 200)
        self.post("logout", {})
        self.assertEqual(self.sign_in(), 401)
        self.assertEqual(self.sign_in("buyer-password"), 200)


if __name__ == "__main__":
    unittest.main()
