#!/system/bin/sh
# Populate timezone data for the guest and align its timezone with the Android host.
# Usage: prepare-timezone.sh <guest_root> [zoneinfo_source]
#
# Context: the bundled Ubuntu rootfs lacks tzdata. Without TZ, glibc silently falls back to UTC,
# so tools such as date/python inside the container trail the host by 8 hours while Node (ICU) still reports the local zone.
# This script only ensures the guest has /usr/share/zoneinfo, writes /etc/timezone,
# and points /etc/localtime at the host timezone. stdout prints only the applied zone name; diagnostics go to stderr.
# Missing timezone data must not block container startup, so any failure warns and falls back to UTC.
set -u

root=${1:?missing guest root}
source_dir=${2:-}

warn() {
    echo "prepare-timezone: $*" >&2
}

# Accept only IANA timezone names; reject path traversal and unexpected characters.
valid_zone() {
    case "$1" in
        ''|.|..|/*|*/|*//*|*..*|*[!A-Za-z0-9_+/-]*) return 1 ;;
    esac
    return 0
}

# Use the Android system property as the host timezone.
host_zone() {
    command -v getprop >/dev/null 2>&1 || return 1
    _host_zone=$(getprop persist.sys.timezone 2>/dev/null || true)
    valid_zone "$_host_zone" || return 1
    printf '%s' "$_host_zone"
}

zone=$(host_zone 2>/dev/null || true)
if ! valid_zone "$zone"; then
    if [ -f "$root/etc/timezone" ] && [ ! -L "$root/etc/timezone" ]; then
        zone=$(cat "$root/etc/timezone" 2>/dev/null || true)
    fi
fi
if ! valid_zone "$zone"; then
    zone="UTC"
fi

zoneinfo="$root/usr/share/zoneinfo"

# -f follows symlinks, so dangling or directory entries are rejected.
has_zone() {
    [ -f "$zoneinfo/$1" ]
}

# Populate missing guest zoneinfo from the caller-provided directory or the offline tool package.
# Leave zoneinfo symlinks to the offline store intact, but only when their target is usable.
ensure_zoneinfo() {
    if [ -L "$zoneinfo" ]; then
        has_zone "$zone" || return 1
        return 0
    fi
    if [ -d "$zoneinfo" ] && has_zone "$zone"; then
        return 0
    fi
    for candidate in "$source_dir" "$root/opt/galiais-install-tools/current/usr/share/zoneinfo"; do
        [ -n "$candidate" ] || continue
        [ -d "$candidate" ] || continue
        [ -f "$candidate/UTC" ] || [ -f "$candidate/Etc/UTC" ] || continue
        [ -f "$candidate/$zone" ] || continue
        mkdir -p "$zoneinfo" 2>/dev/null || return 1
        if [ -L "$zoneinfo/$zone" ] && [ ! -e "$zoneinfo/$zone" ]; then
            rm -f "$zoneinfo/$zone" 2>/dev/null || true
        fi
        if cp -R "$candidate/." "$zoneinfo/" 2>/dev/null && has_zone "$zone"; then
            return 0
        fi
        warn "复制时区库失败：$candidate"
    done
    return 1
}

write_timezone_record() {
    mkdir -p "$root/etc" 2>/dev/null || return 1
    [ -d "$root/etc" ] && [ ! -L "$root/etc" ] || return 1
    [ ! -d "$root/etc/timezone" ] || return 1
    tmp_timezone="$root/etc/.timezone.$$"
    rm -f "$tmp_timezone" 2>/dev/null || true
    if ! printf '%s\n' "$1" >"$tmp_timezone" 2>/dev/null; then
        rm -f "$tmp_timezone" 2>/dev/null || true
        return 1
    fi
    chmod 644 "$tmp_timezone" 2>/dev/null || true
    if ! mv -f "$tmp_timezone" "$root/etc/timezone" 2>/dev/null; then
        rm -f "$tmp_timezone" 2>/dev/null || true
        return 1
    fi
    return 0
}

# Write the guest timezone record and default zone file; skip writing unchanged content.
apply_zone_files() {
    target="$zone"
    if ! has_zone "$target"; then
        if has_zone "UTC"; then
            target="UTC"
        else
            return 1
        fi
    fi
    mkdir -p "$root/etc" 2>/dev/null || return 1
    [ -d "$root/etc" ] && [ ! -L "$root/etc" ] || return 1
    if [ ! -f "$root/etc/timezone" ] || [ -L "$root/etc/timezone" ] || [ "$(cat "$root/etc/timezone" 2>/dev/null)" != "$target" ]; then
        write_timezone_record "$target" || return 1
    fi
    if [ "$(readlink "$root/etc/localtime" 2>/dev/null)" != "/usr/share/zoneinfo/$target" ]; then
        [ ! -d "$root/etc/localtime" ] || return 1
        tmp_localtime="$root/etc/.localtime.$$"
        rm -f "$tmp_localtime" 2>/dev/null || true
        if ! ln -s "/usr/share/zoneinfo/$target" "$tmp_localtime" 2>/dev/null; then
            rm -f "$tmp_localtime" 2>/dev/null || true
            return 1
        fi
        if ! mv -f "$tmp_localtime" "$root/etc/localtime" 2>/dev/null; then
            rm -f "$tmp_localtime" 2>/dev/null || true
            return 1
        fi
    fi
    zone="$target"
    return 0
}

# Record UTC and remove localtime when no zone data could be applied.
apply_utc_fallback() {
    if [ -d "$root/etc" ] && [ ! -L "$root/etc" ]; then
        if [ ! -f "$root/etc/timezone" ] || [ -L "$root/etc/timezone" ] || [ "$(cat "$root/etc/timezone" 2>/dev/null)" != "UTC" ]; then
            write_timezone_record "UTC" >/dev/null 2>&1 || true
        fi
        if [ -L "$root/etc/localtime" ] || { [ -e "$root/etc/localtime" ] && [ ! -d "$root/etc/localtime" ]; }; then
            rm -f "$root/etc/localtime" 2>/dev/null || true
        fi
    fi
}

if ! ensure_zoneinfo; then
    warn "时区库不可用，guest 将回退 UTC"
fi
if ! apply_zone_files; then
    warn "写入 guest 时区失败，guest 将回退 UTC"
    apply_utc_fallback
    zone="UTC"
fi
printf '%s\n' "$zone"
exit 0
