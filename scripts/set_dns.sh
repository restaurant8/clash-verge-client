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

read_dns() {
    local result address
    result=$(networksetup -getdnsservers "$1") || return 1
    if [[ $result == "There aren't any DNS Servers set on $1." ]]; then
        echo empty
        return
    fi
    # Unknown output or a diagnostic is never equivalent to DHCP defaults.
    while IFS= read -r address; do
        [[ $address =~ ^[0-9a-fA-F:.]+(%[a-zA-Z0-9_-]+)?$ ]] || return 1
    done <<< "$result"
    printf '%s\n' "$result"
}

restore_dns() {
    [[ -f $state ]] || return 0
    local uuid name current original
    local -a servers=()
    uuid=$(head -n 1 "$state")
    name=$(service_name "$uuid")
    original=$(tail -n +2 "$state")
    [[ -n $original ]] || return 1
    current=$(read_dns "$name")
    if [[ $current != "$original" ]]; then
        # Do not overwrite external changes made after the snapshot.
        [[ $current == "$target" ]] || return 1
        while IFS= read -r address; do
            [[ $address == empty || $address =~ ^[0-9a-fA-F:.]+(%[a-zA-Z0-9_-]+)?$ ]] || return 1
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

uuid=$(scutil <<<"show State:/Network/Global/IPv4" |
    awk '/PrimaryService :/ {print $3; exit}')
name=$(service_name "$uuid")
if [[ -f $state ]]; then
    saved=$(head -n 1 "$state")
    if [[ $saved == "$uuid" && $(read_dns "$name") == "$target" ]]; then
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
