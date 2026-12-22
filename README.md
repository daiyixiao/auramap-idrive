# 苞米仪表（BMW iDrive 7 仪表 & HUD 地图投屏增强版）

> **安全第一 · 性能优先 · 拒绝重复占用资源**

本项目基于上游 [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) 深度定制与性能升级，专为 **BMW iDrive 7（MGU）** 打造，将手机 CarPlay（高德/百度/苹果地图/Waze）与 Android Auto 导航画面及指引卡片流畅投射到全液晶仪表与 HUD 抬头显示。

---

## 📸 实车效果展示

| 仪表盘全屏地图模式（含转向卡 / 行程卡 / 右表盘媒体） | HUD 专属模式（左侧原厂车速与辅助驾驶 · 右侧居中地图与指引） |
|---|---|
| ![仪表盘全屏地图模式](./docs/auracluster-cluster.jpg) | ![HUD 专属模式](./docs/auracluster-hud.jpg) |

---

## ✨ 核心亮点

- **🚀 帧率与流畅度大跃升**
  - 引入并泛化 **字典压缩渲染** 至 `1632x608` 全屏分辨率，配合零拷贝共享内存（SHM）延迟释放，大幅降低 GPU 与传输开销；
  - 集成 CarPlay / Android Auto **源端 `30 fps` 限帧补丁**，从源头减少无效编码与解码积压；
  - 实车严控传输带宽上限（`5200 KB/s` 以内），告别卡顿与间歇性黑屏，仪表盘与 HUD 都能丝滑跟手。

- **🧠 不重复占用车机资源**
  - 采用 **「地图模式 / HUD 模式」二选一互斥设计**，切换即释放另一端图层与显存，绝不同时在仪表和 HUD 重复渲染两套地图画面，省电、低发热、不拖慢主机。

- **🛡️ 安全优先，原厂体验零妥协**
  - **HUD 模式**：左侧完整留白给原厂车速、限速（SLI）和辅助驾驶（ADAS）提示，右侧紧凑排布「无底板转向卡 + 居中道路小地图 + 行程卡」，不挡视线；
  - **地图模式**：仪表盘全屏内弧自然融合 + 放大优化的转向/车道卡片，HUD 右侧仅保留清爽的无底板转向与行程提示；
  - 保留 `mgu-deploy` 原厂 `stock` 备份与恢复路径，折腾更安心。

---

## 📦 下载与安装

前往本仓库 **[Releases (`v2.1.1`)](https://github.com/daiyixiao/auramap-idrive/releases/tag/v2.1.1)** 下载以下三个组件包，通过 `mgu-deploy` 或商店安装：

- `cluster-render@2.1.1.tgz`：GPU 合成与 `1632x608` 字典压缩渲染核心（含 ID7 全屏内弧轮廓）
- `waze-on-cluster@2.1.1.tgz`：解码、几何裁剪、`30 fps` 补丁、多布局/暗黑模式、转向/行程/BC 卡片服务
- `robertn_waze_cluster@2.1.1.src.tgz`：车机端「苞米仪表」双模式中文菜单与控制前端

---

## 🛠 源码结构与编译

| 目录 | 说明 |
|---|---|
| [`native/cluster-render`](native/cluster-render) | 仪表盘与 HUD 的 GPU 合成器及字典压缩渲染服务 |
| [`native/waze-on-cluster`](native/waze-on-cluster) | CarPlay / AA 视频解码、视角裁剪、转向/行程/BC 卡片与控制服务 |
| [`apps/robertn_waze_cluster`](apps/robertn_waze_cluster) | iDrive RHMI 应用前端（「苞米仪表」菜单、模式切换、中文本地化） |
| [`tools`](tools) | `oap_pack.js`、`build_on_linux.py` 等打包与跨平台构建脚本 |

```sh
make -C native/cluster-render test test-x86 target    # 单元测试与 Docker 交叉编译
make -C native/waze-on-cluster test-x86 target        # 单元测试与 Docker 交叉编译
```

---

## 📖 开源说明（轻松版 · GPL-3.0）

- 本项目遵循 **GNU General Public License v3.0 or later ([LICENSE](./LICENSE))** 开源协议，完整源码公开于 `https://github.com/daiyixiao/auramap-idrive`（分支 `base-update-2.0.75`）。
- 欢迎大家免费使用、研究、二开和提 PR；再分发时请保留原作者（`robertnisipeanu`）与本项目的署名及 `LICENSE` 文件，并同步公开修改源码，切勿闭源倒卖。
- *车机改装存在一定风险，软件按“现状（AS IS）”提供，请结合自身车况测试并在遵守交通法规的前提下使用。*

---

## ☕ 请作者喝杯咖啡

如果这个项目让你的宝马车机体验更好了，欢迎扫描下方微信赞赏码请我喝杯咖啡，感谢支持持续优化！

<img src="./wechat-coffee.jpg" width="260" alt="请作者喝杯咖啡" />
