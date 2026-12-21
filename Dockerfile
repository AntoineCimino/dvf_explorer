# Weekly DVF refresh (docs/weekly_sync_vps.md). Contains code and public source metadata only.
FROM python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin dvf
WORKDIR /app
COPY requirements.txt ./
RUN python -m pip install --no-cache-dir -r requirements.txt
COPY src ./src
COPY source_files.csv ./source_files.csv
# The build context may carry a private umask; the runtime user only needs read access.
RUN chmod -R a+rX /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER 10001:10001
ENTRYPOINT ["python", "-m", "src.main"]
