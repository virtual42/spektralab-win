# SpektraLab Windows 版

SpektraLab 是一款 Windows x64 便携数字暗房，使用 spektrafilm 光谱模型在显卡上模拟胶片显影和印相。打开一张 RAW，选好胶片，就能给同一张底片换相纸、调滤色，比较不同的印相效果。

![Windows 编辑器的分屏对比，左侧为原图，右侧为使用 Fujifilm X-Tra 400 胶片模拟的成片](screenshots/windows-editor-split-view.png)

[English](README.en.md) · [Windows 发行页](https://github.com/virtual42/spektralab-win/releases)

## 选择便携包

| Windows x64 压缩包 | 适用情况 |
|---|---|
| 标准版 `*-windows-x64-classic-portable.zip` | 下载量较小。在设置里按需下载蒙版模型，也可以从本地离线包导入。 |
| 完整离线版 `*-windows-x64-classic-offline-portable.zip` | 自带全部六个模型文件，适合断网环境下创建自动蒙版。 |

把**整个 ZIP** 解压到可写目录，双击 `spektralab.exe`。两个版本都需要 x64 Microsoft Edge WebView2 Evergreen Runtime，以及支持 Vulkan 的显卡和对应驱动。给离线电脑部署时，请预先准备这两项。[Windows 发布与验证流程](desktop/docs/WINDOWS-RELEASES.md)

## 做出第一张照片

想找一张照片试印，可以用阿波罗 8 号宇航员 Bill Anders 于 1968 年拍摄的《地出》。[从 NASA 下载示例照片](https://science.nasa.gov/resource/apollo-8s-iconic-earthrise/)

1. 把一张 RAW 或一个照片文件夹拖入窗口。也支持 TIFF、JPEG 和 PNG。RAW 能否解码取决于机型和压缩方式。
2. 在左栏的**材料**里选 **Kodak Portra 400** 胶片和 **Kodak Portra Endura** 相纸。调一档曝光，放大到 100% 看颗粒，再换一种相纸比较同一张底片的印相效果。
3. 打开**导出**，选 JPEG 配方，把输出色彩空间设为 **sRGB**，查看软打样后写入文件。需要 16 位母版时，选 TIFF 配方并指定输出色彩空间。

片边、日期后背和半格拼接可以组成整条胶片。局部蒙版可以自动生成，也可以用画笔手动绘制，用于显影前的曝光调整或印相后的成片调色。图库和观片台支持多选、成片对照和接触印样导出。CLI 和 MCP 自动化需要在设置中手动开启。

## Beta 版的编辑数据

每个 Beta 请解压到独立目录，保留旧程序及其 `Data/`，这样仍可用旧版打开编辑、导出照片。**迁移承诺从首个 Windows 稳定版生成的数据开始**。Beta 之间以及 Beta 到首个稳定版，支持哪些迁移路径以对应版本的发行说明为准。[Windows 发行说明](https://github.com/virtual42/spektralab-win/releases)

## 构建与贡献

Windows 版的维护与发布分支是 `spektralab-win`。桌面程序位于 `desktop/`，使用 React、TypeScript 和 Tauri。C++ 主机、Vulkan 着色器和色彩管线位于 `engine/`。[两种便携包的构建和验证](desktop/docs/WINDOWS-RELEASES.md) · [桌面 CI](.github/workflows/desktop.yml)

适合提交的内容包括源码、测试、构建脚本、依赖锁文件、引擎预烘焙资源和第三方许可。个人原片、编辑侧车、图库、个人会话截图、诊断包和便携用户数据留在本机。相机样片可放在 `samples-local/`，本机验收记录可放在 `work/`。提交前检查暂存文件清单和差异。[Git 忽略规则](.gitignore)

## 署名与开源许可

胶片与印相模型来自 Andrea Volpato 的 spektrafilm。桌面应用与原生引擎源自 Hanze Qiu 的 SpektraLab。[胶片模拟原项目](https://github.com/andreavolpato/spektrafilm) · [macOS 上游项目](https://github.com/JamesQiu2005/SpektraLab)

应用和原生引擎采用 **GPL-3.0-or-later**。Andrea Volpato 的 spektrafilm 配置及由其派生的印相 LUT 采用 **CC BY-SA 4.0**。SpektraLab 增加了印相高光标定与产品自有材料。用这些材料处理的成片仍归创作者。第三方库、字体、模型权重和平台运行库分别适用各自条款。[软件许可证](COPYING) · [配置与 LUT 许可证](license/SPEKTRAFILM_LICENSE.txt) · [上游版本核对与组件来源](THIRD-PARTY.md)
