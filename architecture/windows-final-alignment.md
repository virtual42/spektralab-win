# Windows 最终功能对齐清单

在 Mac 对齐基线上新增的四批 Windows 裁剪、调色与蒙版功能见 [本地免安装版验收](windows-darkroom-release.md)。

2026-11-18 验收反馈修复、便携存储和 Shift 多选见 [本轮补充](windows-portable-acceptance-fixes.md)。

参考 Mac 2.4.1 `f61769b`；Windows 基线 `1aa6f4d`。本轮五个批次已合入当前开发分支的未提交工作区，第一批已人工验收，后续合并为一次最终验收。这里的“已实现”表示 Windows 有实际功能及对应自动检查，不表示与 Mac 的颜色、模型输出或文件格式完全相同。

运行 `desktop/release/windows/SpektraLab-1.3.4-beta.3-windows-x64-mac-aligned-portable/spektralab.exe`。保持整个目录一起使用；不生成 ZIP。原有两个验收目录保持不变。应用版本号仍为 `1.3.4-beta.3`，目录、`SOURCE-STATE.json` 和 `BUILD-MANIFEST.json` 区分本次构建。免安装版仍共享 Windows 用户配置和编辑存储。

## 逐项结果

编号对应 [最初差异表](mac-windows-feature-differences.md)。

| 编号 | 最终 Windows 实现与边界 |
|---|---|
| C01 | 自然饱和度；CPU/WebGL/Vulkan、保存、导出与撤销贯通。 |
| C02 | 八段 HSL，各自色相、饱和度、明度。 |
| C03 | RGB 通道混合器，九个相对单位矩阵的偏移。 |
| C04 | 五通道参数曲线与点曲线组合，分界有序、缺省中性。 |
| C05 | 五通道显影前 EV 曲线，与场景安置并存；背景显示实际场景处理后的 RGB/亮度采样直方图。横纵轴 −8…+8 EV，统计含场景安置、局部调整、曲线及胶片曝光。 |
| C06 | 单张成片中性吸管，5×5 工作空间采样；过暗、裁切或超范围校正明确拒绝。 |
| C07 | 笔刷、擦除、线性/径向渐变；支持手工补画自动蒙版。 |
| C08 | 显影前/成片各 8 层，透明度、反相、羽化、添加/减去/相交；场景层处理线性曝光和白平衡，成片层处理 11 个偏移。半格场景层作用于拼接底片，成片层跟随整张或左/右孔。 |
| C09 | 本机 Mask R-CNN 主体、背景、所有人物和单人选择，结果存为可编辑的概率栅格；不是 Apple Vision 的同一模型。 |
| C10 | 垂直/水平透视、引导线求解、自动收边，共享投影和指针坐标。 |
| C11 | 负片取景与独立成片裁剪；后者不重建负片或改变颗粒物理尺度。 |
| C12 | 黑柔、白柔、闪柔、晕柔及档位/细调；采用上游三高斯近似，在测光和胶片前执行。 |
| C13 | LCP 文件/目录导入、本机 Adobe 配置入口、相机/镜头匹配、畸变强度/收边、Sony 内嵌径向表。保留 Lensfun。Apple 专用自动校正、其他未支持的内嵌格式不伪装可用。 |
| C14 | 放大机控制重组；预闪 UI 0…1 对应物理参数 0…0.2，旧参数保持兼容。 |
| F01 | Portra 160NC/160VC/400NC/400VC，固定上游原资料、滤色表、目录及出处。 |
| F02 | **有意保留差异**：既有彩色胶片颗粒倍率不替换。Mac 新倍率与其新负片色彩/曝光模型共同校准；本轮未迁移该整体模型。新增四款采用自己的参考倍率。 |
| F03 | 自动/条带/泛光/斑点漏光、强度及独立随机种子。 |
| F04 | 独立片边灼烧与强度，和画面漏光分开。 |
| F05 | 135 全宽 72×36、120 裁切 65 mm KS 齿孔。 |
| F06 | Super 8、Super 16、35 mm 4-perf、65 mm 5/15-perf 片边；后两者为摄影负片片宽名称，对应原差异表中的 70 mm 放映规格家族。 |
| F07 | 富士红绿片边、齿孔间数据、日期扩散光晕；保留 Windows 旧日期默认曝光。 |
| F08 | 两张照片线性叠光、比例、各自解码/几何/曝光与独立观察；共用胶片及全局成片调色。使用 schema 2 `.spektradouble`，不按半格解释。 |
| F09 | 本机 PNG 水印库、多层次序、位置/旋转/大小/透明度，底层及成片两阶段；各输出共用原生合成。 |
| F10 | 胶片网格、厂商/名称筛选、收藏、当前单张照片的真实胶片效果缩略图。 |
| W01 | Windows `.spkcatalog` / `.spksession` 目录包、会话四类文件夹；JSON 清单，不与 Mac SQLite 图库互读。 |
| W02 | 项目、组、相册、收藏及层级。 |
| W03 | 星级、七色色标、关键词、日期/相机/镜头/类型筛选、搜索排序。 |
| W04 | 关联文件夹显式同步、离线保留、定位、重新关联；没有后台文件系统监听。 |
| W05 | 选择导入、引用/复制、路径及可选内容查重、最近导入；复制不覆盖已有文件。 |
| W06 | Capture One 只读数据库快照与会话文件夹导入、来源更新；无调色/蒙版转换、智能相册规则执行或写回。 |
| W07 | 虚拟变体，独立编辑/评级/色标/历史和导出身份，原件保持不变。 |
| W08 | 最多 256 步、32 MiB 的持久历史，切图/重启恢复、跳转与重做；损坏或未知版本停止覆盖。 |
| W09 | 命名调色预设、选组保存、应用、重命名、删除和本次运行最近删除恢复。 |
| W10 | 成片光线/曲线/色彩、场景曲线等分组复制，目标重新求解场景安置；另有显式蒙版复制组。不是跨照片全库撤销。 |
| W11 | 毫米尺寸观片台、移动/旋转/缩放、放大镜、散布与接触印样整理。 |
| W12 | 版面保存与 TIFF16/PNG/JPEG 海报、接触印样输出，原生完整成片排版、ICC/DPI；最多 200 张、64 MP、最长边 16384。 |
| W13 | 图库 CLI `library` 与 MCP `library_operation`，GUI 共用 Rust API 和现有访问开关/租约。 |
| W14 | 分类存储统计、显示缓存限额/清理、历史/外部读取临时副本清理；原件/工作副本/导出只统计，不自动删除。 |
| W15 | SPFC v2 全尺寸磁盘条带缓存、可见区域读取与画布细节补丁；复用既有容量上限，不承诺消除全部后台完整渲染。 |
| D01 | 独立 D3D11 scRGB 浮点 HDR 查看窗口、峰值、显示器跟随、缩放/平移/SDR 对比和 HDR 直方图。主 WebView 画布仍为 SDR。 |
| D02 | JPEG/HEIF 增益图 HDR 导出；从当前材料响应生成增益，SDR 基底保持普通软件可读。采用通用 Family A；未复刻 Mac 反转片专用 `scan_hdr`。 |
| D03 | SDR HEIF 输出，8 位 4:2:0 基底、ICC；实际编码器 Kvazaar/libheif，不依赖系统购买扩展。 |
| D04 | sRGB/Adobe RGB 超色域紫色格纹检查，仅影响画布，不能污染导出或缓存。 |
| D05 | 短边、像素量、12 MP 等尺寸、体积估算、导出网格/查看器；浏览照片不改变已选批次。估算不等于最终编码字节数。 |
| U01 | 图库、观片台、编辑入口与共享当前照片；保留 Windows 编辑布局，不逐项复刻 Mac 的模式导航。 |
| U02 | 工具上移/下移、顺序与折叠持久保存、布局重置。 |
| U03 | 深色/浅色/系统主题、独立画布背景。 |
| U04 | 简体中文、繁体中文、英文、日文及系统跟随；新增流程、原生 HDR 标题、存储标签同步本地化。底层第三方错误可能保留英文。 |
| U05 | 空格查看原图支持按住/切换，遵守输入框焦点；HDR 窗口也采用该偏好。 |
| U06 | 可选每日自动检查更新，默认关闭，只检查版本；不自动下载、安装或上传资料。 |

## Windows 处理边界

Windows 保留原有编码 ProPhoto RGB 成片工作空间。Mac 的新版工作空间、负片颜色恢复和渲染调度没有被整体移植，因此同名控件、相同数值不等于两平台逐像素相同。既有实测胶片/相纸资源不改写，新增材料保留来源与许可。

场景曲线直方图是测光分辨率上的真实处理采样，RGB、亮度各 64 箱；不改变场景安置的原始统计，也不改变材料探测或渲染状态。主预览、全尺寸、软打样、私有批处理和导出使用相同快照及原生处理阶段。HDR 软打样显示其 SDR 基底，超白高光须在 HDR 查看窗口或支持增益图的软件中查看。

自动蒙版识别 COCO 80 类物体：背景为选中识别区域的反相，并不保证识别任意风景主体或头发细节。模型概率结果与照片设置一起保存；后续打开和导出不需要重新推理。推理只注册 CPU 执行器、最多四个线程，关闭 ONNX Runtime 遥测；应用不下载模型或上传图像。

LCP 当前使用径向畸变部分，不宣称迁移全部色差/暗角模型。缺少焦距/拍摄距离等数据时采用可用标定边界，保存计算后的径向表，使以后配置库变化不改写照片外观。无法支持的内嵌相机数据明确报错。Capture One 真实用户目录、各型号镜头与 HDR 显示器的肉眼效果未纳入自动测试。

## 构建、依赖与许可

原有 Windows 构建链仍是 GNU/MinGW + CMake/Ninja/glslang、Rust/Tauri、Node；不需要 Swift、Xcode 或 Python 运行时。新增依赖可由 `engine/build-windows-alignment-deps.ps1` 构建，固定版本和 SHA-256，缺少缓存时默认失败；仅显式 `-Download` 下载公开依赖，无全局安装、PATH/注册表修改。

| 用途 | 固定依赖 | 随附位置/许可 |
|---|---|---|
| 自动蒙版 | ONNX Runtime 1.32.0、MaskRCNN-12 | `host/engine/inference/`；MIT、Apache-2.0 与第三方 notices |
| HDR/HEIF 编码 | libultrahdr 2.0.2、libheif `4a3f74b`、Kvazaar 2.3.2 | `host/engine/codecs/spk_hdr_codecs.dll`；Apache-2.0/MIT、LGPL、BSD/ISC 等原始文本 |
| LCP、C1、界面参考 | 固定 Mac 源码及 SpektraLab_library 公共实现 | 原 GPL 版权与 MIT 致谢保留；语言文本注明来源 |

编码桥接 DLL 隔离新版 libheif 增益图 API 与原有解码器。构建补丁存放 `engine/hdr-codecs/patches/`；不依赖隐藏的手工改动。主 CMake 使用 `SPEKTRALAB_HDR_CODEC_DLL`、`SPEKTRALAB_INFERENCE_DIR`，模型及 DLL 从同一最终目录加载。

ONNX Runtime 还需要微软 C++ 运行库。本机验收目录带有本机已存在、微软签名有效的四个运行库副本，置于 inference 目录，没有安装新的系统组件。构建脚本只在显式提供 `-VCRuntimeDirectory` 时复制并验证这些文件。以后对外分发须采用获得许可的 redist 来源并遵守微软条款；本地构建不构成发布授权。参考 [Microsoft 本地部署说明](https://learn.microsoft.com/en-us/cpp/windows/choosing-a-deployment-method) 和 [再分发条款说明](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files)。

自动验证范围、结果和人工验收边界见 [实施记录](windows-mac-alignment.md)。本轮没有创建提交、推送、发布或上传任何资料。

## Windows 桌面上游 v2 核对（2026-11-27）

上游 `Windows_Linux_v2` 在共同的 Windows 基线 `1aa6f4d` 上增加了 58 个提交，核对到 `b0337dcc`。这里按用户可见行为和本地代码入口评估这些提交。上游 v2 有自己的安装包、版本号与存储方案，本地继续维护 classic 便携版。[上游提交差异](https://github.com/JamesQiu2005/SpektraLab/compare/1aa6f4d8a8b01fc7e1347234d5ca7649bd944e94...b0337dcc5b5a99333b141a82702ad007b1198d84)

| 上游改动 | 本地现状及取舍 |
|---|---|
| RAW 解码器与样片回归 | 上游将 LibRaw 从 0.22.2 加补丁换到快照 `42f89c16`，并按样片比较打开、缩略图、方向及预期拒绝。本地固定 0.22.2，携带 Sony ARW 6 和 Canon CR3 补丁。替换前应在同一组相机原片上对照新旧解码器，记录新增支持和退化。[上游解码变更](https://github.com/JamesQiu2005/SpektraLab/commit/61aee26d91) · [本地补丁](../engine/third_party/libraw-arw6/README.md) |
| 预览、导出与主机退出 | 本地已有逐任务取消、缩略图队列暂停和关闭时等待主机退出。导出页会暂停导入预览，材料浏览器另有暂停全尺寸细化的入口。上游在打开导出面板时让正在进行的全尺寸细化让路，也按 Vulkan 设备选择预览分辨率。可先测大图尚在细化时打开导出的等待时间，再决定是否引入这两项。[上游导出优先级](https://github.com/JamesQiu2005/SpektraLab/commit/4690405011) · [本地调度](../desktop/src/state/session.ts) · [主机退出](../desktop/src-tauri/src/host.rs) |
| AMD 模糊调度与内存 | 上游将 AMD Vulkan 的模糊工作分批，并向调度器开放空闲资源回收。本地引擎会在切换帧等时机清理资源池，使用自己的显存预算与临时文件策略。AMD 变更需在 AMD 显卡上同时验证耗时、取消响应与成片数值。[上游 AMD 变更](https://github.com/JamesQiu2005/SpektraLab/commit/da760d1aa6) · [本地 Vulkan 后端](../engine/src/gpu/vulkan_gpu.cpp) |
| 胶片、相纸与拼接预览 | 本地胶片网格会渲染当前照片和对应相纸，已有可见项缓存。拼接照片会跳过该网格渲染，相纸栏以列表选材。上游可对同一底片预览多种相纸，也支持拼接。两项均可独立评估，无需更换窗口布局。[上游材料预览](https://github.com/JamesQiu2005/SpektraLab/commit/4d90fab43b) · [本地胶片网格](../desktop/src/panels/FilmBrowser.tsx) · [相纸列表](../desktop/src/panels/LeftRail.tsx) |
| 窗口、图库与设置 | 上游重做编辑、图库和导出工作区，由 Rust 调度器和单独的 `spklib-host` 提供会话与图库服务。本地使用现有的便携图库格式，设置已可定位 Data 和显示缓存目录。采用上游图库服务会涉及数据格式与发行组成，保留现有方案。[上游图库接入](https://github.com/JamesQiu2005/SpektraLab/commit/419b7ddf) · [本地图库](../desktop/src-tauri/src/library.rs) · [数据目录](../desktop/src/windows/StorageSettings.tsx) · [缓存目录](../desktop/src/windows/SettingsPages.tsx) |
| 构建、发行与升级 | 上游增加安装器、第二主机身份校验、界面基准和 Windows 原生检查。本地保留原生 MSVC 检查、源码与 SHA-256 校验，以及标准、完整离线两种便携 ZIP。上游 v2 alpha 的缓存偏好迁移仅适用于它自己的数据格式。本地可用的迁移路径记录在目标版本的发行说明。[Windows CI](../.github/workflows/desktop.yml) · [本地发行与迁移流程](../desktop/docs/WINDOWS-RELEASES.md) |
