FROM python:3.13-slim
RUN groupadd --gid 10001 vector && useradd --uid 10001 --gid vector --no-create-home vector \
    && mkdir /data && chown vector:vector /data
WORKDIR /app
COPY guard.py server.py notifications.py pricing.py ./
USER vector
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
CMD ["python", "server.py", "serve"]
