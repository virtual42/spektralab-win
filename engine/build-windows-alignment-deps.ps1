# Build optional Windows alignment dependencies inside the checkout only.
# Requires existing GNU C/C++, CMake, Ninja, Git and Windows tar on PATH.
# No installation, registry changes, PATH changes or upload. Downloads are opt-in.
[CmdletBinding()]
param(
    [string]$WorkDirectory = (Join-Path $PSScriptRoot '../build/deps/windows-alignment'),
    [string]$InputCodecPrefix = (Join-Path $PSScriptRoot '../build/deps/input-codecs/install'),
    [string]$JpegPrefix = (Join-Path $PSScriptRoot '../build/windows-release/engine/host/codec-install'),
    [string]$VCRuntimeDirectory = "",
    [string]$ToolchainFile,
    [switch]$RuntimeOnly,
    [switch]$Download,
    [ValidateRange(1,64)][int]$Jobs=2
)
$ErrorActionPreference='Stop'
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$work=[IO.Path]::GetFullPath($WorkDirectory)
$inputPrefix=[IO.Path]::GetFullPath($InputCodecPrefix).Replace('\','/')
$jpeg=[IO.Path]::GetFullPath($JpegPrefix).Replace('\','/')
$prefix=(Join-Path $work 'hdr-install').Replace('\','/')
$cross=@()
if($ToolchainFile){
    $cross=@("-DCMAKE_TOOLCHAIN_FILE=$([IO.Path]::GetFullPath($ToolchainFile))","-DCMAKE_FIND_ROOT_PATH=$prefix;$inputPrefix;$jpeg")
}
New-Item -ItemType Directory -Path $work -Force | Out-Null
function Run([string]$Command,[string[]]$Arguments){
    & $Command @Arguments
    if($LASTEXITCODE){throw "$Command failed ($LASTEXITCODE)."}
}
function Fetch([string]$Name,[string]$Url,[string]$Hash){
    $file=Join-Path $work $Name
    if(-not(Test-Path -LiteralPath $file)){
        if(-not $Download){throw "Missing $Name. Run with -Download to fetch pinned public dependencies."}
        Invoke-WebRequest -Uri $Url -OutFile $file
    }
    if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $Hash){throw "SHA-256 mismatch: $Name. Existing file was kept for inspection."}
    return $file
}
function UnpackTar([string]$Archive,[string]$Folder){
    $out=Join-Path $work $Folder
    if(-not(Test-Path -LiteralPath $out)){Run 'tar' @('-xf',$Archive,'-C',$work)}
    if(-not(Test-Path -LiteralPath $out)){throw "Archive did not contain $Folder"}
    return $out
}
function Patch([string]$Directory,[string]$File){
    & git -C $Directory apply --reverse --check $File 2>$null
    if($LASTEXITCODE -eq 0){return}
    Run 'git' @('-C',$Directory,'apply','--check',$File)
    Run 'git' @('-C',$Directory,'apply',$File)
}
function Build([string]$Source,[string]$Build,[string[]]$Options){
    Run 'cmake' (@('-S',$Source,'-B',$Build,'-G','Ninja','-DCMAKE_BUILD_TYPE=Release',"-DCMAKE_INSTALL_PREFIX=$prefix")+$cross+$Options)
    Run 'cmake' @('--build',$Build,'--parallel',"$Jobs")
    Run 'cmake' @('--install',$Build)
}
$uhdr=UnpackTar (Fetch 'libultrahdr-2.0.2.tar.gz' 'https://codeload.github.com/google/libultrahdr/tar.gz/refs/tags/v2.0.2' 'aa8d193bb887c348c419780511dd03b374f4e07af8812b6d3f80c8537cf1ef2c') 'libultrahdr-2.0.2'
$kvazaar=UnpackTar (Fetch 'kvazaar.tar.gz' 'https://github.com/ultravideo/kvazaar/releases/download/v2.3.2/kvazaar-2.3.2.tar.gz' 'ddd0038696631ca5368d8e40efee36d2bbb805854b9b1dda8b12ea9b397ea951') 'kvazaar-2.3.2'
$heif=UnpackTar (Fetch 'libheif-gainmap.tar.gz' 'https://codeload.github.com/strukturag/libheif/tar.gz/4a3f74bc593ebfc29becc1ed5dd0a61cc66d40e1' 'b497316d557b8a5683066b446dc0df500a6d19da36ecf03753f40f22ac4c05d3') 'libheif-4a3f74bc593ebfc29becc1ed5dd0a61cc66d40e1'
Patch $heif (Join-Path $uhdr 'cmake/patches/libheif_pr1503.patch')
Patch $uhdr (Join-Path $PSScriptRoot 'hdr-codecs/patches/uhdr-cmake-definitions.patch')
Patch $uhdr (Join-Path $PSScriptRoot 'hdr-codecs/patches/uhdr-kvazaar-chroma.patch')
Build $kvazaar (Join-Path $work 'kvazaar-build') @('-DBUILD_SHARED_LIBS=OFF','-DBUILD_KVAZAAR_BINARY=OFF','-DBUILD_TESTS=OFF','-DUSE_CRYPTO=OFF')
Build $heif (Join-Path $work 'heif-build') @("-DCMAKE_PREFIX_PATH=$prefix;$inputPrefix",'-DBUILD_SHARED_LIBS=OFF','-DENABLE_PLUGIN_LOADING=OFF','-DBUILD_TESTING=OFF','-DWITH_EXAMPLES=OFF','-DWITH_DOCS=OFF','-DWITH_GDK_PIXBUF=OFF','-DWITH_HEADER_COMPRESSION=OFF','-DWITH_EXPERIMENTAL_GAIN_MAP=ON','-DWITH_KVAZAAR=ON','-DWITH_KVAZAAR_PLUGIN=OFF','-DWITH_LIBDE265=ON','-DWITH_LIBDE265_PLUGIN=OFF','-DWITH_X265=OFF','-DWITH_AOM_DECODER=OFF','-DWITH_AOM_ENCODER=OFF','-DWITH_DAV1D=OFF','-DWITH_RAV1E=OFF','-DWITH_SvtEnc=OFF','-DWITH_FFMPEG_DECODER=OFF','-DWITH_OpenH264_DECODER=OFF','-DWITH_OpenJPEG_DECODER=OFF','-DWITH_OpenJPEG_ENCODER=OFF','-DWITH_OPENJPH_ENCODER=OFF','-DWITH_UVG266=OFF','-DWITH_VVDEC=OFF','-DWITH_VVENC=OFF','-DWITH_JPEG_DECODER=OFF','-DWITH_JPEG_ENCODER=OFF','-DWITH_LIBSHARPYUV=OFF','-DCMAKE_CXX_FLAGS=-DLIBDE265_STATIC_BUILD -DKVZ_STATIC_LIB')
Build $uhdr (Join-Path $work 'uhdr-build') @("-DCMAKE_PREFIX_PATH=$prefix;$jpeg;$inputPrefix",'-DBUILD_SHARED_LIBS=OFF','-DUHDR_BUILD_DEPS=OFF','-DUHDR_BUILD_EXAMPLES=OFF','-DUHDR_BUILD_TESTS=OFF','-DUHDR_ENABLE_GLES=OFF','-DUHDR_ENABLE_HEIF=ON','-DUHDR_ENABLE_INSTALL=ON','-DUHDR_WRITE_XMP=ON','-DCMAKE_CXX_FLAGS=-DWITH_EXPERIMENTAL_GAIN_MAP=1')
$bridge=Join-Path $work 'bridge-build'
Run 'cmake' (@('-S',(Join-Path $PSScriptRoot 'hdr-codecs'),'-B',$bridge,'-G','Ninja','-DCMAKE_BUILD_TYPE=Release',"-DCMAKE_PREFIX_PATH=$prefix;$jpeg")+$cross)
Run 'cmake' @('--build',$bridge,'--parallel',"$Jobs")
$ortZip=Fetch 'onnxruntime.zip' 'https://github.com/microsoft/onnxruntime/releases/download/v1.32.0/onnxruntime-win-x64-1.32.0.zip' 'aaa1d04fcf86bd31e84b90bc0cbde80e632bd0720dcc5d8ba05c4fe45c09d127'
$ort=Join-Path $work 'ort/onnxruntime-win-x64-1.32.0'
if(-not(Test-Path -LiteralPath $ort)){Expand-Archive -LiteralPath $ortZip -DestinationPath (Join-Path $work 'ort')}
$inference=Join-Path $work $(if($RuntimeOnly){'inference-runtime'}else{'inference'})
New-Item -ItemType Directory -Path $inference -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $ort 'lib/onnxruntime.dll') -Destination $inference
if(-not $RuntimeOnly){
    $catalog=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'host/models/windows-smart-masks.json') | ConvertFrom-Json
    $base=$catalog.models | Where-Object file -eq 'MaskRCNN-12.onnx'
    $model=Fetch $base.file $base.source $base.sha256
    Copy-Item -LiteralPath $model -Destination $inference
}
# Optional local deployment from an explicitly supplied, licensed redist source.
# Do not search/copy a developer's system files implicitly or install globally.
if($VCRuntimeDirectory){
    foreach($name in @('msvcp140.dll','msvcp140_1.dll','vcruntime140.dll','vcruntime140_1.dll')){
        $file=Join-Path $VCRuntimeDirectory $name
        if(-not(Test-Path -LiteralPath $file)){throw "Missing runtime file: $name"}
        $signature=Get-AuthenticodeSignature -LiteralPath $file
        if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation'){throw "Untrusted Microsoft runtime: $name"}
        Copy-Item -LiteralPath $file -Destination $inference
    }
}

Write-Output 'Local alignment dependencies built. Configure the main engine with:'
Write-Output "-DSPEKTRALAB_HDR_CODEC_DLL=$bridge/spk_hdr_codecs.dll"
Write-Output "-DSPEKTRALAB_INFERENCE_DIR=$inference"
