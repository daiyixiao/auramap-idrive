# 苞米仪表 (Baomi Cluster)

> 本仓库现已转为 **Releases 二进制分发仓**，不再公开源码，所有安装包与车机商店目录均通过 [Releases](https://github.com/daiyixiao/auramap-idrive/releases) 获取。

## 下载与安装

- **最新安装包**：前往 [Releases](https://github.com/daiyixiao/auramap-idrive/releases) 下载对应版本的三个组件包（`cluster-render`、`waze-on-cluster`、`robertn_waze_cluster`），通过 `mgu-deploy` 或车机商店安装。
- **车机商店目录**：固定指向 [`catalog` Release](https://github.com/daiyixiao/auramap-idrive/releases/tag/catalog)（含 `catalog.json` 与应用图标）。

## 核心功能亮点

- **全屏地图仪表**：贴合 BMW ID7 仪表内弧、增强绿线/红橙路况/斑马线、高清矢量转向箭头。
- **新世代风格右侧小组件**：方向盘 BC 键循环 4 页（行程与动力 / 透明胎压胎温 / 媒体封面 / 能耗回旋镖）。
- **HUD 增强体验**：纯黑底融入、前车车距与到达信息、转向盲区影像（30 fps + 夜间提亮）、来车金边警示。
- **HUD AR 实景动态箭头**：奔驰蓝青风格 4 枚实心 V 型动态箭头、与 HUD 导航地图三选一互斥。

## 致谢

- 上游基座：[robertnisipeanu/idrive-apps](https://github.com/robertnisipeanu/idrive-apps)
- 右侧 BC 小组件与矢量转向箭头参考：[chyiz/idrive7-cluster-plus](https://github.com/chyiz/idrive7-cluster-plus)
- 路况配色与斑马线视觉参考：[id7hud/id7hud.github.io](https://github.com/id7hud/id7hud.github.io)

## 免责与安全声明

- 车机改装存在风险，安装包按现状提供，请自行评估并做好原厂备份。
- 所有 HUD、盲区影像及警示信息仅作驾驶辅助，变道请务必观察后视镜与盲区，严格遵守交通法规。
