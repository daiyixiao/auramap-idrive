<p align="center">
  <img src="./docs/baomi-banner.png" alt="苞米仪表 · Baomi Cluster" width="100%" />
</p>

<p align="center">
  <b>简体中文</b> | <a href="./README_EN.md">English</a>
</p>

# 苞米仪表 · Baomi Cluster（BMW iDrive 7 仪表 & HUD 增强套件）

> **简约 · 安全 · 实用 · 性能优先 · 零外部依赖**

本项目基于上游 [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) 深度定制与性能升级，专为 **BMW iDrive 7（HU_MGU）** 打造。**全面适配 CarPlay 与 Android Auto 下的全部主流导航地图**（高德、百度、腾讯、苹果地图、Google Maps、Waze 等），将导航画面、原厂风格车道级指引、**30 fps HUD 转向盲区实时画面与盲区监测警示（BSM）** 无缝融合到全液晶仪表与 HUD 抬头显示中。

---

## 📸 实车效果展示

| HUD 转向盲区实时画面 + BSM 警示框 + 原厂车道提醒 |
|---|
| ![HUD 转向盲区与车道提醒](./docs/auracluster-hud-bsm.jpg) |

| 仪表盘全屏地图模式（转向卡 / 图标行程卡 / 透明胎压与媒体） | HUD 专属模式（左侧原厂车速与限速 · 右侧紧凑地图与指引） |
|---|---|
| ![仪表盘全屏地图模式](./docs/auracluster-cluster.jpg) | ![HUD 专属模式](./docs/auracluster-hud.jpg) |

---

## ✨ 核心特色功能

- **🎥 HUD 盲区实时画面 & 盲区监测警示（BSM）**
  - **打灯即现**：拨动左/右转向灯，HUD 中央区域自动弹出对应侧翼子板/后视镜侧视盲区实时画面，回正自动隐藏；
  - **内置 AVB 接收引擎，零外部依赖**：原生集成车机 AVB 摄像头视频流接收与解码，无需安装任何第三方摄像头服务或额外软件源；
  - **硬件 VPP 30 fps 丝滑管线**：采用 Intel MSDK 硬件 VPP 直接裁剪缩放至 HUD 最佳分辨率并取消多余帧时钟锁频，实车高速行驶稳定 **30.1 fps**，CPU 占用极低；
  - **光学暗部自适应提亮**：内置帧亮度自适应 Gamma LUT，夜间及地库环境下自动提亮暗部细节、抑制高光过曝；
  - **BSM 盲区雷达联动**：侧后方有来车风险时，HUD 实时画面边缘自动亮起**动态橙色警示边框**，视线无需离开前方道路。

- **🛣️ 原厂 ID7 风格转向卡 & 车道级提醒**
  - **宝马原厂圆弧车道图标**：采用平滑圆弧弯折几何（左右转 90° 圆弧、斜向 45° 切线圆弧、掉头 180° 半圆弧），与宝马原厂 ID7 视觉语言高度统一；
  - **高对比度双色车道区分**：推荐行驶车道以高亮**宝马青色（`#38E8FF`）**标出，非推荐车道采用**纯白色满亮度（`#FFFFFF`）**显示，在白天强光下的 HUD 投影中同样一目了然；
  - **图标化精简行程卡**：用矢量定位/终点旗图标替代冗长文字（如 `📍 839 m | ⚑ 09:24`），在仪表与 HUD 上都更清爽紧凑，彻底避让原厂车速与限速（SLI）标识。

- **🗺️ 仪表盘全屏 / 标准双模式 + 智能避让 + 透明胎压**
  - **全屏地图 & 标准地图自由切换**：全屏模式完美贴合 ID7 仪表盘内弧轮廓，支持暗黑/白天等多种地图配色；标准模式保留原厂双表盘与小组件，采用 1:1 宽视野无拉伸裁剪并抬高行程卡避免底部遮挡；
  - **三模式互斥省资源**：支持「**仪表盘 / HUD / 原厂**」三种投屏模式，切换即释放另一端图层与显存，绝不重复渲染占用车机算力；
  - **自动识别仪表盘避让**：自动检测实车摄像头及 M 仪表配置并应用最佳卡片位置，告别手动调整；
  - **原厂风格右表盘 BC 组件**：支持方向盘 BC 键一键循环切换行程、**无背景透明胎压与胎温**、媒体封面卡片。

- **🚀 帧率与流畅度深度优化**
  - `1632×608` 全屏字典压缩渲染 + 零拷贝共享内存（SHM）延迟释放，显著降低 GPU 传输带宽；
  - 集成 CarPlay / Android Auto 源端 `30 fps` 限帧补丁，杜绝解码积压与间歇性黑屏。

- **🎛️ 极简重构的车机端「苞米仪表」应用**
  - 全新定制猫耳表盘应用图标与横屏拉满品牌 Banner；
  - 主页精简为 **「投屏设置 / 功能设置 / 诊断」** 三大清晰分区，高频开关（投屏模式、地图模式、HUD 盲区视角、覆盖原厂弹窗、隐藏原厂导航指引）一步直达；
  - 完整保留 `mgu-deploy` 原厂 `stock` 备份与恢复机制，升级回滚安全无忧。

---

## 📦 下载与安装

前往本仓库 **[Releases (`v2.1.8`)](https://github.com/daiyixiao/auramap-idrive/releases/tag/v2.1.8)** 下载以下三个组件包，通过 `mgu-deploy` 或车机商店安装：

- `cluster-render@2.1.8.tgz`：仪表盘与 HUD 的 GPU 合成与 `1632×608` 字典压缩渲染核心（30 fps 零拍频对齐 + ID7 全屏内弧轮廓 + 无锁高帧 HUD 图层）
- `waze-on-cluster@2.1.8.tgz`：视频解码、内置 AVB 盲区摄像头 30 fps VPP 管线、BSM 警示框、原厂车道/转向/行程/透明胎压卡片服务
- `robertn_waze_cluster@2.1.8.tgz`：车机端「苞米仪表」极简中文控制前端（含新图标与全宽 Banner）

---

## 🛠 源码结构与编译

| 目录 | 说明 |
|---|---|
| [`native/cluster-render`](native/cluster-render) | 仪表盘与 HUD 的 GPU 合成器及字典压缩渲染服务 |
| [`native/waze-on-cluster`](native/waze-on-cluster) | CarPlay / AA 解码、内置 AVB 盲区摄像头、BSM 警示、原厂转向/车道/行程/BC 卡片服务 |
| [`apps/robertn_waze_cluster`](apps/robertn_waze_cluster) | iDrive 7 RHMI 应用前端（「苞米仪表」菜单、图标与 Banner、多语言本地化） |
| [`tools`](tools) | `oap_link.js`、`build_on_linux.py` 等打包与跨平台构建脚本 |

```sh
make -C native/cluster-render test test-x86 target    # 单元测试与 Docker 交叉编译
make -C native/waze-on-cluster test-x86 target        # 单元测试与 Docker 交叉编译
```

---

## 📖 开源说明（GPL-3.0）

- 本项目遵循 **GNU General Public License v3.0 or later ([LICENSE](./LICENSE))** 开源协议，完整源码公开于 `https://github.com/daiyixiao/auramap-idrive`（分支 `base-update-2.0.75`）。
- 欢迎免费使用、研究、二次开发和提交 PR；再分发时请保留原作者（`robertnisipeanu`）与本项目的署名及 `LICENSE` 文件，并同步公开修改源码，切勿闭源倒卖。
- *车机改装存在一定风险，软件按“现状（AS IS）”提供，请结合自身车况测试并在遵守交通法规的前提下使用。*

---

## ☕ 请作者喝杯咖啡

如果这个项目让你的宝马车机体验更好了，欢迎扫描下方微信赞赏码请我喝杯咖啡，感谢支持持续优化！

<img src="./wechat-coffee.jpg" width="260" alt="请作者喝杯咖啡" />
