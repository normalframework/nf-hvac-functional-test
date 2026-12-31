"""Draw the Lesson 10 split-host bench schematic as SVG.

  python make_bench_diagram.py      # writes images/bench_architecture.svg
"""
from __future__ import annotations

from pathlib import Path
from xml.sax.saxutils import escape

OUT = Path(__file__).resolve().parent / "images" / "bench_architecture.svg"
W, H = 1280, 760
FONT = "font-family='Segoe UI, Helvetica, Arial, sans-serif'"


def box(x, y, w, h, title, lines, fill, stroke):
    out = [f"<rect x='{x}' y='{y}' width='{w}' height='{h}' rx='12' fill='{fill}' stroke='{stroke}' stroke-width='2.5'/>",
           f"<text x='{x + w / 2}' y='{y + 30}' text-anchor='middle' font-size='19' font-weight='700' fill='#0f172a' {FONT}>{escape(title)}</text>"]
    for i, line in enumerate(lines):
        out.append(f"<text x='{x + w / 2}' y='{y + 58 + i * 22}' text-anchor='middle' font-size='14.5' fill='#1e293b' {FONT}>{escape(line)}</text>")
    return "\n".join(out)


def arrow(x1, y1, x2, y2, color="#334155", dash=""):
    d = f" stroke-dasharray='{dash}'" if dash else ""
    return (f"<line x1='{x1}' y1='{y1}' x2='{x2}' y2='{y2}' stroke='{color}' stroke-width='2.5'{d} "
            f"marker-start='url(#arrow)' marker-end='url(#arrow)'/>")


def label(x, y, lines, color="#0f172a", size=14, anchor="middle", weight="600"):
    return "\n".join(
        f"<text x='{x}' y='{y + i * (size + 4)}' text-anchor='{anchor}' font-size='{size}' font-weight='{weight}' fill='{color}' {FONT}>{escape(t)}</text>"
        for i, t in enumerate(lines))


def build() -> str:
    parts = [
        f"<svg xmlns='http://www.w3.org/2000/svg' width='{W}' height='{H}' viewBox='0 0 {W} {H}'>",
        "<defs><marker id='arrow' viewBox='0 0 10 10' refX='9' refY='5' markerWidth='8' markerHeight='8' orient='auto-start-reverse'>"
        "<path d='M 0 0 L 10 5 L 0 10 z' fill='#334155'/></marker></defs>",
        f"<rect width='{W}' height='{H}' fill='#ffffff'/>",
        label(W / 2, 40, ["Lesson 10 bench: Windows BOPTEST  -  LAN  -  Edge gateway / NF  -  BACnet  -  JCI FEC"], size=22, weight="700"),
        # Windows workstation
        box(40, 90, 380, 300, "Windows workstation", [
            "Docker Desktop or WSL2, linux/amd64",
            "IBPSA BOPTEST 0.9.0 containers:",
            "web (REST API, port 5000)",
            "worker (PyFMI + compiled FMU)",
            "redis (job queue) + minio (object store)",
            "",
            "Model: bestest_hydronic_heat_pump",
            "IDEAS Modelica house + air-source",
            "heat pump + radiant floor (Brussels)",
        ], "#eff6ff", "#2563eb"),
        # firewall boundary
        "<rect x='445' y='80' width='200' height='600' rx='10' fill='#fff7ed' stroke='#ea580c' stroke-width='2' stroke-dasharray='8 6'/>",
        label(545, 110, ["LAN boundary"], color="#9a3412", size=16),
        label(545, 136, ["Windows Firewall"], color="#9a3412", size=16),
        # edge gateway
        box(670, 90, 360, 330, "Edge gateway - Pi (1 GB RAM)", [
            "Normal Framework",
            "serves the browser twin",
            "/api/v1/apps/static/boptest-twin/",
            "boptest-twin hook calls BOPTEST REST",
            "and writes NF virtual points bop_*",
            "FPT script checks PASS/FAIL via NF API",
            "NF BACnet client / server",
            "",
            "Too little RAM for BOPTEST Docker + NF",
        ], "#f0fdf4", "#16a34a"),
        # FEC
        box(1085, 170, 175, 170, "JCI FEC", [
            "Physical field",
            "controller on",
            "the test bench",
            "BACnet/IP device",
        ], "#faf5ff", "#9333ea"),
        # Browser
        box(670, 500, 360, 150, "Engineer's browser", [
            "Opens the browser twin from NF",
            "http://<edge-host>:8090/api/v1/apps/",
            "static/boptest-twin/index.html",
            "Reads bop_* points through the NF API",
        ], "#f8fafc", "#475569"),
    ]
    # arrows windows <-> edge gateway across firewall
    parts.append(arrow(420, 240, 670, 240))
    parts.append(label(545, 170, ["HTTP REST, TCP 5000", "inbound rule scoped", "to the LAN subnet"], color="#9a3412", size=13.5))
    parts.append(label(545, 270, ["POST /advance", "PUT /initialize", "PUT /scenario", "GET /measurements", "GET /kpi", "PUT /stop"], size=13, weight="500"))
    # edge gateway <-> FEC
    parts.append(arrow(1030, 255, 1085, 255))
    parts.append(label(1057, 222, ["BACnet"], size=11.5))
    parts.append(label(1057, 280, ["UDP 47808"], size=11, weight="500"))
    # browser -> edge gateway
    parts.append(arrow(850, 420, 850, 500))
    parts.append(label(866, 455, ["HTTP 8090: static UI + /api/v1 points, hooks"], size=13.5, anchor="start"))
    parts.append(label(40, 720, ["BOPTEST is the virtual building. The JCI FEC is real hardware on the bench; once armed, the page lets the CDL call command two relays on it.",
                                 "Optional: the boptest-sdk BACnet bridge can also expose a BOPTEST test case as a BACnet/IP device."], size=14, anchor="start", weight="500"))
    parts.append("</svg>")
    return "\n".join(parts)


def main() -> None:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(build(), encoding="utf-8")
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
