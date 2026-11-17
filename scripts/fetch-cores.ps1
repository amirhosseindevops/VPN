# Downloads sing-box (1.12.x) and wintun into ./cores  (run from project root)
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

# Light request: list only the v1.12.* tags, newest first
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
Get-ChildItem cores
Write-Host 'Cores ready'
