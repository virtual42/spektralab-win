# Windows 离线蒙版模型

免安装版在 CPU 上运行 ONNX Runtime。整目录移动时，请一并携带主程序旁的 `Models/` 和 `host/engine/`。智能选择首次使用时读取相应的本地权重。照片编辑、选区及预设保存在 `Data/`，显示缓存保存在 `Cache/`。打开已保存的蒙版、画笔修整和成片导出都使用已保存的灰度选区。

标准便携包只包含推理运行库。完整离线包另含以下六个权重，两者使用同一程序。在蒙版工具旁或「设置 → 内存 → 分类存储 → 离线蒙版模型」可以查看待下载体积，下载某项功能，或从已解压的离线包导入。新建或跨照片重算需要对应权重。已保存的选区、内嵌 GDepth、手工修整和导出可离线使用。

人物部位共需 231.18 MB，已经安装主体模型时只需再安装 53.21 MB。指定物体需要两个 SlimSAM 文件。下载和导入都校验大小与 SHA-256，写入完成后即可使用。便携版按需安装的权重在 `Models/`，升级可连同 `Data/` 一起复制。清理预览缓存只处理 `Cache/`。模型推理使用 CPU；照片预览和导出需要支持 Vulkan 计算的集成显卡或独立显卡。

## 完整离线包的权重

| 功能 | 文件 | 磁盘体积 | 来源与许可 |
|---|---|---:|---|
| 主体、整人、已检测物体 | `host/engine/inference/MaskRCNN-12.onnx` | 177.97 MB | 原 Windows 免安装版的 COCO Mask R-CNN，许可随原运行资源提供。[ONNX Models](https://github.com/onnx/models/tree/main/validated/vision/object_detection_segmentation/mask-rcnn) |
| 指定物体 | `Models/slimsam-encoder.onnx`、`slimsam-decoder.onnx` | 8.88 + 4.90 MB | SlimSAM-77-uniform，量化图像编码器与提示解码器，Apache-2.0。[原作者](https://github.com/czg1225/SlimSAM) · [ONNX 版本](https://huggingface.co/Xenova/slimsam-77-uniform) |
| 人物部位 | `Models/face-parser.onnx` | 53.21 MB | yakhyo 的 BiSeNet ResNet18。随包文件与作者镜像中的 `parsing_resnet18.onnx` 摘要一致，作者的逐文件表将来源许可列为 MIT。训练集 CelebAMask-HQ 的协议限制图像及衍生数据的商业使用，公开材料尚未明确其对权重的适用范围。[权重许可表](https://huggingface.co/yakhyo/uniface-weights#licenses) · [训练说明](https://github.com/yakhyo/face-parsing#dataset) · [数据集协议](https://github.com/switchablenorms/CelebAMask-HQ#dataset-agreement) |
| 风景 | `Models/landscape.onnx` | 238.43 MB | OpenMMLab UperNet ConvNeXt-Tiny 的 ADE20K 权重，JElvis 发布的 ONNX 转换。两个模型卡都标注 MIT。[原模型](https://huggingface.co/openmmlab/upernet-convnext-tiny) · [转换说明](https://huggingface.co/JElvis/upernet-convnext-tiny-ade-onnx) |
| 普通照片的相对深度 | `Models/depth-small.onnx` | 27.26 MB | Depth Anything V2 **Small**，量化 ONNX，Apache-2.0。[原作者](https://github.com/DepthAnything/Depth-Anything-V2) · [ONNX 版本](https://huggingface.co/onnx-community/depth-anything-v2-small) |

新增权重共 **332.68 MB**，磁盘体积使用十进制 MB。精确字节数、固定版本、来源与 SHA-256 在免安装目录 `Models/models.json`。项目中的来源清单位于 `engine/host/models/windows-smart-masks.json`。许可文本和风景模型卡随文件分发。基础 Mask R-CNN 的 SHA-256 为 `5bf940c124d9117f6fae350c4e0d46df180cbb01981832b35fdbed148078b946`。

## 本机实测

每项在新启动的 Release 主机进程中打开样图，计时从发出选择请求到收到选区，包括加载权重和产生选区。内存列是 Windows 报告的整个主机进程峰值工作集，含解码与渲染资源。每项一次，其他处理器、驱动和照片的耗时会不同。公开样图使用 scikit-image 的火箭与 NASA 宇航员人像。双人样图是同一张公开人像左右并排，便于检查另一侧有无被误选。[公开样图说明](https://scikit-image.org/docs/stable/api/skimage.data.html)

| 操作 | 耗时 | 峰值工作集 | 核对内容 |
|---|---:|---:|---|
| 火箭照片选天空 | 1.36 秒 | 685 MiB | 选区覆盖约 87.8% 画面 |
| 火箭照片估深 | 0.46 秒 | 292 MiB | 得到连续相对深度值 |
| 内嵌深度 JPEG | 0.03 秒 | 94 MiB | 读取已知近远方向的内嵌图 |
| 双人图选左、右面部 | 1.71／1.76 秒 | 666 MiB | 分别选择两侧的人脸并核对权重分布 |
| 双人图框选、点选、涂画 | 1.47–1.53 秒 | 约 1.85 GiB | 每种提示落在指定一侧，另一侧的覆盖量均小于指定侧的四分之一 |

## 选区的适用范围

- 人物编号从左至右。面部皮肤、眼、眉、唇和头发使用解析模型的类别。牙齿采用口腔区域内的亮度与色度，胡须采用下半脸的相对亮度。身体皮肤和衣物结合人物实例、脸部取样和解析类别。遮挡、侧脸、彩色灯光或肤色相近的衣服可能需要画笔修整。
- 天空、水、植被、山体、建筑、自然地面及人工地面使用 ADE20K 的类别组合。雪在地形选区内按亮度与中性色进一步筛选，浅色岩石容易误选。
- 内嵌深度支持 JPEG 中标准和扩展 XMP 的 Google GDepth（RangeLinear、RangeInverse）。处理时对齐照片方向，白近黑远。其他输入在开启估深时取得相对深度，数值适合选择距离区间。HEIC 辅助深度轨目前走普通照片估深路径。[GDepth 格式](https://developers.google.com/depthmap-metadata/encoding)
- 已保存的选区可以直接打开。缺少特定权重时，新建或跨照片重算会显示缺少的文件；放回相同版本后可重试。非常细的头发和树枝受分割模型输出分辨率限制，可用贴边画笔和边缘修整补充。
