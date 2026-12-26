<p align="center">
  <img src="./docs/baomi-banner.png" alt="Baomi Cluster · 苞米仪表" width="100%" />
</p>

<p align="center">
  <a href="./README.md">简体中文</a> | <b>English</b>
</p>

# Baomi Cluster (苞米仪表) — Enhanced BMW iDrive 7 Instrument Cluster & HUD Navigation Suite

> **Minimal · Safe · Practical · Performance-First · Zero External Dependencies**

Deeply customized and performance-engineered on top of [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) for **BMW iDrive 7 (HU_MGU)**. **Fully compatible with all CarPlay and Android Auto navigation maps** (Amap, Baidu Maps, Tencent Maps, Apple Maps, Google Maps, Waze, and more), Baomi Cluster brings live maps, OEM-styled lane guidance, and **30 fps HUD blind-spot live camera with BSM warning borders** natively into the BMW Live Cockpit Professional cluster and Head-Up Display.

---

## 📸 Real-Car Showcase

| HUD Blind-Spot Live Camera + BSM Warning Frame + OEM Lane Guidance |
|---|
| ![HUD Blind-Spot Camera & Lane Guidance](./docs/auracluster-hud-bsm.jpg) |

| Fullscreen Cluster Map (Turn Card / Icon Trip Strip / Transparent TPMS & Media) | Dedicated HUD Mode (Stock Speed & SLI Left · Compact Map & Guidance Right) |
|---|---|
| ![Fullscreen Cluster Map](./docs/auracluster-cluster.jpg) | ![Dedicated HUD Mode](./docs/auracluster-hud.jpg) |

---

## ✨ Key Features

- **🎥 30 fps HUD Blind-Spot Live Camera & BSM Warning Border**
  - **Turn-Signal Activated**: Engaging the left or right turn signal automatically displays the corresponding side-view blind-spot camera right in the HUD center, and hides cleanly when the turn completes.
  - **Built-in Native AVB Receiver (Zero Third-Party Dependencies)**: Streams and decodes the OEM AVB camera feed directly inside `waze-on-cluster` — no external camera daemon or extra package source required.
  - **Hardware VPP 30 fps Pipeline**: Uses Intel MSDK hardware VPP to crop and scale directly to the HUD target size with an unclocked HUD video layer — achieving a rock-solid **30.1 fps** at highway speeds with minimal CPU usage.
  - **Adaptive Shadow-Lifting Brightness**: Real-time EMA-smoothed Gamma LUT lifts dark shadows in underground garages and night driving without blowing out highlights.
  - **Live BSM Radar Integration**: Automatically illuminates a **dynamic orange warning border** around the HUD camera view whenever a vehicle is detected in your blind spot.

- **🛣️ OEM iDrive 7 Turn Card & Lane-Level Guidance**
  - **Authentic BMW Curved Lane Arrows**: Smooth circular-arc geometry (90° turn arcs, 45° tangent slight-turn arcs, 180° semicircular U-turns) matching BMW iDrive 7's native KOMBI/HUD design language.
  - **High-Contrast Two-Tone Lane Highlighting**: Recommended lanes glow in vibrant **BMW Cyan (`#38E8FF`)** while non-recommended lanes render in crisp **full-brightness White (`#FFFFFF`)** — staying 100% legible on the additive HUD even in direct daylight.
  - **Compact Vector-Icon Trip Strip**: Replaces wide text labels with crisp map-pin and destination-flag icons (`📍 839 m | ⚑ 09:24`), staying cleanly separated from BMW's stock speed and Speed Limit Info (SLI).

- **🗺️ Dual Map Modes, Auto Dash Avoidance & Transparent TPMS**
  - **Fullscreen & Standard Map Modes**: Fullscreen mode blends seamlessly into the ID7 inner-arc bezel with selectable map color themes; Standard mode preserves BMW's stock dials and BC widget with a wider 1:1 non-stretched crop and lifted trip card.
  - **Mutually Exclusive Output Modes**: Switch cleanly between **Cluster / HUD / Original** — releasing unused layers and VRAM immediately so the head unit never renders duplicate maps.
  - **Automatic Dash Layout Detection**: Reads vehicle camera and M-cluster capabilities directly from the car to apply optimal card placement automatically.
  - **OEM-Style Right-Dial BC Widget**: Cycle through Trip, **background-free transparent TPMS (tire pressure & temperature)**, and Media cover art using the steering-column BC button.

- **🚀 High-Efficiency Rendering Pipeline**
  - Dictionary-compressed `1632×608` rendering with zero-copy shared memory (SHM) deferred release keeps display upload bandwidth low and responsive.
  - Built-in CarPlay / Android Auto `30 fps` source pacing patch eliminates decode backlog and intermittent black screens.

- **🎛️ Streamlined iDrive 7 Control App**
  - Custom cat-ear gauge app icon and full-width horizontal brand banner.
  - Reorganized main screen into three clean sections (**Projection / Features / Diagnostics**) for one-click access to all frequent toggles.
  - Preserves `mgu-deploy` stock backups for safe rollback at any time.

---

## 📦 Download & Installation

Download the latest **`v2.1.8`** packages from **[GitHub Releases](https://github.com/daiyixiao/auramap-idrive/releases/tag/v2.1.8)** and install via `mgu-deploy` or the in-car App Store:

- `cluster-render@2.1.8.tgz`: GPU compositor & `1632×608` dictionary-compressed renderer (30 fps lock-step cadence + ID7 inner-arc mask + unclocked high-FPS HUD layer)
- `waze-on-cluster@2.1.8.tgz`: Video decoder, built-in AVB 30 fps VPP blind-spot camera, BSM warning overlay, OEM turn/lane/trip/transparent-TPMS service
- `robertn_waze_cluster@2.1.8.tgz`: Streamlined iDrive 7 RHMI control app (with new icon & full-width banner)

---

## 🛠 Repository Layout & Building

| Directory | Description |
|---|---|
| [`native/cluster-render`](native/cluster-render) | Cluster & HUD GPU compositor and dictionary-compressed rendering service |
| [`native/waze-on-cluster`](native/waze-on-cluster) | CarPlay / AA decoder, built-in AVB blind-spot camera, BSM border, OEM turn/lane/trip/BC cards |
| [`apps/robertn_waze_cluster`](apps/robertn_waze_cluster) | iDrive 7 RHMI frontend app (menus, icon & banner, 32-language localization) |
| [`tools`](tools) | `oap_link.js`, `build_on_linux.py`, and cross-compilation / packaging utilities |

```sh
make -C native/cluster-render test test-x86 target    # Unit tests & Docker cross-build
make -C native/waze-on-cluster test-x86 target        # Unit tests & Docker cross-build
```

---

## 📖 License (GPL-3.0)

- Licensed under the **GNU General Public License v3.0 or later ([LICENSE](./LICENSE))**. Full source code is publicly available at `https://github.com/daiyixiao/auramap-idrive` (branch `base-update-2.0.75`).
- Free to use, study, modify, and contribute via PR. Any redistribution must preserve attribution to the original author (`robertnisipeanu`) and this project, include `LICENSE`, and publish modified source code under GPL-3.0.
- *Head-unit modifications carry inherent risk. This software is provided "AS IS" — test carefully and always obey local traffic laws.*

---

## ☕ Support the Project

If Baomi Cluster improves your BMW driving experience, feel free to buy the author a coffee via WeChat below!

<img src="./wechat-coffee.jpg" width="260" alt="Buy me a coffee" />
