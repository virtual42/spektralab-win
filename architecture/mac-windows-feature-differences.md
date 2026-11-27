# SpektraLab：macOS 与 Windows 功能差异及迁移讨论基线

核对日期：2026-11-17。下表保留最初 Windows `1aa6f4d` 与 Mac 2.4.1 的差异，供后续讨论追溯。用户已接受分批推进；当前实施状态见下方及 [实施记录](windows-mac-alignment.md)，不以旧表中的“缺少”覆盖后续完成情况。原 Windows Release 免安装版已通过初步人工试用。

## 实施状态补充

第一批已通过用户验收。后续四批已经合入本地最终构建，逐项结果、Windows 替代实现及保留差异见 [最终对齐清单](windows-final-alignment.md)，验证与交付记录见 [实施记录](windows-mac-alignment.md)。下表继续作为最初基线对照，不再表示当前 Windows 缺少所有这些功能。原彩色颗粒校准等保留差异仍单独标注，不把功能适配等同于 Mac 像素 parity。

## 1. 比较版本与证据范围

| 项目 | 固定比较基线 |
| --- | --- |
| Windows | 当前 `codex/spektralab-win` 分支，提交 `1aa6f4d8a8b01fc7e1347234d5ca7649bd944e94`，应用版本 `1.3.4-beta.3`；来自 `Windows_Linux` |
| macOS | 正式版 `2.4.1`，标签 `spektralab-v2.4.1`，对应提交 `f61769b6779632497cb9c457945326c8de45436e` |
| macOS main | 本次检查的 `upstream/main` 为 `adf4804`；相对上述正式版仅有两份 README 的修改，未增加应用功能 |

截至核对日期，上游 [latest 发布页指向 2.4.1](https://github.com/JamesQiu2005/SpektraLab/releases/tag/spektralab-v2.4.1)。比较使用发布记录、固定版本源码、功能开关、参数结构和实际调用入口；没有切换当前开发分支，也没有把 macOS 分支合并进 Windows。

本文中的“Windows 已有”指当前源码具有对应实现；“缺少”指未发现同等可用入口及完整处理链路。Windows 依赖配置、Release 免安装构建和初步人工试用已完成；这不等同于本文所有功能均通过专项验收，也不能把仓库中的历史验证结果当作本机通过。macOS 未在本机运行。

需要注意文档的时效性：根目录 `AGENTS.md`、`ARCHITECTURE.md` 的部分内容面向旧版 macOS；2.4.1 标签内的中文用户指南标题仍为 2.4.0。出现冲突时，优先检查固定版本源码和功能开关，再结合发布说明。尤其不能因为旧文档写着“没有蒙版”“没有放大机”，便忽略新版本中已经开放的入口。

## 2. 两个平台的实现关系

| 层次 | macOS 2.4.1 | 当前 Windows | 迁移判断 |
| --- | --- | --- | --- |
| 应用界面 | `app/SpektraLab/` 下的 SwiftUI、UIKit/Mac Catalyst 及平台桥接 | `desktop/` 下的 React、TypeScript、Tauri 2 | 交互与产品规则可参考；界面需要用 Windows 现有技术重写 |
| 状态与业务 | Swift 的参数、编辑记录、图库、预设及会话模型 | TypeScript 状态及参数模型，Rust 桌面桥接，C++ host | 可复用数据语义、算法和测试用例；不能直接拷贝 Apple 平台实现 |
| 图像引擎 | C++ 引擎、Metal 计算与显示；部分后期处理代码由 Swift 提供着色器源码 | C++ 引擎、Vulkan 计算、独立 `spektralab-host`；网页画布显示 | C++ 中与平台无关的部分可复用；Metal 内核需要对应的 Vulkan 实现 |
| RAW、颜色与文件 | Core Image、ImageIO 等 Apple 框架 | LibRaw、Little CMS、OpenEXR、libheif 等 | 保留统一颜色含义，分别实现解码和文件边界 |
| 图库与系统服务 | macOS 图库接入、平台文件访问、Vision 等 | 文件列表及 Windows 平台服务 | 需要跨平台库或 Windows 实现，不能仅靠编译 Swift 解决 |

**Swift 代码并非对 Windows 没有用。** 纯算法、参数默认值与范围、序列化格式、状态转换、测试输入和预期行为都能作为迁移依据。依赖 SwiftUI、UIKit、AppKit、Core Image、Metal、Vision 的部分不能直接当作 Windows 模块使用。Swift 本身有 [Windows 工具链](https://www.swift.org/install/windows/)，但安装它不会让 Apple 框架在 Windows 上出现；本项目现有 Windows 构建也不要求 Swift。

另外，新 Mac 后期处理的主要工作图采用 Display P3 与 sRGB 编码曲线，旧桌面后期处理有 ProPhoto 编码与不同中灰支点。迁移色彩公式必须核对工作空间、线性/编码边界与运算顺序，不能只翻译语法。

依据：Mac `Sources/Engine/Layer2Kernel.swift`、`DevelopedPicture.swift`；Windows `desktop/HOST-PROTOCOL.md`、`desktop/src/shared/adjustments.ts`、`engine/src/shaders/vulkan/spk_view_grade_body.glsl`。

## 3. Windows 已有的能力

以下能力不应被列为“Mac 有、Windows 完全没有”：

| 类别 | Windows 当前实现 |
| --- | --- |
| 胶片与相纸 | 彩色负片、反转片、电影胶片及黑白材料；胶片/相纸配对、直接扫描、关闭胶片模拟 |
| 物理效果 | 颗粒、光晕、散射、成色剂等胶片和冲印效果及强度控制 |
| 胶片之前 | RAW 白平衡与中性灰吸管、曝光、测光、场景安置；镜头校正使用 Lensfun |
| 冲印控制 | 放大机亮度、黄/品红滤色、预闪；已有 EDR 参数和 Vulkan 处理 |
| 成片调色 | 曝光、亮度、对比度、高光、阴影、黑白点、色温/色调、饱和度、暗角；RGB/亮度/单色通道点曲线、四区色彩平衡 |
| 几何与外观 | 裁剪、旋转、拉直、翻转；基本片边、日期后背、半格组；多种物理胶片尺寸 |
| 保存与批量 | 编辑参数保存、撤销/重做、分组复制部分设置；批量导出、导出配方 |
| 输出 | JPEG、PNG、TIFF，多种输出色彩空间；Cineon 数字中间片与打印 LUT；导出软打样 |
| 桌面辅助 | CLI/MCP、手动检查更新、诊断入口、中文与英文界面 |

Mac 与 Windows 并非严格的功能包含关系。例如，Windows 已有 Rec.2020 输出空间和自己的输入编解码、Lensfun、批处理实现；即使两边功能同名，也需要分别验证效果和适用条件。

依据：Windows `desktop/PARITY.md`、`desktop/src/panels/`、`desktop/src/shared/`、`desktop/src/export/`、`desktop/agent/`，以及 `engine/host/` 的方法实现。旧版能力矩阵与代码有冲突时，以代码为准。

## 4. 调色、几何与局部编辑差异

“成本”是架构层面的相对判断，不是工期承诺；包含预览、导出、批处理、保存、撤销及验证的完整工作。

| 编号 | Mac 2.4.1 能力 | Windows 差异 | 迁移路线与相对成本 |
| --- | --- | --- | --- |
| C01 | 自然饱和度 Vibrance | 已有普通饱和度，缺少独立 Vibrance | 可迁移算法、参数与控件；中 |
| C02 | 8 色段 HSL：红、橙、黄、绿、青、蓝、紫、洋红，各自色相/饱和度/明度 | 缺少 HSL 分色调整 | 可迁移分段权重与处理顺序，补 Vulkan 和完整参数链；中 |
| C03 | RGB 通道混合器 | 缺少 3×3 通道混合控制 | 可迁移矩阵语义，核对工作色彩空间；中 |
| C04 | 参数曲线：4 个明暗区域、3 个分界点，与点曲线并存 | 已有点曲线，缺少参数曲线模式 | 可迁移曲线数学与 UI 规则；中 |
| C05 | 胶片前解码曲线，使用以测光中灰为中心的 EV 坐标，显示曲线后的分布 | 当前使用场景安置，缺少这套可编辑解码曲线及图表 | 可迁移，但须明确替代/并存规则及旧参数兼容；中至高 |
| C06 | 成片阶段中性灰吸管 | Windows 已有 RAW 阶段吸管，缺少对应成片阶段工具 | 可迁移求解规则；采样必须对应用户看到的阶段；中 |
| C07 | 画笔、橡皮、线性渐变、径向渐变蒙版 | 没有开放同等局部调整工作流 | 建立蒙版数据、画布操作、栅格化和 Vulkan 合成；高 |
| C08 | 场景与成片两个阶段的局部调整；图层不透明度、反相、羽化及组合蒙版 | 缺少分阶段局部图层与持久化 | 可迁移模型与规则；Mac 每阶段最多 8 层，单张照片适用，半格/多重曝光有边界；高 |
| C09 | 自动主体、背景、人物及单人蒙版 | 缺少自动分割 | Apple Vision 需替换为本地分割方案；还涉及模型分发、许可、性能和结果保存；高 |
| C10 | 垂直/水平透视及引导线校正 | 有裁剪、旋转和拉直，缺少透视校正入口 | 可迁移投影数学，统一预览、导出与蒙版坐标；中至高 |
| C11 | 负片取景与成片裁剪两套独立操作 | 有几何参数及片边相关保留裁剪状态，但没有等同的双阶段工作流 | 需要梳理坐标空间、保存格式与交互；中至高 |
| C12 | 黑柔、白柔、闪柔、晕柔镜及多档强度，作用于胶片之前 | 缺少这组镜前柔光效果 | 复用算法设计，在 Vulkan 加入对应处理；不应修改材料曲线；中至高 |
| C13 | LCP 镜头配置库、手动导入/匹配、本机 Adobe 配置接入、部分相机内嵌镜头数据；畸变强度与隐藏边缘 | Windows 已有 Lensfun 校正，缺少上述配置库和交互体系 | 可迁移解析、匹配与几何规则；Apple 内建校正路径需替代；中至高 |
| C14 | 放大机分组的新布局、预闪更大的控制范围 | 基础放大机已存在；Windows 预闪限制为 0–0.03，Mac 当前上限为 0.2，并映射为界面 0–1 | 可调整控制范围及显示，但必须验证默认值、旧参数与所有出口；低至中 |

依据：[Mac 参数模型](https://github.com/JamesQiu2005/SpektraLab/blob/spektralab-v2.4.1/app/SpektraLab/Sources/Model/Adjustments.swift)、`Sources/Model/CurveMath.swift`、`LocalLayers.swift`、`Geometry.swift`、`Sources/Features/Layers/`、`Sources/Features/Develop/EnlargerGroup.swift`、`Sources/Engine/SubjectFinder.swift`、`LensResolver.swift`、`Layer2Kernel.swift`；Windows `desktop/src/shared/adjustments.ts`、`geometry.ts`、`desktop/src/state/session.ts`、`engine/host/lens_correction.cpp`。

## 5. 胶片、片边与组合图像差异

| 编号 | Mac 2.4.1 能力 | Windows 差异 | 迁移路线与相对成本 |
| --- | --- | --- | --- |
| F01 | Portra 160NC、160VC、400NC、400VC 四款材料 | 当前产品材料目录没有这四款 | 可迁移上游资料、目录、配对/中性滤色数据、片边和出处；低至中 |
| F02 | 2.4 系列发布说明宣布彩色颗粒校准升级 | Windows 有颗粒，但不能视为已经同步新版校准 | 先逐胶片核对参数、统计与视觉结果，再决定迁移；中；本项不是“Windows 无颗粒” |
| F03 | 漏光：自动/带状/漫射/点状等选择、强度和重新生成 | 缺少新版漏光控制 | 迁移随机种子、几何与光学阶段，补 Vulkan；2.4.1 扩大点状漏光格式支持；中至高 |
| F04 | 片边灼烧独立开关与强度 | 缺少同等独立控制 | 可迁移参数与对应边缘计算；中 |
| F05 | 新片幅/片边组合，包括 135 全宽 72×36、120 齿孔版（采用 65 mm 胶片的 KS 齿孔布局） | 当前缺少这些新增组合 | 可迁移尺寸与片边布局；需同步裁剪、预览、导出和半格边界；中 |
| F06 | Super 8、16、35、70、70/15-perf 等电影片边、齿孔与帧线 | Windows 已有多种电影胶片物理画幅，缺少这套新增片边外观 | 迁移片边几何和绘制，不应把已有电影画幅列为缺失；中至高 |
| F07 | 新版富士红绿片边、齿孔间曝光数据，以及日期数字发光效果升级 | 已有片边、日期、LCD/点阵样式，未同步全部新版内容 | 可迁移字体/排版/元数据规则及渲染；保留资源许可；中 |
| F08 | 双重曝光：两张照片在胶片前叠光，可调比例，各自解码与独立观察 | 已有半格组，缺少双重曝光；两者不是同一功能 | 可复用部分双图状态，但需新增线性光合成和完整导出链；高 |
| F09 | PNG 水印素材库，负片底层/成片位置，多层次序、移动旋转、缩放与透明度 | 缺少水印工作流 | 可迁移布局与模型，Windows 重做资源管理和合成，覆盖 HDR/片边/导出；中至高 |
| F10 | 胶片网格与照片效果缩略图、厂商分类及收藏 | 已有胶片列表，缺少这套实时效果浏览与收藏 | 可迁移交互与缓存规则；中 |

F01 的数据位于 `engine/resources_product/`，需要连同 `NOTICE.md` 和 `neutral_print_filters_colour.json` 等关联资料一起审查；不能单独复制四个 JSON 后便视为完成。材料资料必须保留上游标明的测量、推导与假设来源。

依据：[2.4.0 发布记录](https://github.com/JamesQiu2005/SpektraLab/releases/tag/spektralab-v2.4.0)、[2.4.1 发布记录](https://github.com/JamesQiu2005/SpektraLab/releases/tag/spektralab-v2.4.1)、Mac `Sources/Model/FilmEdge.swift`、`DoubleExposure.swift`、`Watermark.swift`、`Sources/FilmEdge/`、`Sources/Features/Develop/StockGridPanel.swift`、`engine/src/pipeline/overscan.cpp`；Windows `desktop/src/shared/filmEdge.ts`、`desktop/src/panels/StockList.tsx`、`engine/resources_product/`。

F02 当前证据主要来自发布说明，尚未在两平台之间完成逐材料数值审计；不要据此直接替换 Windows 的实测材料数据。

## 6. 图库、保存与批量工作流差异

| 编号 | Mac 2.4.1 能力 | Windows 差异 | 迁移路线与相对成本 |
| --- | --- | --- | --- |
| W01 | `.spkcatalog` 目录与 `.spksession` 会话；Capture/Selects/Output/Trash 组织 | 当前以文件列表与编辑保存为主，缺少完整目录/会话系统 | 可研究独立图库库与 SQLite 模型；需 Windows 文件系统适配；高 |
| W02 | 项目、分组、相册和收藏层级 | 缺少同等图库层级 | 与 W01 一起设计，避免只做空界面；高 |
| W03 | 0–5 星评级、7 种色标、关键词、日期/相机/镜头/文件类型筛选、搜索排序 | 缺少相应完整元数据筛选工作流 | 可迁移数据语义和查询规则；中至高 |
| W04 | 关联文件夹同步、断开连接处理、定位和重新关联 | 缺少完整受管理来源机制 | Windows 路径、移动盘和文件监听需要独立实现；高 |
| W05 | 导入页面：选择、查重、引用/复制、目标来源和最近导入 | 当前打开文件不等同于此导入系统 | 与 W01/W04 一起迁移；高 |
| W06 | Capture One 目录只读镜像、会话文件夹读取，以及复制到本地目录与更新 | 缺少 Capture One 来源 | 可研究上游图库库，核对 Windows 路径和实际格式；保持外部目录只读；高 |
| W07 | 照片变体，各自编辑、评级、色标、历史及导出标识 | 缺少完整虚拟变体管理 | 可迁移模型，必须区分原件身份和编辑版本；高 |
| W08 | 每张照片持久编辑历史，最多 256 步，重启后可查看与回到历史位置 | 已有内存撤销/重做，当前栈最多 60 步；没有同等跨重启历史面板 | 可迁移快照/合并/存储规则，不能简单扩大数组；中至高 |
| W09 | 命名调色预设，保存选定设置组、应用、重命名和删除恢复 | 已有导出配方，缺少这套调色预设库 | 可迁移设置组和持久化规则；导出配方与调色预设应分开；中 |
| W10 | 更细的设置复制，包含成片光线/曲线/色彩、解码曲线等；按目标重新测光并保留各自“原照设置”语义 | 当前复制仅有 6 组，`GROUP_PATHS` 没有 `adjustments`，因此后期调色不能通过现有复制入口完整同步 | 应先补清设置复制契约，再迁移更多调色功能；中 |
| W11 | 观片台：按物理尺寸摆放胶片、移动旋转、放大镜、整理/散布及纸张版式 | 缺少观片台 | 交互规则可参考，渲染和多图资源调度需要重做；高 |
| W12 | 观片台海报/接触印样导出、多照片排版 | 缺少多图版面输出 | 与 W11 共用布局模型，建立独立导出验证；高 |
| W13 | 图库来源、目录/会话、导入、评级/色标等 CLI/MCP 工具 | Windows 已有编辑类 CLI/MCP，缺少新图库类工具 | 在图库 API 稳定后扩展，保留本地授权边界；中至高 |
| W14 | 分类存储统计、工作副本/预览/全尺寸缓存限额与清理、持久历史清理 | 已有自身缓存和诊断机制，缺少同等图库存储管理 | 与图库、历史及缓存分层一起设计；中至高 |
| W15 | 基于全尺寸结果的磁盘缓存、分块读取和可见区域细节调度 | Windows 已有全尺寸渲染、内存统计与显示缓存，未采用同一套新调度 | 借鉴架构，不宜直接搬 Swift 实现；须先测瓶颈；高 |

W06 的边界：2.4.1 已移除把 Capture One 作为导入目标的入口；不能照抄旧指南把它写成可用功能。智能相册能被列出不等于能执行其规则，本文也不将 Lightroom 目录支持列为已有能力。

W10 是已核对到的具体差异：Windows `desktop/src/shared/clipboard.ts` 的 6 组为 `filmAndPaper`、`exposure`、`whiteBalance`、`filmEffects`、`printEffects`、`scenePlacement`。编辑参数本身能够保存和导出，不代表复制设置也覆盖它们。Mac 蒙版图层同样不作为普通设置剪贴板/预设的内容，迁移时不要误承诺。

依据：Mac [图库数据说明](https://github.com/JamesQiu2005/SpektraLab/blob/spektralab-v2.4.1/app/SpektraLab/MAC-LIBRARY-DATA.md)、`Sources/Mac/Library/`、`Sources/Mac/LibraryUI/`、`Sources/Mac/Import/`、`Sources/Model/EditHistory.swift`、`SettingsClipboard.swift`、`Sources/Services/SQLiteEditHistoryStore.swift`、`Sources/LightTable/`、`Sources/Engine/FullDetail.swift`；Windows `desktop/src/shared/clipboard.ts`、`sidecar.ts`、`desktop/src/state/session.ts`、`desktop/src/export/recipes.ts`。另可研究上游独立 [SpektraLab_library](https://github.com/JamesQiu2005/SpektraLab_library)；它是迁移候选，尚未在本项目集成或验证。

## 7. 显示、导出与界面差异

| 编号 | Mac 2.4.1 能力 | Windows 差异 | 迁移路线与相对成本 |
| --- | --- | --- | --- |
| D01 | 真正超过 SDR 白的 HDR 显示，峰值控制、显示器能力跟随、HDR 直方图及默认设置 | Windows 有 EDR，尚无等同的 HDR 屏幕输出工作流；16 位像素传输也不等于 HDR 显示 | 需要验证 Windows/WebView2/显示交换链及显示器状态；高 |
| D02 | JPEG/HEIF 增益图 HDR 导出 | 缺少对应文件输出链 | 可参考增益图数学；Apple 文件写入 API 需替代，并独立验证读取兼容性；高 |
| D03 | HEIF 导出 | Windows 能读 HEIF，不代表能导出；现有主要输出为 JPEG/PNG/TIFF/DI | 需要编码器、许可、ICC/位深/元数据与包体审查；中至高 |
| D04 | 画布中 Adobe RGB/sRGB 色域检查 | Windows 已有显示空间选择和导出软打样，但没有相同画布检查交互 | 可在现有色彩管线扩展；不要把已有软打样列为缺失；中 |
| D05 | 导出短边模式、12 MP 等便捷尺寸、体积估算及新版网格/查看器流程 | Windows 已有原尺寸/长边、质量、命名令牌、配方与批量导出 | 可迁移额外尺寸语义与估算；已有命名功能不必重做；低至中 |
| U01 | 图库/冲洗/编辑三种主模式，共享浏览器与网格 | Windows 为当前左右面板与胶片条布局 | 可借鉴信息组织，需评估是否符合 Windows 目标；高 |
| U02 | 工具顺序调整、折叠状态等新版面板组织 | Windows 已有部分折叠/尺寸设置，缺少工具重排 | 可迁移偏好与交互；低至中 |
| U03 | 浅色/深色/跟随系统及画布背景设置 | Windows 当前固定深色主界面 | 可迁移设计令牌与偏好，需检查所有画布叠层和弹窗；中 |
| U04 | 繁体中文、日文，以及英语、简体中文 | Windows 主要为英语、简体中文 | 可迁移适用文案，补翻译键与布局检查；低至中 |
| U05 | 空格查看原图可选按住/切换方式 | Windows 当前按住查看 | 可迁移偏好、焦点与快捷键规则；低 |
| U06 | 自动检查更新选项 | Windows 已有手动检查更新 | 可迁移设置和检查调度；不等于自动下载安装；低至中 |

HDR 有两个需要保留的限制：Mac 的 HDR 与 EDR 有互斥和设备条件；增益图文件并不保证每个照片软件都会读取其 HDR 部分。迁移的验收目标应是明确的格式与查看器组合，不能承诺“所有软件兼容”。

依据：Mac `Sources/Engine/HDR*.swift`、`ExportWriter.swift`、`ExportEstimate.swift`、`GamutProof.swift`、`Sources/Features/Export/`、`Sources/Mac/LibraryUI/MacModeSwitch.swift`、`Sources/Features/Settings/`；Windows `desktop/src/export/`、`desktop/src/windows/SettingsPages.tsx`、`desktop/src/state/settings.ts`、`desktop/src-tauri/tauri.conf.json`、`engine/src/shaders/vulkan/spk_edr.comp`。

## 8. 不应误列为 Mac 已发布优势的项目

- `lensCharacter` 功能开关仍为关闭；代码中存在命名镜头像差模型，不代表用户能够使用。
- 镜头光衰减控制有未开放的边界，不应列为可直接照搬的完整功能。
- 不把 Capture One 智能相册规则执行、Lightroom 目录接入、修复画笔/仿制图章列为已发布能力。
- 不把半格组等同于双重曝光，不把 EDR 等同于 HDR，不把 HEIF 解码等同于 HEIF 编码。
- 不把 Lumetri 的波形图、矢量示波器、任意创意 LUT 或 HSL Secondary 自动算作本项目 Mac 的现成功能。这些可以另立需求，但不是本次已确认的版本差异。

## 9. 后续 Windows 讨论顺序

现有 Windows 版本的构建与初步验收基线已建立。后续需求讨论以对齐 Mac 已发布功能为主线；最初讨论顺序记录如下；实际完成情况以上方最终清单为准：

1. **保留现有 Release 免安装版作为回归基线。** 后续按功能记录真实 Vulkan 后端、资源来源、导入、调色、导出、批处理、保存、撤销、片边、半格组与 CLI 的验证范围。未运行、被跳过、模拟后端通过分别记录。
2. **先补参数完整性。** 明确后期调色的复制/同步范围、旧文件兼容和默认值，再讨论预设；避免只新增滑块而遗漏保存或批量链路。
3. **增加全局调色。** Vibrance、HSL、通道混合器、参数曲线最贴近照片版 Lumetri 的目标，可逐项讨论。
4. **再考虑局部调整。** 先建立手工蒙版与一致的坐标/合成模型，再评估自动分割；不要先依赖平台专属 AI 接口。
5. **分开评估大型工作流。** 图库、变体、观片台、HDR 分别需要明确范围和验收条件，不与首批调色功能捆绑。

每项功能都必须沿同一语义覆盖：预览、全尺寸显示、导出、批处理、参数保存/重载、撤销/重做，以及适用时的复制设置和预设。胶片前的场景控制放在胶片前；冲印后的外观控制放在后期处理层；不为制造调色效果修改实测胶片/相纸材料响应。

## 10. 文档维护约定

- 后续讨论引用表中编号；决定实施后再记录需求、取舍与验收标准。
- 比较版本变化时先更新第 1 节，并记录新增/已迁移/仍缺少的项目，避免“最新”随时间漂移。
- “已迁移”需要实现、完整参数链和对应验证；“已验收”还需要真实应用操作结果。
- 只记录可公开的架构、功能和证据定位；不放本机绝对路径、账户资料、私人照片、EXIF/GPS、运行日志、截图或聊天原文。
- 保留原有开源许可、版权、材料来源和第三方致谢；迁移前核对代码和资源各自的许可。
