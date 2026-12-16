#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
[[ "$(uname -s)/$(uname -m)" == Darwin/arm64 || "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" == 1 ]] || { echo "需要 Apple 芯片 Mac"; exit 1; }
base="$HOME/Library/Application Support/WikiGuard"
bin="$base/bin/wikiguard"
label=io.github.louiseliu.wikiguard
domain="gui/$(id -u)"
job="$domain/$label"
plist="$HOME/Library/LaunchAgents/$label.plist"
cmd=${1:-help}
client=${2:-}
fail(){ echo "$*" >&2; exit 1; }
loaded(){ launchctl print "$job" >/dev/null 2>&1; }
download(){
  mkdir -p "$base/bin"
  tmp=$(mktemp "$base/bin/.install.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  if [[ -n "${WIKIGUARD_BINARY:-}" ]]; then
    cp "$WIKIGUARD_BINARY" "$tmp"
  else
    curl -fsSL --retry 3 --connect-timeout 12 --max-time 150 https://github.com/louiseliu/wikiguard/releases/download/v0.2.0/wikiguard-darwin-arm64 -o "$tmp"
  fi
  [[ "$(shasum -a 256 "$tmp" | awk '{print $1}')" == "$(cat SHA256)" ]] || fail "安装包校验失败"
  chmod 700 "$tmp"
  mv -f "$tmp" "$bin"
}
ensure_binary(){
  if [[ ! -x "$bin" ]]; then
    download
  elif [[ "$(shasum -a 256 "$bin" | awk '{print $1}')" != "$(cat SHA256)" ]]; then
    fail "检测到不同版本，请先检查已安装的 WikiGuard"
  fi
}
start(){
  if ! loaded; then
    for port in 8380 8381; do
      if /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then fail "端口 $port 已使用。请检查旧服务，不会自动终止进程。"; fi
    done
    mkdir -p "$(dirname "$plist")"
    plutil -create xml1 "$plist"
    plutil -insert Label -string "$label" "$plist"
    plutil -insert ProgramArguments -array "$plist"
    plutil -insert ProgramArguments.0 -string "$bin" "$plist"
    plutil -insert ProgramArguments.1 -string -background "$plist"
    plutil -insert ProgramArguments.2 -string -open=false "$plist"
    plutil -insert ProgramArguments.3 -string "-data=$base" "$plist"
    plutil -insert RunAtLoad -bool YES "$plist"
    plutil -insert KeepAlive -bool YES "$plist"
    plutil -insert StandardErrorPath -string "$base/service.log" "$plist"
    launchctl bootstrap "$domain" "$plist"
  fi
  for i in {1..30};do
    if [[ -s "$base/admin.key" ]] && [[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 http://127.0.0.1:8381/mcp || true)" == 401 ]];then return;fi
    sleep 0.3
  done
  fail "启动失败，请检查 $base/service.log"
}
case "$cmd" in
  setup|connect|check)
    [[ "$client" == codex || "$client" == workbuddy ]] || fail "请选择 codex 或 workbuddy"
    if [[ "$cmd" == check ]];then exec "$bin" check "$client";fi
    if [[ "$cmd" == setup && $# -gt 2 ]];then
      [[ $# == 3 && "$3" == /* && -d "$3" && "$3" != / && ! "$3" -ef "$HOME" ]] || fail "仅接受一个专用 Wiki 绝对目录"
    fi
    ensure_binary
    if [[ "$cmd" == connect ]];then exec "$bin" connect "$client";fi
    start
    "$bin" pair "$client" "${@:3}"
    ;;
  server) ensure_binary;start;;
  start) [[ -x "$bin" ]] || fail "请先安装";start;;
  stop) if loaded;then launchctl bootout "$job";fi;rm -f "$plist" "$base/admin.key";;
  admin) exec "$bin" admin;;
  *) fail "用法：bash install.sh setup codex|workbuddy [绝对目录]，connect/check codex|workbuddy，server/start/stop/admin";;
esac
