# 无尽泳池厅 · Liminal Poolroom Demo

第一人称沉浸式梦核泳池大厅网页探索 Demo，使用 **Vite + TypeScript + Three.js** 构建，针对手机浏览器与桌面浏览器双端优化。

## 特性

- **纯程序化梦核视觉**：白色瓷砖与砖缝贴图、潮湿水渍、浅青绿色水面波纹、实时立柱与荧光灯管倒影、远处深色指数雾吞没空间；无任何外部 CDN、外部图片或外部字体。
- **纯 WebAudio 环境音合成**：点击「开始探索」后启动空旷泳池厅混响、轻微荧光灯电流底噪、偶发远处水滴声，以及干瓷砖/浅水区两套脚步音效。
- **移动优先交互**：
  - 手机端：左下虚拟摇杆移动、右侧滑动转视角（支持多指同时操作），支持竖屏与横屏。
  - 桌面端：`WASD` / 方向键移动，点击画面锁定鼠标或按住左键拖动转视角。
  - **浅水区体验**：步入浅水池后自动降低移动速度、脚下扩散动态圆环涟漪、脚步声切换为踩水声。
  - **自动漫游**：点击顶部「自动漫游」即可沿走廊与浅水区缓慢自动前行并自动避开立柱与墙体。

## 目录结构

```text
liminal-poolroom-demo/
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── .github/workflows/deploy.yml
└── src/
    ├── main.ts                  # 入口、渲染循环与 UI 状态
    ├── style.css                # 移动端优先界面与摇杆样式
    ├── scene/
    │   ├── textures.ts          # Canvas 程序化瓷砖与吊顶贴图
    │   └── poolroom.ts          # 大厅建筑、立柱、灯光、雾效、水面与倒影涟漪
    ├── controls/
    │   └── firstPerson.ts       # 第一人称移动、视角、碰撞、触屏摇杆与自动漫游
    └── audio/
        └── ambient.ts           # WebAudio 环境音与脚步声合成
```

## 本地运行

需要 Node.js 18+：

```bash
cd liminal-poolroom-demo
npm install
npm run dev
```

构建生产版本并本地预览：

```bash
npm run build
npm run preview
```
