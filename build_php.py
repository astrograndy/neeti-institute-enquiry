"""Build the website for ordinary PHP hosting: python3 build_php.py OUTPUT_FOLDER"""
import os
from pathlib import Path
import shutil
import sys
from threading import Thread
from urllib.request import ProxyHandler, build_opener

import enquiry_server as app
import seo
import syllabus
from institute import BUILTIN, COURSE_PLANS

SOURCE = Path(__file__).parent
GUARD = "<?php http_response_code(404); exit; ?>\n"
ASSETS = ["apex-logo.png", app.BROCHURE.name, "favicon.png", "qrcode.js", "share.png", "support.webp", "support-still.webp",
          "theme.css", "theme.js", "trainee-1.webp", "trainee-2.webp"]


def build(output):
    for name in ("SITE_URL", "INSTITUTE_FROM_SHEET", "UPI_ID"):
        os.environ.pop(name, None)
    pages = output / "pages"
    pages.mkdir(parents=True)
    server = app.EnquiryServer(("127.0.0.1", 0), "", "")
    Thread(target=server.serve_forever, daemon=True).start()
    get = build_opener(ProxyHandler({})).open

    def save(name, path, upi=""):
        os.environ["UPI_ID"] = upi
        with get(f"http://127.0.0.1:{server.server_address[1]}{path}") as response:
            (pages / f"{name}.php").write_text(GUARD + response.read().decode(), encoding="utf-8")

    save("home", "/", "demo")
    save("home-without-payment", "/")
    save("payment", "/payment", "owner@placeholder")
    save("payment-demo", "/payment", "demo")
    save("courses-list", "/courses")
    save("robots", "/robots.txt")
    save("sitemap", "/sitemap.xml")
    for slug, course in seo.COURSE_SLUGS.items():
        save(f"course-{slug}", f"/courses/{slug}")
        page = syllabus.render(course, COURSE_PLANS[course][0], BUILTIN["name"], BUILTIN["logo"], '<a href="/#contact">Contact us</a>')
        (pages / f"syllabus-{slug}.php").write_text(GUARD + page, encoding="utf-8")
    server.shutdown()
    server.server_close()
    rows = "".join(f"    '{course}' => ['{slug}', '{COURSE_PLANS[course][1].strip('₹').replace(',', '')}'],\n"
                   for slug, course in seo.COURSE_SLUGS.items())
    (pages / "courses.php").write_text(f"<?php\n// Course => [short name, fee in rupees]\nreturn [\n{rows}];\n", encoding="utf-8")
    for name in ASSETS:
        shutil.copy(SOURCE / name, output)
    shutil.copy(SOURCE / "favicon.png", output / "favicon.ico")
    for name in ("index.php", "config.php", ".htaccess"):
        shutil.copy(SOURCE / "php" / name, output)


if __name__ == "__main__":
    build(Path(sys.argv[1]))
