#!/system/bin/sh

# /data/adb/modules/VirtualFileSystemControl
MODDIR=${0%/*}
# /data/adb/modules
MODULES_DIR=${MODDIR%/*}
# 控制节点
KPM_PROC="/proc/VirtualFileSystem"


# 控制节点不存在，直接退出
[ -e "$KPM_PROC" ] || exit 0

# 后面会遍历所有非自身且未禁用、未待卸载、未跳过挂载、未待更新的模块，只处理 system/vendor 等真实根目录存在的普通子目录，并把其中每个普通文件通过 add --merge 写入 /proc/VirtualFileSystem
for mod in "$MODULES_DIR"/*; do
    [ -d "$mod" ] && [ "$mod" != "$MODDIR" ] || continue
    [ -f "$mod/disable" ] || [ -f "$mod/remove" ] || [ -f "$mod/skip_mount" ] || [ -f "$mod/update" ] && continue
    for mod_dir in "$mod"/*; do
        [ -d "$mod_dir" ] && [ ! -L "$mod_dir" ] || continue
        part_name=${mod_dir##*/}
        [ "$part_name" = "data" ] && continue
        [ -d "/$part_name" ] && [ ! -L "/$part_name" ] || continue
        find "$mod_dir" -type f 2>/dev/null | while IFS= read -r f; do
            [ -f "$f" ] || continue
            printf 'add --merge "/%s%s" "%s"\n' "$part_name" "${f#"$mod_dir"}" "$f" > "$KPM_PROC" 2>/dev/null || true
        done
    done
done
