# nfft-sim-device: BACnet/IP sim device for a LOCAL test NF only. Build from the repo root:
#   docker build -f sim-device/Dockerfile -t nfft-sim-device .
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends nodejs && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir bacpypes3==0.1.0
WORKDIR /app
COPY hooks/lib hooks/lib
COPY schema schema
COPY vendor/roles vendor/roles
COPY vendor/open-fdd vendor/open-fdd
COPY static/evidence.js static/evidence.js
COPY sim-device sim-device
ENV NFFT_SIM_STEP_S=60
ENTRYPOINT ["python", "sim-device/device.py"]
CMD ["--name", "nfft-sim-device", "--instance", "3990001"]
