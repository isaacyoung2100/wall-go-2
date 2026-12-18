# 從 card.html 截出分享預覽圖與 App 圖示，放到 public/（需要 Edge 與 Python Pillow）
#   powershell -ExecutionPolicy Bypass -File scripts/brand/render.ps1
$ErrorActionPreference = 'Stop'
$root = Resolve-Path "$PSScriptRoot/../.."
$out = Join-Path $root 'public'
New-Item -ItemType Directory -Force $out | Out-Null
$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { throw '找不到 Edge' }
$card = ([System.Uri](Join-Path $PSScriptRoot 'card.html')).AbsoluteUri
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) "wallgo-brand-$PID"

function Shot($url, $file, $w, $h) {
  $ErrorActionPreference = 'Continue'  # Edge 把進度寫到 stderr，PowerShell 5.1 會當成錯誤
  & $edge --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 `
    "--user-data-dir=$tmp" "--window-size=$w,$h" "--screenshot=$file" $url 2>$null | Out-Null
  Start-Sleep -Milliseconds 300
  if (-not (Test-Path $file)) { throw "截圖失敗：$file" }
}

Shot $card (Join-Path $out 'og.png') 1200 630
Shot "$card`?icon=1" (Join-Path $out 'icon-512.png') 512 512
Shot "$card`?icon=1&mask=1" (Join-Path $out 'icon-maskable-512.png') 512 512
python -c @"
from PIL import Image
import sys
out = sys.argv[1]
im = Image.open(out + '/icon-512.png').convert('RGB')
im.resize((192, 192), Image.LANCZOS).save(out + '/icon-192.png', optimize=True)
im.resize((180, 180), Image.LANCZOS).save(out + '/apple-touch-icon.png', optimize=True)
im.resize((48, 48), Image.LANCZOS).save(out + '/favicon.png', optimize=True)
for n in ('og.png', 'icon-512.png', 'icon-maskable-512.png'):
    Image.open(out + '/' + n).convert('RGB').save(out + '/' + n, optimize=True)
"@ $out
Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
Get-ChildItem $out -Filter *.png | Select-Object Name, Length
