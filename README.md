# 无尽泳池厅 · Liminal Poolroom Demo (Blender 4.0 + Three.js PBR)

第一人称沉浸式大型梦核泳池空间网页探索 Demo，使用 **Blender 4.0 Python 三维建模导出 `.glb` + Vite + TypeScript + Three.js 物理材质 (PBR)** 构建，针对手机浏览器与桌面浏览器双端优化。

## 空间规模与材质光影特性

- **Blender 4.0 巨型建筑空间建模 (`110m × 230m`)**：
  - **228 米无尽圆拱白砖长廊**：56 跨连续半圆拱洞与侧翼回廊，可自由穿行于拱门内外。
  - **漫无边际的方形嵌入式发光吊顶阵列**：500+ 块发光平板顶灯汇聚向明亮冷雾地平线消隐点。
  - **45° 斜切收边白砖泳池窄桥**：横跨深邃暗青色水面的折线高光白砖步道与远景错落池壁。
  - **高耸斜撑白砖巨墙与涉水矩形门洞**：从浅青色涉水池中拔地而起的斜撑高墙、低矮深邃涉水门洞与 13.8 米挑高采光内殿。
- **Cycles 风格高光白瓷砖 PBR 与双深度真实水面**：
  - 程序化生成真实切线空间法线贴图（砖缘圆角倒角 + 每块砖独立微倾角 + 清漆层 `Clearcoat`）与 `PMREM` 环境反射，复刻单砖错落高光与墙面实时水波焦散反光。
  - 双深度物理水体着色器：浅水涉水区清澈透出池底白砖与焦散亮纹，深水海区呈深邃暗青墨蓝并反射顶灯细碎白光，叠加 768px 实时平面倒影与脚下动态扩散圆环涟漪。
- **纯 WebAudio 环境音合成**：点击「开始探索」后启动空旷泳池厅混响、轻微电流底噪、远处水滴声，以及干白砖/浅水区两套脚步音效。

## 目录结构

```text
liminal-poolroom-demo/
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── scripts/
│   └── build_poolroom.py        # Blender 4.0 无头三维建模脚本，导出 GLB 与碰撞/高程元数据
├── public/
│   └── models/
│       └── poolroom.glb         # Blender 导出的大型泳池空间三维模型
└── src/
    ├── main.ts                  # 入口、渲染循环、ACES 色调映射与 UI 状态
    ├── style.css                # 移动端优先界面与虚拟摇杆样式
    ├── scene/
    │   ├── poolroomMeta.json    # Blender 同步导出的碰撞盒、台阶高程区与漫游路线
    │   ├── textures.ts          # 高光白瓷砖切线法线贴图、水波焦散与 PMREM 环境贴图
    │   └── poolroom.ts          # GLB 模型加载、墙面焦散注入、双深度水面与平面反射
    ├── controls/
    │   └── firstPerson.ts       # 第一人称移动、视角、碰撞、触屏摇杆与景观路线自动漫游
    └── audio/
        └── ambient.ts           # WebAudio 环境音与干地/涉水脚步声合成
```

## 本地运行

需要 Node.js 18+：

```bash
cd liminal-poolroom-demo
npm install
npm run dev
```

（可选）如果本地安装了 Blender 4.0+，可重新运行建模脚本生成 `poolroom.glb`：

```bash
npm run model
```

构建生产版本并本地预览：

```bash
npm run build
npm run preview
```
