FROM python:3.12-slim
WORKDIR /app
COPY enquiry_server.py apex_admin.py apex_admin.html institute.py enquiry_form.html payment.html qrcode.js theme.js theme.css support.webp support-still.webp trainee-1.webp trainee-2.webp share.png favicon.png seo.py course.html privacy.html syllabus.py syllabus.txt syllabus.html apex-logo.png apex-skill-academy-course-brochure.pdf ./
ENV NEETI_HOST=0.0.0.0 PORT=8000
USER 10001:10001
EXPOSE 8000
CMD ["python", "enquiry_server.py"]
