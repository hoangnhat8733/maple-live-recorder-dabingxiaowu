#!/bin/zsh
set -euo pipefail
if [[ $# != 2 || ! -d "$1/Contents" ]]; then
  print -u2 '用法：build-mac.sh <Electron.app 路径> <目标 .app 路径>'
  exit 1
fi
runtime=${1:A}
target=${2:A}
source=${0:A:h}
if [[ -e "$target" ]]; then
  print -u2 '目标已存在，请指定新的 .app 路径。'
  exit 1
fi
ditto "$runtime" "$target"
resources="$target/Contents/Resources"
rm -f "$resources/default_app.asar"
mkdir "$resources/app"
for file in package.json main.js preload.js collector.js dashboard.html dashboard.css dashboard.js recorder.html recorder.js recorder-preload.js; do
  cp "$source/$file" "$resources/app/$file"
done
ditto "$source/农场素材" "$resources/app/农场素材"
if [[ -f "$source/LiveRecorder.icns" ]]; then
  cp "$source/LiveRecorder.icns" "$resources/electron.icns"
fi
for license in LICENSE LICENSES.chromium.html; do
  if [[ -f "${runtime:h}/$license" ]]; then
    cp "${runtime:h}/$license" "$resources/$license"
  fi
done
/usr/libexec/PlistBuddy -c 'Set :CFBundleDisplayName 直播录制' "$target/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleName 直播录制' "$target/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier local.quan.LiveRecorder' "$target/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleShortVersionString 1.0.0' "$target/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleVersion 1.0.0' "$target/Contents/Info.plist"
codesign --force --deep --sign - "$target"
codesign --verify --deep --strict "$target"
