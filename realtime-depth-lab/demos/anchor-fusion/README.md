# Anchor Fusion Demo

本目录演示“稀疏真实锚点 + 单目深度融合”的路线。前端实时生成相对深度图，用户点击画面添加一个或多个已知真实距离锚点，系统用这些锚点拟合相对深度到米制深度的映射。

## 运行

推荐从项目根目录运行统一入口：

```bash
cd "/Users/intdgy/Documents/New project 2"
npm install
npm run dev
```

## 用法

1. 启动摄像头。
2. 在“新锚点米数”输入真实测得的距离。
3. 点击左侧深度图对应位置添加锚点。
4. 观察右侧 fused metric estimate、拟合公式、RMSE 和置信度。

## 边界

这不是 Prompt Depth Anything 论文模型本身，而是同一工程思路的交互演示：用真实稀疏 metric prompt 校准单目深度。锚点越真实、越分布在不同深度层，拟合越有意义；锚点错了，米制结果也会错。
