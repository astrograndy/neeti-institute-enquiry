"""The weekly syllabus of each Apex course, read from syllabus.txt."""
from hashlib import sha256
from hmac import compare_digest, new
from html import escape
from pathlib import Path
import re

FILE = Path(__file__).with_name("syllabus.txt")
PAGE = FILE.with_name("syllabus.html")


def read():
    """Return {course: {"goal", "tools", "project", "weeks": [(topic, practice), ...]}}."""
    courses = {}
    for block in FILE.read_text(encoding="utf-8").split("\n\n"):
        name, goal, tools, *weeks, project = block.strip().split("\n")
        courses[name.removeprefix("# ")] = {
            "goal": goal.removeprefix("> "), "tools": tools.removeprefix("tools: "),
            "project": project.removeprefix("project: "),
            "weeks": [tuple(week.removeprefix("- ").split(" | ")) for week in weeks],
        }
    return courses


SYLLABUS = read()


def slug(course):
    return re.sub(r"[^a-z0-9]+", "-", course.lower()).strip("-")


def key(secret, course):
    """A code for the link, so that a syllabus opens only from a link this website gave out."""
    return new(secret.encode(), f"syllabus:{slug(course)}".encode(), sha256).hexdigest()[:24]


def link(secret, course):
    return f"/syllabus?course={slug(course)}&key={key(secret, course)}" if course in SYLLABUS else ""


def find(secret, course_slug, given):
    course = next((name for name in SYLLABUS if slug(name) == course_slug), None)
    return course if course and compare_digest(given.encode(), key(secret, course).encode()) else None


def render(course, duration, name, logo, contact):
    plan = SYLLABUS[course]
    weeks = "".join(f"<li><h3>{escape(topic)}</h3><p>{escape(practice)}</p></li>" for topic, practice in plan["weeks"])
    values = {
        "name": escape(name), "logo": f'<img src="{escape(logo)}" alt="">' if logo else "", "course": escape(course),
        "goal": escape(plan["goal"]), "duration": escape(duration), "tools": escape(plan["tools"]),
        "project": escape(plan["project"]), "weeks": weeks, "contact": contact,
    }
    return re.sub(r"\{\{(\w+)\}\}", lambda match: values[match[1]], PAGE.read_text(encoding="utf-8"))
