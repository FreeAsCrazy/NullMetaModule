#!/system/bin/sh

MODDIR=${0%/*}
KPM_PROC="/proc/VirtualFileSystem"
RULES_JSON="$MODDIR/data/rules.json"

# KPM 或规则文件不存在则直接退出
[ -e "$KPM_PROC" ] || exit 0
[ -f "$RULES_JSON" ] || exit 0

# 转义双引号和反斜杠，供 VFS 分词器使用
escape_dq() {
    printf '%s' "$1" | sed 's/[\\"]/\\&/g'
}

# 从单行 JSON 对象中取字符串字段
get_str() {
    printf '%s' "$1" | sed -n "s/.*\"$2\":\"\\([^\"]*\\)\".*/\\1/p"
}

# 从单行 JSON 对象中取原始字段
get_raw() {
    printf '%s' "$1" | sed -n "s/.*\"$2\":\\([^,}]*\\).*/\\1/p"
}

# 删除同键旧规则，忽略不存在
delete_rule() {
    original_path=$1
    uid=$2
    uid_except=$3
    original_esc=$(escape_dq "$original_path")
    [ -n "$uid" ] && uid_opt=" --uid $uid" || uid_opt=" --uid 0"
    [ -n "$uid_except" ] && uid_opt="$uid_opt --uid-except $uid_except"
    printf 'del%s "%s"\n' "$uid_opt" "$original_esc" > "$KPM_PROC" 2>/dev/null || true
    cat "$KPM_PROC" 2>/dev/null >/dev/null || true
}

# 写入一条 add 规则
add_rule() {
    mode=$1
    original_path=$2
    new_path=$3
    uid=$4
    uid_except=$5

    case "$mode" in
        merge) mode_opt="--merge" ;;
        replace) mode_opt="--replace" ;;
        hide) mode_opt="--hide" ;;
        *) return 0 ;;
    esac

    original_esc=$(escape_dq "$original_path")
    uid_opt=""
    [ -n "$uid" ] && uid_opt=" --uid $uid"
    [ -n "$uid_except" ] && uid_opt="$uid_opt --uid-except $uid_except"

    if [ "$mode" = "hide" ]; then
        printf 'add %s%s "%s"\n' "$mode_opt" "$uid_opt" "$original_esc" > "$KPM_PROC" 2>/dev/null || true
    else
        [ -n "$new_path" ] || return 0
        new_esc=$(escape_dq "$new_path")
        printf 'add %s%s "%s" "%s"\n' "$mode_opt" "$uid_opt" "$original_esc" "$new_esc" > "$KPM_PROC" 2>/dev/null || true
    fi
    cat "$KPM_PROC" 2>/dev/null >/dev/null || true
}

while IFS= read -r line; do
    action=$(get_str "$line" action)
    [ "$action" = "add" ] || continue

    mode=$(get_str "$line" mode)
    original_path=$(get_str "$line" original_path)
    new_path=$(get_str "$line" new_path)
    uid=$(get_raw "$line" uid)
    uid_except=$(get_raw "$line" uid_except)

    [ "$uid" = "null" ] && uid=""
    [ "$uid_except" = "null" ] && uid_except=""
    uid=${uid#\"}
    uid=${uid%\"}
    uid_except=${uid_except#\"}
    uid_except=${uid_except%\"}

    [ -n "$original_path" ] || continue
    case "$mode" in
        merge|replace)
            [ -n "$new_path" ] || continue
            ;;
        hide)
            ;;
        *)
            continue
            ;;
    esac
    if [ -n "$uid_except" ] && [ -z "$uid" ]; then
        continue
    fi

    delete_rule "$original_path" "$uid" "$uid_except"
    add_rule "$mode" "$original_path" "$new_path" "$uid" "$uid_except"
done < "$RULES_JSON"
