FROM node:22-alpine
WORKDIR /app
COPY . .
ENV PORT=8080
# 문의 데이터는 볼륨으로 유지하는 것을 권장: -v greenstone_data:/app/_data
EXPOSE 8080
CMD ["node", "server.js"]
