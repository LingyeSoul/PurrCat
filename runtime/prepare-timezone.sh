#!/system/bin/sh
# Populate timezone data for the guest and align its timezone with the Android host.
# Usage: prepare-timezone.sh <guest_root> [zoneinfo_source]
#
# Context: the bundled Ubuntu rootfs lacks tzdata. Without TZ, glibc silently falls back to UTC,
# so tools such as date/python inside the container trail the host by 8 hours while Node (ICU) still reports the local zone.
# This script only ensures the guest has /usr/share/zoneinfo, writes /etc/timezone,
# and points /etc/localtime at the host timezone. stdout prints only the final zone name; diagnostics go to stderr.
# Missing timezone data must not block container startup, so any failure only warns and falls back to UTC.
set -u

root=${1:?missing guest root}
source_dir=${2:-}

warn() {
    echo "prepare-timezone: $*" >&2
}

# Accept only IANA timezone names; reject path traversal and unexpected characters.
valid_zone() {
    case "$1" in
        ''|.|..) return 1 ;;
        /*|*/../*|*/..|*..*) return 1 ;;
        *[!A-Za-z0-9_+/-]*) return 1 ;;
    esac
    return 0
}

# Use the Android system property as the host timezone.
host_zone() {
    command -v getprop >/dev/null 2>&1 || return 1
    zone=$(getprop persist.sys.timezone 2>/dev/null || true)
    valid_zone "$zone" || return 1
    printf '%s' "$zone"
}

zone=""
if host_zone >/dev/null 2>&1; then
    zone=$(host_zone 2>/dev/null || true)
fi
if ! valid_zone "$zone"; then
    zone=$(cat "$root/etc/timezone" 2>/dev/null || true)
fi
if ! valid_zone "$zone"; then
    zone="UTC"
fi

zoneinfo="$root/usr/share/zoneinfo"

has_zone() {
    [ -f "$zoneinfo/$1" ] || [ -L "$zoneinfo/$1" ]
}

# Populate missing guest zoneinfo from the offline tool package or the caller-provided directory; leave symlinks to the offline store intact.
ensure_zoneinfo() {
    if [ -L "$zoneinfo" ]; then
        return 0
    fi
    if [ -d "$zoneinfo" ] && has_zone "$zone"; then
        return 0
    fi
    for candidate in "$source_dir" "$root/opt/galiais-install-tools/current/usr/share/zoneinfo"; do
        [ -n "$candidate" ] || continue
        [ -d "$candidate" ] || continue
        [ -f "$candidate/UTC" ] || [ -f "$candidate/Etc/UTC" ] || continue
        mkdir -p "$zoneinfo" 2>/dev/null || return 1
        if cp -R "$candidate/." "$zoneinfo/" 2>/dev/null; then
            return 0
        fi
        warn "复制时区库失败：$candidate"
        return 1
    done
    return 1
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
    if [ ! -f "$root/etc/timezone" ] || [ "$(cat "$root/etc/timezone" 2>/dev/null)" != "$target" ]; then
        printf '%s\n' "$target" >"$root/etc/timezone" 2>/dev/null || return 1
    fi
    if [ "$(readlink "$root/etc/localtime" 2>/dev/null)" != "/usr/share/zoneinfo/$target" ]; then
        rm -f "$root/etc/localtime" 2>/dev/null || true
        ln -sfn "/usr/share/zoneinfo/$target" "$root/etc/localtime" 2>/dev/null || return 1
    fi
    zone="$target"
    return 0
}

ensure_zoneinfo || warn "时区库不可用，guest 将回退 UTC"
apply_zone_files || warn "写入 guest 时区失败，guest 将回退 UTC"
printf '%s\n' "$zone"
exit 0
