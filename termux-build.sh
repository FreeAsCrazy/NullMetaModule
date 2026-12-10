#!/system/bin/sh
# 构建 VirtualFileSystemControl 的 APatch 元模块 ZIP。
#
# 源目录：apm/（对标 nomount/module/，本身就是成品布局）
# 产物：  <repo>/VirtualFileSystemControl_0.1-apm.zip
#
# 打包规则：
#   * apm/*.sh / module.prop 原样放入 ZIP 根
#   * apm/webroot/**         -> webroot/**
set -eu
cd "$(dirname "$0")"
root=$(pwd)
src="$root/apm"
out="$root/VirtualFileSystemControl_0.1-apm.zip"
stage="$root/.apm-build"

rm -rf "$stage"
rm -f "$out"
mkdir -p "$stage"

# 检查文件是否存在。
need() {
    [ -e "$1" ] || { echo "missing: $1" >&2; exit 1; }
}

need "$src/module.prop"
need "$src/metamount.sh"
need "$src/service.sh"
need "$src/webroot/index.html"
need "$src/webroot/app.js"
need "$src/webroot/app.css"
need "$src/webroot/layui/layui.js"
need "$src/webroot/layui/css/layui.css"
command -v zip >/dev/null 2>&1 || { echo "zip not found" >&2; exit 1; }

# 根目录脚本 + module.prop
for f in "$src"/*.sh; do
    [ -f "$f" ] || continue
    cp "$f" "$stage/"
done
cp "$src/module.prop" "$stage/"
cp -a "$src/webroot" "$stage/webroot"

# 权限
chmod 0755 "$stage"/*.sh
find "$stage/webroot" -type d -exec chmod 0755 {} +
find "$stage/webroot" -type f -exec chmod 0644 {} +

cd "$stage"
zip -r -9 -X "$out" . >/dev/null
cd "$root"
rm -rf "$stage"

[ -f "$out" ] || { echo "build failed" >&2; exit 1; }

# 校验 APatch 安装器要求的根布局
unzip -l "$out" | grep -q ' module.prop$' || { echo "module.prop not at zip root" >&2; exit 1; }
unzip -l "$out" | grep -q ' metamount.sh$' || { echo "metamount.sh missing from zip" >&2; exit 1; }
unzip -l "$out" | grep -q ' service.sh$' || { echo "service.sh missing from zip" >&2; exit 1; }
unzip -l "$out" | grep -q ' webroot/index.html$' || { echo "webroot/index.html missing from zip" >&2; exit 1; }

size=$(wc -c < "$out" | tr -d ' ')
sha=$(sha256sum "$out" | awk '{print $1}')
echo "built: $out"
echo "size: $size"
echo "sha256: $sha"
