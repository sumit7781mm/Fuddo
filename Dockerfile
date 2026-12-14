FROM node:24-alpine
WORKDIR /app
COPY . .
ENV DB_FILE=/data/tiffingo.db
RUN mkdir /data
EXPOSE 3000
CMD ["node","server.js"]
