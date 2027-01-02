<p align="center">
  <img src="./docs/baomi-banner.png" alt="苞米仪表 · Baomi Cluster" width="100%" />
</p>

<p align="center">
  <b>简体中文</b> | <a href="./README_EN.md">English</a>
</p>

# 苞米仪表 · Baomi Cluster（BMW iDrive 7 仪表 & HUD 增强套件）

> **简约 · 安全 · 实用 · 性能优先 · 零外部依赖**
>
> **⛔ 声明：本项目禁止 cockpit + 作者入内。**

本项目由 [**daiyixiao**](https://github.com/daiyixiao/auramap-idrive) 维护与深度定制开发，基于上游 [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) 架构打造，专为 **BMW iDrive 7（HU_MGU）** 适配。**全面适配 CarPlay 与 Android Auto 下的全部主流导航地图**（高德、百度、腾讯、苹果地图、Google Maps、Waze 等），将导航画面、原厂风格车道级指引、**30 fps HUD 转向盲区实时画面与盲区监测警示（BSM）**、**5AU 原厂巡航与 HUD 前车车距** 以及 **右表盘 Stock+ 四页行车电脑组件** 无缝融合到全液晶仪表与 HUD 抬头显示中。

---

## 📸 实车效果展示

| HUD 转向盲区实时画面 + BSM 警示框 + 原厂车道提醒 |
|---|
| ![HUD 转向盲区与车道提醒](./docs/auracluster-hud-bsm.jpg) |

| 仪表盘全屏地图模式（转向卡 / 图标行程卡 / 透明胎压与媒体） | HUD 专属模式（左侧原厂车速与限速 · 右侧紧凑地图与指引） |
|---|---|
| ![仪表盘全屏地图模式](./docs/auracluster-cluster.jpg) | ![HUD 专属模式](./docs/auracluster-hud.jpg) |

---

## ✨ 核心特色功能（v3.1.6）

- **🎥 HUD 盲区实时画面、5AU 盲区警示（BSM）& 前车车距**
  - **打灯即现**：拨动左/右转向灯，HUD 安全区底部自动弹出对应侧翼子板/后视镜侧视盲区实时画面（`560×116` hw-VPP 缩放），回正自动隐藏；
  - **独立低功耗守护进程 `baomi-overlayd`**：与主解码器解耦隔离，原生集成车机 AVB 摄像头视频流接收与解码，**平时 CPU `< 1%`**，打灯拉起盲区摄像头稳定 **30 fps**，零外部依赖；
  - **光学暗部自适应提亮 & 5AU 盲区金边**：夜间/地库自适应提亮暗部，侧后方来车时自动点亮两侧 HUD 金边与摄像头动态警示边框；
  - **HUD 前车车距与跟车时距徽章**：接入原生 `GapVehicleAhead` 毫米波雷达数据，在 HUD 转向卡左侧实时显示前车时距（如 `1.4s`）、距离（`m`）及相对车速，过近自动变橙/红预警；
  - **HUD 导航地图光学抠图**：开启 HUD 导航地图时，自动抠除夜间背景与远处多余蓝色 3D 建筑，仅保留清晰悬浮的道路标线、路线与标签。

- **🛣️ 原厂 ID7 风格转向卡、车道指引、5AU 左表盘 & 行程条**
  - **统一 HUD 安全带贴底排布**：自上而下依次为「转向卡 → 行程条 → 盲区/地图」，完全避让原厂车速（`0 km/h`）与限速（SLI）标识；
  - **原厂 5AU / ACC 左表盘指示**：重构全屏模式左侧辅助驾驶显示，采用原厂三辐方向盘+车道线、ACC 车尾+4 格透视距离条、`SET` 微标与纯净设定车速；
  - **高对比度放大箭头 & 纯白道路名**：加粗放大转向箭头与车道引导箭头，HUD 道路名保持纯白高对比度，强光与夜晚都清晰；
  - **地图就绪门控**：手机地图画面未就绪时不弹出自绘卡片与右侧组件，导航结束快速收起。

- **📊 右表盘 Stock+ 四页行车电脑组件（行程 / 胎压 / 媒体 / 能耗）**
  - **无边框径向氛围光 & 驾驶模式联动主题**：随 Comfort / Eco Pro / Sport 自动切换宝马红/蓝主题光晕，短按方向盘 BC 键循环切换 4 页并带圆点指示胶囊；
  - **1:1 俯视车身胎压 & 三列底栏**：内置 3×3 超采样车身图与四轮胎压/胎温；针对 **纯电（BEV）/ 插混（PHEV）/ 燃油（ICE）** 精准识别，纯电车型自动屏蔽占位油温/水温并显示 `12V / 电量 / 电温`；
  - **原厂非对称回旋镖能耗表**：`0 ~ 60 kWh/100km`（纯电）/ `0 ~ 20 L/100km`（燃油）刻度，支持 `15 FPS` 平滑阻尼动画、零下动能回收槽、矢量 `Ø` 平均能耗指针及 `0.5%` 精准高压电量（HV SOC）。

- **🗺️ 仪表盘全屏 / 标准双模式 + 永久深色锁定**
  - **一键单选切换**：「开启全屏仪表」单选框在全屏模式（`1632×720` 内弧贴合）与标准模式（原厂双表盘 + 卡片）间自由切换；
  - **永久深色模式锁定**：通过 CarPlay `cp-view` 补丁固定深色地图视觉，避免随车灯频繁切换刺眼；
  - **独立 HUD 设置 & 主开关联动**：自动识别车辆是否配备 HUD；提供「转向时 HUD 显示盲区视角」「HUD 保持在原厂弹窗之上」「HUD 显示导航地图（不推荐）」。关闭「开启苞米仪表」主开关后，HUD 地图、卡片、盲区与选项同步关闭/置灰。

- **🚀 极低功耗与零限流渲染（实车实测）**
  - `picture_fps = 15` / `target_fps = 15` 智能帧节奏 + `same_picture()` 行提示快路径 + `always_packed = 1` 4×4 字典压缩；
  - 实车 2 分钟对比采样（全屏 `1632×720`）：
    - **`waze-on-cluster` CPU**：`10–18%` → **`2–4%`**（下降 ~75–80%）；
    - **系统 `load average`**：`23.8–26.6` → **`15.7–22.2`**；
    - **`budget holds`（上传限流）**：`6–14 次/分` → **`0 次/分`**；
    - **包等待延迟**：`9.9–10.3 ms` → **`4.2–5.9 ms`**。

- **🎛️ 极简重构的车机端「苞米仪表」应用**
  - 全新定制猫耳表盘应用图标与横屏拉满品牌 Banner；
  - 主页精简为 **「投屏设置 / HUD 设置 / 系统状态」** 三大清晰分区，内置手动「应用补丁」入口与日志导出；
  - 完整保留 `mgu-deploy` 原厂 `stock` 备份与恢复机制，升级回滚安全无忧。

---

## 📦 下载与安装（v3.1.6）

前往本仓库 **[Releases (`v3.1.6`)](https://github.com/daiyixiao/auramap-idrive/releases/tag/v3.1.6)** 下载以下三个组件包，或直接在车机应用商店添加源 `daiyixiao/auramap-idrive` 安装/更新：

- `cluster-render@3.1.6.tgz`：仪表盘与 HUD 的 GPU 合成与字典压缩渲染核心（ID7 全屏内弧轮廓 + 低延迟共享上传预算）
- `waze-on-cluster@3.1.6.tgz`：低功耗视频解码（`2–4%` CPU）、独立 `baomi-overlayd` 守护进程、内置 AVB 30 fps 盲区摄像头（`r=16` SDF 圆角 + 圆角 BSM 警示框）、1:1 外后视镜盲区同步（原厂风格琥珀色三角警示灯）、AR 实景动态导航（与 HUD 地图自动避让）、HUD 前车车距、Stock+ 四页 BC 组件
- `robertn_waze_cluster@3.1.6.tgz`：车机端「苞米仪表」极简中文控制前端（主开关联动、独立 AR 实景开关、HUD 导航时显示地图、全屏仪表单选、手动应用补丁）

> [!TIP]
> 若此前安装过旧版 `2.2.0`、`2.9.x` 或 `3.1.x` 版本，请在车机商店刷新来源后直接升级至 **`v3.1.6`**（若遇依赖冲突，先卸载旧版同名组件再重装即可）。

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

## 🙏 致谢与项目署名

本项目由 **daiyixiao** 持续研发与维护，并参考/使用了以下优秀开源项目与组件：

- **[`daiyixiao/auramap-idrive`](https://github.com/daiyixiao/auramap-idrive)（作者 `daiyixiao`）**：苞米仪表（Baomi Cluster）主体维护、HUD 30 fps AVB 盲区摄像头与 5AU BSM 警示、HUD 光学抠图、原厂 5AU/ACC 指示、纯电/插混精准识别、低功耗 `15 fps` 渲染优化及全部定制功能。
- **[`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps)（`robertnisipeanu`）**：上游核心基础框架（`cluster-render`、`waze-on-cluster`、`mgu-deploy` 部署工具链及 `robertn_waze_cluster` 控制框架）。
- **[`chyiz/idrive7-cluster-plus`](https://github.com/chyiz/idrive7-cluster-plus)（`chyiz`）**：右表盘 Stock+ BC 组件视觉设计（108×216 超采样车身胎压图、驾驶模式氛围主题、圆点分页胶囊、非对称回旋镖能耗表）及 HUD 前车车距徽章交互设计。
- **`mlurker/bmw-idrive7-apps`（`mlurker`）**：参考其 `mlurker-hud-signals` 实现，用于 `InternalTasu` `UDS 22 D347` 物理外后视镜盲区灯 1:1 同步与 HUD 信号视觉设计。
- **`JustAnotherPU`**：`pmg_schema.js`（车机 `someip-interfaces.json` 紧凑 schema 转换器，用于实时订阅车机总线与驾驶辅助信号）。

---

## 📖 分发与免责说明

- 本仓库（`daiyixiao/auramap-idrive`）仅用于发布打包后的 **Releases** 与车机商店源（`catalog`），不再公开源代码。
- 上游基础框架遵循 **GNU General Public License v3.0 or later ([LICENSE](./LICENSE))**；继续保留原作者（`robertnisipeanu`）及相关参考项目（`chyiz/idrive7-cluster-plus`、`mlurker/bmw-idrive7-apps`、`JustAnotherPU`）的署名。
- *车机改装存在一定风险，软件按“现状（AS IS）”提供，请结合自身车况测试并在遵守交通法规的前提下使用。*

---

## ☕ 请作者喝杯咖啡

如果这个项目让你的宝马车机体验更好了，欢迎扫描下方微信赞赏码请我喝杯咖啡，感谢支持持续优化！

<img src="./wechat-coffee.jpg" width="260" alt="请作者喝杯咖啡" />
