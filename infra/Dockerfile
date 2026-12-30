FROM frappe/erpnext:v16.64.0@sha256:12344f66d69c50183c6873a2cd0a20f0377b9e3945fde724e958a3ee43cb0fde
USER root
COPY infra/realtime_origin.conf /etc/nginx/conf.d/realtime_origin.conf
RUN sed -i 's@proxy_set_header Origin .*;@proxy_set_header Origin $realtime_origin;@' /templates/nginx/frappe.conf.template
COPY infra/patch_realtime.py /tmp/patch_realtime.py
RUN python /tmp/patch_realtime.py \
    && ln -s /home/frappe/frappe-bench/assets sites/assets
# Promotion reuses the sites volume without rerunning the configurator.
# Frappe's Node services read bench defaults before the site's overrides.
RUN test ! -e config.json \
    && echo '{"webserver_host":"backend","webserver_port":8000}' > config.json \
    && BACKEND=backend:8000 node /usr/local/lib/check-backend.js --realtime
COPY infra/patch_banking.py /tmp/patch_banking.py
RUN python /tmp/patch_banking.py
COPY infra/patch_trend_translations.py /tmp/patch_trend_translations.py
RUN python /tmp/patch_trend_translations.py
COPY infra/patch_desk_translations.py /tmp/patch_desk_translations.py
RUN python /tmp/patch_desk_translations.py
COPY infra/patch_update_notifications.py /tmp/patch_update_notifications.py
RUN python /tmp/patch_update_notifications.py
COPY --chown=frappe:frappe apps/warehouse_core /home/frappe/frappe-bench/apps/warehouse_core
COPY infra/patch_studio_translations.py /tmp/patch_studio_translations.py
RUN python /tmp/patch_studio_translations.py \
    && cd apps/frappe/studio/frontend \
    && node node_modules/vite/bin/vite.js build
RUN cd apps/frappe/flow && node build-islands.mjs --production
# Frappe Flow checks stale daemon PIDs when the container restarts.
RUN apt-get update && apt-get install -y --no-install-recommends procps && rm -rf /var/lib/apt/lists/*
USER frappe
RUN mkdir -m 700 flow-server
# The pinned Frappe image requires the vulnerable versions. Refresh its editable
# metadata and let the app and photo tools select the actual package versions.
COPY infra/pillow-requirements.txt /tmp/pillow-requirements.txt
# Keep a compatible wheel between app builds when the nightly index is unavailable.
RUN --mount=type=cache,id=vector-erp-pillow,target=/tmp/pillow-wheels,uid=1000 \
    sed -i 's/"pypdf==6.21.4"/"pypdf>=7.2.0,<8"/; s/"Pillow~=13.0.0"/"Pillow>=13.1.0.dev0,<13.2"/' apps/frappe/pyproject.toml \
    && env/bin/pip install --no-deps -e apps/frappe \
    && env/bin/pip download --only-binary=pillow --find-links=/tmp/pillow-wheels --dest=/tmp/pillow-wheels -r /tmp/pillow-requirements.txt \
    && env/bin/pip install --only-binary=pillow --find-links=/tmp/pillow-wheels -r /tmp/pillow-requirements.txt -e apps/warehouse_core \
    && env/bin/python -m pip check
COPY infra/patch_pdf_merge.py /tmp/patch_pdf_merge.py
RUN env/bin/python /tmp/patch_pdf_merge.py
COPY infra/patch_session_metadata.py /tmp/patch_session_metadata.py
RUN env/bin/python /tmp/patch_session_metadata.py
COPY infra/patch_quantity_display.py /tmp/patch_quantity_display.py
RUN env/bin/python /tmp/patch_quantity_display.py
COPY infra/patch_money_words.py /tmp/patch_money_words.py
RUN env/bin/python /tmp/patch_money_words.py
# The base image points sites/assets outside the shared sites volume. Include
# the app asset link in every service image, including the Nginx frontend.
RUN ln -s /home/frappe/frappe-bench/apps/warehouse_core/warehouse_core/public /home/frappe/frappe-bench/assets/warehouse_core
# Desk lists zone keys and resolves saved legacy names through links.
RUN printf '%s\n' 'data["zones"]["Europe/Kyiv"] = data["zones"].pop("Europe/Kiev")' \
        'data["links"]["Europe/Kiev"] = "Europe/Kyiv"' >> apps/frappe/frappe/utils/momentjs.py \
    && sed -i '/^ *"Europe\/Kiev",$/d' apps/frappe/frappe/geo/country_info.json \
    && env/bin/python -c 'from frappe.utils.momentjs import get_all_timezones; zones = get_all_timezones(); assert "Europe/Kiev" not in zones and "Europe/Kyiv" in zones'
ARG VECTOR_ERP_RELEASE
ENV VECTOR_ERP_RELEASE=${VECTOR_ERP_RELEASE}
