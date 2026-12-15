# Static app + nginx reverse proxy for the API service
FROM nginx:alpine AS runtime

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY . /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://localhost/index.html | grep -q "Bible" || exit 1

CMD ["nginx", "-g", "daemon off;"]
