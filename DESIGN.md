# BiliClip Studio — Design System & Desktop UI Specification

本文档是 **BiliClip Studio** 桌面工作台的视觉与布局真相源（同步自 Stitch MCP 设计资产）。

- **Stitch Project**: `projects/16915056887430988373` (`BiliClip Studio`)
- **Stitch Design System**: `assets/9232730905363498537` (`BiliClip Studio Pro Dark`)
- **核心设计稿**:
  1. **AI 字幕与 Aegisub 工作台（三栏 + 底部 Dock）**: `projects/16915056887430988373/screens/4d20d1634b004409a74be15c5704ec92`
  2. **声纹模型库与干声录入工作台**: `projects/16915056887430988373/screens/e74c41e8c6524b62bb3bc5714944efea`

---

## 1. 配色与层级 Token（Material 3 Dark × Ant Design v5 Compact）

### 表面与边框层级
| 语义角色 | Hex / Value | 使用场景 |
| :--- | :--- | :--- |
| Deepest Stage (`bgStage`) | `#0C0D10` | 16:9 视频播放画布与波形时间轴底槽 |
| Base Shell (`bgBase`) | `#121316` | 应用主底色（深炭灰） |
| Panel Chrome (`bgPanel`) | `#17191E` | 顶部导航栏 (`48px`)、左栏 (`260px`)、右栏 (`340px`)、底部 Dock (`280px`) |
| Card / Control (`bgContainer`) | `#1D2026` | 直播间卡片、切片条目、表单控件、手风琴项 |
| Elevated Overlay (`bgElevated`) | `#242830` | 悬浮工具条、弹窗、下拉菜单 |
| Hairline Border (`borderSubtle`) | `#2A2F3A` | 1px 细腻面板分割线（杜绝刺眼纯白线） |

### 品牌与业务状态色
| 语义角色 | Hex | 使用场景 |
| :--- | :--- | :--- |
| B站粉 Primary (`brandPink`) | `#FB7299` | 录制中 REC 脉冲徽章、一键 AI 字幕/导出主按钮、激活态指示 |
| 科技青 Secondary (`brandCyan`) | `#00AEEC` | 时移流缓冲、弹幕高能曲线、入出点高亮区、时间轴播放头辅助 |
| 正常/同步 (`statusSuccess`) | `#34D399` | AI Worker 就绪、模型包热加载成功、无损切片完成 |
| 预警/叠麦 (`statusWarning`) | `#F59E0B` | FLV 时间戳修复计数、双人叠麦行提示 |
| 播放头/危险 (`statusDanger`) | `#F43F5E` | 时间轴全局垂直播放头指针、删除操作 |
| 正文/次要文字 | `#E6E8EE` / `#8E95A5` | 高对比度护眼暗色文字 |

### 枝江 6 人预置声纹应援色（继承 `RicojrH/zhijiang-database` · `preset_asoul`，不含珈乐）
| 成员 | ID | 应援色 Hex | ASS `&HBBGGRR` |
| :--- | :--- | :--- | :--- |
| 嘉然 (Diana) | `diana` | `#E799B0` | `&H00B099E7` |
| 贝拉 (Bella) | `bella` | `#DB7D74` | `&H00747DDB` |
| 乃琳 (Eileen) | `eileen` | `#576690` | `&H00906657` |
| 向晚 (Ava) | `ava` | `#9AC8E2` | `&H00E2C89A` |
| 心宜 (Xinyi) | `xinyi` | `#C93773` | `&H007337C9` |
| 思诺 (Sinuo) | `sinuo` | `#7252C0` | `&H00C05272` |
| 其他/原声 | `unknown` | `#E5E7EB` | `&H00EBE7E5` |

---

## 2. 排版与几何约束
- **UI 字体**：`Inter`, `'PingFang SC'`, `'Microsoft YaHei'`, sans-serif
- **等宽数据字体**：`'JetBrains Mono'`, monospace，启用 `font-variant-numeric: tabular-nums`（时间码 `00:12:34.56`、码率、ASS 内联标签）
- **外壳几何**：固定 `100vh` 无滚动单屏应用外壳：
  - 顶部导航栏：`48px`（Logo + 模式切换 + AI Worker/VRAM/编码器状态胶囊）
  - 中部三栏：`flex: 1; min-height: 0`（左栏 `260px` + 中栏自适应 16:9 舞台与控制栏 + 右栏 `340px`）
  - 底部 Dock：`280px`（左侧 Aegisub 字幕表格 + 右侧波形/声纹色块/弹幕密度曲线画布）
- **交互红线**：全局禁用原生浏览器右键菜单；60fps 播放期间时间轴与字幕高亮通过 Zustand 非响应式订阅 + `rAF` 驱动，保持 0 React 重渲染。
