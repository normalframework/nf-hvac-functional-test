# nfft-sim-device: BACnet/IP sim device for a LOCAL test NF only. Build from the repo root:
#   docker build -f sim-device/Dockerfile -t nfft-sim-device .
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends nodejs npm && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir bacpypes3==0.1.0
WORKDIR /app
# Runtime dependencies of hooks/lib (ajv for the co-sim binding schema); dev tools are not installed.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY hooks/lib hooks/lib
COPY schema schema
COPY vendor/roles vendor/roles
COPY vendor/open-fdd vendor/open-fdd
COPY sim-device sim-device
# NFFT_SIM_ENGINE=js runs the JS teaching plant (not EnergyPlus). NFFT_SIM_ENGINE=cosim with NFFT_COSIM_URL steps a
# co-sim service instead (sim-device/eplus/cosim_server.py runs live EnergyPlus; see sim-device/eplus/README.md).
# NFFT_SIM_ENGINE=boptest with NFFT_BOPTEST_URL steps a local BOPTEST 0.9 bench (engine code 4).
# NFFT_SIM_SPEED: 1 (real time), 10 or 20 times faster; each step is still one plant step.
ENV NFFT_SIM_STEP_S=60 NFFT_SIM_SPEED=1 NFFT_SIM_ENGINE=js NFFT_COSIM_STATE=/tmp/nfft-cosim-session.json NFFT_BOPTEST_STATE=/tmp/nfft-boptest-session.json
ENTRYPOINT ["python", "sim-device/device.py"]
CMD ["--name", "nfft-sim-device", "--instance", "3990001"]
