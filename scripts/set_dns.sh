#!/bin/bash
# The caller sets cwd to a private directory in the user's app data.
set -euo pipefail
export LC_ALL=C
umask 077
state=original-dns.v2
target=114.114.114.114

service_name() {
    [[ $1 =~ ^[a-zA-Z0-9_-]+$ ]] || return 1
    local name
    name=$(scutil <<<"show Setup:/Network/Service/$1" |
        awk '/^[[:space:]]*UserDefinedName : / {sub(/^[[:space:]]*UserDefinedName : /, ""); print; exit}') || return 1
    [[ -n $name ]] || return 1
    printf '%s\n' "$name"
}

# Validate the entire answer before treating an unfamiliar value as a user
# edit. A diagnostic (even "bad") must never cause the snapshot to be lost.
valid_servers() {
    awk '
        function ipv4(s, part, i) {
            if (split(s, part, /[.]/) != 4) return 0
            for (i = 1; i <= 4; i++)
                if (part[i] !~ /^[0-9]+$/ || length(part[i]) > 3 || part[i]+0 > 255) return 0
            return 1
        }
        function ipv6(s, part, i, n, compressed) {
            sub(/%[a-zA-Z0-9_-]+$/, "", s)
            if (s ~ /[.]/) {
                n = split(s, part, ":")
                if (!ipv4(part[n])) return 0
                sub(/[^:]+$/, "0:0", s)
            }
            if (s !~ /:/ || s ~ /:::|^:[^:]|[^:]:$/) return 0
            compressed = sub(/::/, ":", s)
            if (s ~ /::/) return 0
            sub(/^:/, "", s)
            sub(/:$/, "", s)
            n = split(s, part, ":")
            for (i = 1; i <= n; i++)
                if (part[i] !~ /^[a-fA-F0-9]+$/ || length(part[i]) > 4) return 0
            return compressed ? n < 8 : n == 8
        }
        !ipv4($0) && !ipv6($0) { exit 1 }
    '
}

read_dns() {
    local result
    result=$(networksetup -getdnsservers "$1") || return 1
    if [[ $result == "There aren't any DNS Servers set on $1." ]]; then
        echo empty
        return
    fi
    valid_servers <<< "$result" || return 1
    printf '%s\n' "$result"
}

restore_dns() {
    [[ -f $state ]] || return 0
    local uuid name current original
    local -a servers=()
    uuid=$(head -n 1 "$state")
    name=$(service_name "$uuid")
    original=$(tail -n +2 "$state")
    [[ $original == empty ]] || valid_servers <<< "$original" || return 1
    current=$(read_dns "$name") || return 1
    # A valid value different from our override belongs to the user or
    # another app. Release the snapshot without changing those settings.
    if [[ $current == "$target" && $current != "$original" ]]; then
        while IFS= read -r address; do
            servers+=("$address")
        done <<< "$original"
        networksetup -setdnsservers "$name" "${servers[@]}"
        current=$(read_dns "$name")
        [[ $current == "$original" ]] || return 1
    fi
    rm -- "$state"
}

if [[ ${1:-} == --restore ]]; then
    restore_dns
    exit 0
fi
[[ ${1:-} == "$target" ]] || exit 1

primary_service() {
    local reply
    reply=$(scutil <<<"show State:/Network/Global/$1") || {
        [[ $reply == "No such key" ]] || return 1
    }
    awk '/PrimaryService :/ {print $3; exit}' <<< "$reply"
}

uuid=$(primary_service IPv4)
if [[ -z $uuid ]]; then
    ipv6=$(primary_service IPv6)
    [[ $ipv6 =~ ^[a-zA-Z0-9_-]+$ ]] || exit 1
    # This override uses an IPv4 resolver. On an IPv6-only network release
    # any old override and leave the network's own resolver in place.
    restore_dns
    exit 0
fi
name=$(service_name "$uuid")
if [[ -f $state ]]; then
    saved=$(head -n 1 "$state")
    if [[ $saved == "$uuid" ]]; then
        # A config reload during TUN is not a new connection. Keep any
        # external edits until disconnect, when restore_dns releases state.
        read_dns "$name" >/dev/null
        exit 0
    fi
    restore_dns
fi
original=$(read_dns "$name")
[[ $original != "$target" ]] || exit 0
tmp=$(mktemp "./$state.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
printf '%s\n%s\n' "$uuid" "$original" > "$tmp"
mv -- "$tmp" "$state"
networksetup -setdnsservers "$name" "$target"
current=$(read_dns "$name")
[[ $current == "$target" ]]
