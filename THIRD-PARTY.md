# Windows 版的上游项目与第三方组件

## 胶片模拟从哪里来

Andrea Volpato 的 **spektrafilm**（原名 `agx-emulsion`）提供光谱胶片与印相模型、感光材料配置，以及由这些配置生成印相 LUT 的基础。Hanze Qiu 的 **SpektraLab** 将该模型移植到 C++/Metal，并实现了桌面暗房。本仓库在 SpektraLab 的 Windows/Linux 分支基础上开发，Windows 版使用 C++/Vulkan、LibRaw 和 Tauri。图库的部分数据结构参考了单独发布的 MIT 项目 SpektraLab_library。[spektrafilm](https://github.com/andreavolpato/spektrafilm) · [SpektraLab](https://github.com/JamesQiu2005/SpektraLab) · [图库参考版本](https://github.com/JamesQiu2005/SpektraLab_library/tree/f4aced84f483434f67c479c430abe157ce7e8ba5)

### 2026-11-26 至 27 日核对结果

| 核对对象 | Windows 源码中的结果 |
|---|---|
| spektrafilm 正式版与主线 | GitHub 最新正式标签为 `v0.3.3`，对应提交 `500bc429`。主线为 `3bb2c2d2`，领先该标签 5 个提交，其 Python 包已标记为 `0.3.4`。两处的 28 份基础配置完全相同。[正式版](https://github.com/andreavolpato/spektrafilm/releases/tag/v0.3.3) · [主线版本号](https://github.com/andreavolpato/spektrafilm/blob/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc/pyproject.toml) · [两版本之间的改动](https://github.com/andreavolpato/spektrafilm/compare/500bc429b7e93450ef228305c319dc03d8e185d1...3bb2c2d2801ff68b92019cf1dbcbb133d60832bc) |
| 本仓库的 28 份基础配置 | 比对 `engine/resources/profiles/` 与上游同名 JSON 的 Git 文件内容，20 份胶片一致。8 份印相材料只增加了 `data.edr_tone_map`，用于每种材料的扩展动态范围标定。该字段加入前的 8 份文件也和上游一致。各文件的 `metadata.version` 为 `0.3.2`，它记录的是配置版本。[上游配置](https://github.com/andreavolpato/spektrafilm/tree/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc/src/spektrafilm/data/profiles) · [本地材料变更说明](modern_UI/Spektrafilm/Spektrafilm/Resources/Licenses/Profiles-and-LUTs-CHANGELOG.txt) |
| Python 算法与工具 | Windows 的输出色域压缩默认使用 CAM16-UCS，LUT 模式会将拍摄曝光补偿归零、印相曝光设为 1，并关闭按整幅画面计算的高光增强。2026-11-27，Windows Vulkan 与公开 Python 主线在 0 EV、+1 EV 的 Portra 400 / Endura 色卡试印中，8 个色块中心的 RGB16 均一致，全图每个通道最多相差 1 个 16 位码值。上游 V-Log LUT 制作工具属于独立的视频工作流。[上游中灰修正](https://github.com/andreavolpato/spektrafilm/commit/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc) · [本地 LUT 参数](engine/src/core/params.cpp) · [色卡设置、复测方法与结果](engine/WINDOWS.md#a-print-against-public-spektrafilm) |
| SpektraLab 桌面上游 | 本地记录的功能移植基线是 Mac `2.4.1`（`f61769b`），包括四份 Portra NC/VC 产品配置。Mac 后来发布的 `2.4.2` 增加了 Sonoma 兼容与可选 LibRaw 解码器。Windows 已有自己的 LibRaw 路径，两个桌面版本独立发布。桌面上游另有 Windows v2 分支，已按功能核对从共同基线到 `b0337dcc` 的 58 个提交。[材料来源](engine/resources_product/NOTICE.md) · [桌面移植与 v2 核对](architecture/windows-final-alignment.md) · [Mac 2.4.2](https://github.com/JamesQiu2005/SpektraLab/releases/tag/spektralab-v2.4.2) |

相纸显影曲线、正片直扫黑白点、放大机柔光、Mallett 2019 光谱重建和可选色域算法已接入 Windows 编辑器。色域边界表取自上述固定主线，便携版直接读取烘焙数据。[参数与默认值](API-SPEC-callable-render-service.md#windows-photographic-simulation-controls) · [同一张 RAW 的两种色彩空间对照结果](engine/WINDOWS.md#one-raw-through-windows-and-official-spektrafilm) · [复测脚本](engine/tests/parity_upstream_photo.py)

## Windows 版使用的项目

| 用途 | 项目与许可依据 |
|---|---|
| 光谱标定数据 | 资源烘焙工具通过 spektrafilm 和 Colour（colour-science）取得标准观察者、光源、RGB 色彩空间、Mallett 光谱基与 Hanatos 数据，再将运行所需的常量写入引擎资源。Python 参考环境用于重新烘焙与数值对照。[资源生成器](engine/tools/bake_resources.py) · [资源署名说明](modern_UI/Spektrafilm/Spektrafilm/Resources/Licenses/Profiles-and-LUTs-CHANGELOG.txt) |
| 桌面界面、命令行 | React、Tauri、Vite、TypeScript、Radix UI、Zustand 等依赖由 npm 和 Cargo 锁文件固定。CLI/MCP 使用 Node.js。Windows 界面还使用 Microsoft WebView2，加载程序和系统运行时分别适用微软的分发条款。[npm 锁文件](desktop/package-lock.json) · [Cargo 锁文件](desktop/src-tauri/Cargo.lock) · [Node 许可](desktop/agent/licenses/node-v24.19.0-LICENSE.txt) · [运行库声明来源](license/windows-runtime-notices.json) |
| GPU、RAW 与镜头 | Vulkan-Headers、volk、stb、LibRaw 及 Sony ARW 补丁、Lensfun 和镜头数据库。Lensfun 的代码与标定数据各有许可，相关依赖包括 GLib、PCRE2、libffi 和 zlib。[随附源码及许可](engine/third_party/README.md) · [LibRaw 补丁来源](engine/third_party/libraw-arw6/README.md) · [镜头依赖清单](engine/cmake/lens-codecs-pins.json) |
| 图像、色彩与元数据 | libjpeg-turbo、libpng、zlib-ng、Little CMS、OpenEXR、Imath、libheif 和 libde265 负责图像输入输出与色彩转换。ExifTool 读取原片及 XMP 元数据，作者按 Perl 相同条款授权。[编解码器](engine/cmake/Codecs.cmake) · [输入依赖版本](engine/cmake/input-codecs-pins.json) · [ExifTool 原作者说明](https://github.com/exiftool/exiftool/blob/master/README) |
| HDR 与字体 | HDR 增益图使用 libultrahdr、libheif、Kvazaar 及随附补丁。片边文字使用 Liberation 和 DejaVu 字体。[HDR 构建与版本](engine/build-windows-alignment-deps.ps1) · [字体来源及许可](engine/resources_product/fonts/README.md) |
| 本地蒙版 | ONNX Runtime（MIT）执行六份权重。随包清单分别标明 Mask R-CNN（ONNX Model Zoo，Apache-2.0，另保留原实现 MIT）、SlimSAM 编码器和解码器（Apache-2.0）、Depth Anything V2 Small（Apache-2.0）、yakhyo 人脸解析和 UperNet ADE20K ONNX 转换（各自标注 MIT）。替换权重时应按具体模型文件核对授权。[逐文件来源、摘要和许可](engine/host/models/windows-smart-masks.json) · [原模型与转换说明](architecture/windows-offline-models.md) · [运行库声明](desktop/src-tauri/licenses/Windows-alignment-NOTICE.txt) |

**人脸模型的权重署名已核对到具体文件。** 完整离线包里的 `face-parser.onnx` 与 yakhyo 权重镜像的 `parsing_resnet18.onnx` 具有相同 SHA-256。作者在逐文件清单中将其来源许可列为 MIT，并说明这张表记录的是上游许可。该模型使用 CelebAMask-HQ 训练，数据集协议限制图像及衍生数据的商业使用。公开文件没有明确说明这一条如何适用于独立分发的训练后权重。商业再分发仍需核实这层权利关系。[作者的逐文件许可表](https://huggingface.co/yakhyo/uniface-weights#licenses) · [镜像文件摘要](https://huggingface.co/yakhyo/uniface-weights/blob/main/parsing_resnet18.onnx) · [训练说明](https://github.com/yakhyo/face-parsing#dataset) · [数据集协议](https://github.com/switchablenorms/CelebAMask-HQ#dataset-agreement)

## 分发时使用的许可证

- **应用和原生引擎沿用 GPL-3.0-or-later。** spektrafilm 和 SpektraLab 都在引用元数据中声明了这个许可。发布二进制时保留作者与修改声明，并给接收者提供该版本的完整对应源码和构建脚本。Windows 发布流程会从发行提交生成源码归档并与两个 ZIP 同批发布。静态链接的 LGPL 库还要按相应版本提供接收者重建或重新链接所需的材料。[spektrafilm 许可声明](https://github.com/andreavolpato/spektrafilm/blob/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc/CITATION.cff) · [项目许可](COPYING) · [GPL 第 5、6 节](https://spdx.org/licenses/GPL-3.0-or-later.html) · [LGPL 第 4 节](https://spdx.org/licenses/LGPL-3.0-only.html) · [发布流程](desktop/docs/WINDOWS-RELEASES.md)
- **spektrafilm 配置及派生 LUT 使用 CC BY-SA 4.0。** 分发这些文件或改编版本时，保留 Andrea Volpato 的署名、项目链接、许可证和修改说明。用户用它们处理的成片可以自行使用和商用。SpektraLab 产品材料的测量来源、推导和署名单独记录。[随包上游条款](license/SPEKTRAFILM_LICENSE.txt) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) · [产品材料来源](engine/resources_product/NOTICE.md)
- **第三方组件保留各自条款。** Windows 包的 `licenses/`、`host/licenses/` 和 `Models/` 包含对应声明。Microsoft Visual C++ Redistributable 和 WebView2 按各自授权分发。软件、字体、配置和模型的许可证分别核对。[Windows 打包清单](.github/scripts/windows-classic-files.txt) · [依赖声明归档](license/)
