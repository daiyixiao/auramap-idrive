# 开源分发说明 / Open Source Distribution Notice

本项目基于上游 [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) 二次开发与定制，遵循 **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** 开源协议分发。

---

## 一、项目宗旨（Core Principles）

1. **保障安全（Safety First）**
   - 严格避让宝马原厂仪表关键信息（车速、挡位、报警指示、ADAS 辅助驾驶、SLI 限速标识）；
   - HUD 仅在右侧安全可视区内展示导航信息，左侧完整保留原厂车速与辅助驾驶提示；
   - 安装与卸载通过 `mgu-deploy` 规范管理，保留原厂 `stock` 备份恢复路径。

2. **保障性能（Performance）**
   - 同步上游字典压缩（`cluster-render`）并扩展支持 `1632x608` 全屏渲染与零拷贝 SHM 槽位释放；
   - 集成 CarPlay / Android Auto `30 fps` 源端限帧，降低编码、传输与解码负载；
   - 严格控制视频传输带宽上限，避免内存/带宽过载引发黑屏、卡顿或闪烁。

3. **不重复占用资源（No Duplicate Resource Usage）**
   - 采用**二选一互斥投屏模式**（**地图模式** / **HUD 模式**），不同时在仪表盘与 HUD 上重复渲染地图画面；
   - 模式切换时动态裁剪/释放对应图层与显存资源，减少冗余计算与功耗。

---

## 二、开源协议与分发合规（GPL-3.0-or-later）

根据 [LICENSE](./LICENSE)（GNU GPL v3.0 第 4、5、6 条）：

1. **保留版权与修改声明**：再分发源码或二进制包时，必须完整保留原作者及贡献者的版权声明、本说明文件与 `LICENSE` 全文，并注明所作修改。
2. **源码随附或公开可达**：任何分发本软件编译产物（如 `.tgz` 组件包或打包工具）的个人或组织，必须以相同协议（`GPL-3.0-or-later`）免费向接收方提供对应版本的**完整可编译源码**或公开仓库地址：
   - 源码仓库：`https://github.com/daiyixiao/idrive-apps`（当前发布分支：`base-update-2.0.75`）
   - 上游仓库：`https://github.com/robertnisipeanu/idrive-apps`
3. **禁止附加限制**：不得对接收方行使 GPLv3 赋予的运行、研究、修改和再分发权利施加额外限制或闭源条款。

---

## 三、v2.0.91 发行组件清单

| 组件包 | 源码路径 | 说明 |
| --- | --- | --- |
| `cluster-render@2.0.91.tgz` | `native/cluster-render/` | 仪表盘 / HUD GPU 合成与字典压缩渲染服务 |
| `waze-on-cluster@2.0.91.tgz` | `native/waze-on-cluster/` | 视频解码、几何裁剪、转向/行程/BC 卡片与控制服务 |
| `robertn_waze_cluster@2.0.91.src.tgz` | `apps/robertn_waze_cluster/` | iDrive RHMI 应用前端与中文本地化配置 |

---

## 四、免责声明（No Warranty）

本软件依据 GPLv3 第 15–16 条按**“现状”（AS IS）**提供，不提供任何明示或暗示的适销性、特定用途适用性或无故障担保。车载系统改动具有一定风险，请在遵守道路交通法规的前提下自行评估、测试并承担使用风险；任何因使用或再分发本软件造成的直接或间接损失，作者与贡献者均不承担责任。
