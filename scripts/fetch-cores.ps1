# Downloads every tool the app bundles into ./cores  (run from project root)
#   - sing-box 1.12.x + wintun.dll   (required)   VLESS, VMess, Trojan, Shadowsocks, Hysteria, TUIC, AnyTLS, SSH, WireGuard...
#   - OpenVPN MSI installer          (optional)   installed silently by the app the first time OpenVPN is used
#   - v2ray-plugin                   (optional)   Shadowsocks plugin
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Force cores | Out-Null

$h = @{ 'User-Agent' = 'Parvaz' }
if ($env:GH_TOKEN) { $h['Authorization'] = "Bearer $($env:GH_TOKEN)" }

function Get-Api($url) {
  for ($i = 1; $i -le 6; $i++) {
    try { return Invoke-RestMethod $url -Headers $h -TimeoutSec 60 }
    catch {
      Write-Host "API attempt $i failed: $($_.Exception.Message)"
      if ($i -eq 6) { throw }
      Start-Sleep -Seconds (5 * $i)
    }
  }
}
function Get-File($url, $out) {
  for ($i = 1; $i -le 5; $i++) {
    try { Invoke-WebRequest $url -OutFile $out -TimeoutSec 300; return }
    catch {
      Write-Host "Download attempt $i failed: $($_.Exception.Message)"
      if ($i -eq 5) { throw }
      Start-Sleep -Seconds (5 * $i)
    }
  }
}

# ---------------- sing-box (required) ----------------
$refs = Get-Api 'https://api.github.com/repos/SagerNet/sing-box/git/matching-refs/tags/v1.12.'
$tags = @($refs | ForEach-Object { $_.ref -replace '^refs/tags/', '' } |
  Where-Object { $_ -match '^v1\.12\.\d+$' } |
  Sort-Object { [version]($_.TrimStart('v')) } -Descending)
if ($tags.Count -eq 0) { throw 'no v1.12.x tags found' }

$asset = $null
foreach ($tag in $tags) {
  try { $rel = Get-Api "https://api.github.com/repos/SagerNet/sing-box/releases/tags/$tag" } catch { continue }
  $asset = $rel.assets | Where-Object { $_.name -match '-windows-amd64\.zip$' } | Select-Object -First 1
  if ($asset) { Write-Host "Using sing-box $tag : $($asset.name)"; break }
}
if (-not $asset) { throw 'windows-amd64 asset not found' }

Get-File $asset.browser_download_url 'sb.zip'
Expand-Archive sb.zip sbx -Force
Copy-Item "sbx/*/*" cores/ -Force

Get-File 'https://www.wintun.net/builds/wintun-0.14.1.zip' 'wt.zip'
Expand-Archive wt.zip wtx -Force
Copy-Item 'wtx/wintun/bin/amd64/wintun.dll' cores/ -Force
Remove-Item sb.zip, wt.zip, sbx, wtx -Recurse -Force

# ---------------- OpenVPN installer (optional but important) ----------------
function Get-OpenVpnMsi {
  # 0) a file you put in the repo wins:  vendor/openvpn.msi
  if (Test-Path 'vendor/openvpn.msi') { Copy-Item 'vendor/openvpn.msi' 'cores/openvpn.msi' -Force; Write-Host 'Bundled OpenVPN installer: vendor/openvpn.msi'; return $true }
  $bases = @('https://swupdate.openvpn.org/community/releases/', 'https://build.openvpn.net/downloads/releases/')
  # 1) read the directory listing of the official download hosts
  foreach ($base in $bases) {
    try {
      $html = (Invoke-WebRequest $base -TimeoutSec 60).Content
      $all = @([regex]::Matches($html, 'OpenVPN-(\d+\.\d+\.\d+)-I(\d+)-amd64\.msi') | ForEach-Object {
        [pscustomobject]@{ Name = $_.Value; Ver = [version]$_.Groups[1].Value; Rev = [int]$_.Groups[2].Value } })
      $pick = $all | Where-Object { $_.Ver.Major -eq 2 -and $_.Ver.Minor -eq 6 } | Sort-Object Ver, Rev -Descending | Select-Object -First 1
      if (-not $pick) { $pick = $all | Sort-Object Ver, Rev -Descending | Select-Object -First 1 }
      if ($pick) { Get-File ($base + $pick.Name) 'cores/openvpn.msi'; Write-Host "Bundled OpenVPN installer: $($pick.Name) from $base"; return $true }
    } catch { Write-Host "OpenVPN listing failed: $base : $($_.Exception.Message)" }
  }
  # 2) probe likely file names (2.6.x, newest first)
  foreach ($base in $bases) {
    $netErr = 0
    foreach ($patch in 30..5) {
      foreach ($rev in 1..5) {
        $name = ('OpenVPN-2.6.{0}-I{1:000}-amd64.msi' -f $patch, $rev)
        try {
          $r = Invoke-WebRequest ($base + $name) -Method Head -TimeoutSec 15
          $netErr = 0
          if ($r.StatusCode -eq 200) { Get-File ($base + $name) 'cores/openvpn.msi'; Write-Host "Bundled OpenVPN installer: $name from $base"; return $true }
        } catch {
          if ($_.Exception.Response) { $netErr = 0 } else { $netErr++ }
          if ($netErr -ge 3) { break }
        }
      }
      if ($netErr -ge 3) { break }
    }
  }
  return $false
}
try {
  if (-not (Get-OpenVpnMsi)) {
    Write-Warning 'Could not download the OpenVPN installer. The app will try to download it on first use; or put OpenVPN-2.6.x-amd64.msi at vendor/openvpn.msi in the repository.'
  }
} catch { Write-Warning "OpenVPN step skipped: $($_.Exception.Message)" }

# ---------------- Vazirmatn font (optional, nicer Persian text) ----------------
try {
  $rel = Get-Api 'https://api.github.com/repos/rastikerdar/vazirmatn/releases/latest'
  $a = $rel.assets | Where-Object { $_.name -match '\.zip$' } | Select-Object -First 1
  if ($a) {
    Get-File $a.browser_download_url 'vf.zip'
    Expand-Archive vf.zip vfx -Force
    New-Item -ItemType Directory -Force assets | Out-Null
    $w = Get-ChildItem vfx -Recurse -Filter '*.woff2' | Where-Object { $_.Name -match 'wght' } | Select-Object -First 1
    $t = Get-ChildItem vfx -Recurse -Filter '*.ttf' | Where-Object { $_.Name -match 'wght' } | Select-Object -First 1
    if ($w) { Copy-Item $w.FullName 'assets/Vazirmatn.woff2' -Force; Write-Host 'Bundled Vazirmatn (woff2)' }
    if ($t) { Copy-Item $t.FullName 'assets/Vazirmatn.ttf' -Force; Write-Host 'Bundled Vazirmatn (ttf)' }
    Remove-Item vf.zip, vfx -Recurse -Force
  }
} catch { Write-Warning "Font step skipped: $($_.Exception.Message)" }

# ---------------- v2ray-plugin for Shadowsocks (optional) ----------------
try {
  $rel = Get-Api 'https://api.github.com/repos/shadowsocks/v2ray-plugin/releases/latest'
  $a = $rel.assets | Where-Object { $_.name -match 'windows-amd64.*\.tar\.gz$' } | Select-Object -First 1
  if ($a) {
    Get-File $a.browser_download_url 'v2.tar.gz'
    New-Item -ItemType Directory -Force v2x | Out-Null
    tar -xzf v2.tar.gz -C v2x
    $exe = Get-ChildItem v2x -Filter '*.exe' | Select-Object -First 1
    if ($exe) { Copy-Item $exe.FullName 'cores/v2ray-plugin.exe' -Force; Write-Host 'Bundled v2ray-plugin' }
    Remove-Item v2.tar.gz, v2x -Recurse -Force
  }
} catch { Write-Warning "v2ray-plugin step skipped: $($_.Exception.Message)" }

Get-ChildItem cores
Write-Host 'Cores ready'
