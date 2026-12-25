# The PHP website with its admin panel, for hosting such as Render.
FROM python:3.12-slim AS build
WORKDIR /app
COPY . .
RUN python build_php.py /site --render

FROM php:8.3-apache
COPY --from=build --chown=www-data:www-data /site /var/www/html
RUN a2enmod rewrite headers \
 && sed -i 's/^Listen 80$/Listen ${PORT}/' /etc/apache2/ports.conf \
 && sed -i 's/:80>/:${PORT}>/' /etc/apache2/sites-available/000-default.conf \
 && printf 'ServerName localhost\nServerTokens Prod\n' > /etc/apache2/conf-enabled/site.conf \
 && printf 'expose_php=Off\ndisplay_errors=Off\nlog_errors=On\nupload_max_filesize=6M\npost_max_size=8M\n' > /usr/local/etc/php/conf.d/site.ini
ENV PORT=10000
EXPOSE 10000
