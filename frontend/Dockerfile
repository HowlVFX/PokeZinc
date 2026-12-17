# PixelDex frontend: nginx serves the page and forwards /api/* to the backend.
FROM nginx:1.27-alpine

# >>> Change BACKEND_URL to your Debian VM's address before pushing. <<<
# On EC2 this is the VM's Tailscale IP, e.g. http://100.101.102.103:3000
# Use an IP address (not a hostname) and no trailing slash.
# 127.0.0.1 only works when backend and frontend run on the same machine.
ENV BACKEND_URL=http://100.106.58.119:3000 \
    PORT=80

COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY 15-backend-url.envsh /docker-entrypoint.d/15-backend-url.envsh
COPY public/ /usr/share/nginx/html/
RUN chmod +x /docker-entrypoint.d/15-backend-url.envsh
