# Downloads sing-box (1.12.x) and wintun into ./cores  (run from project root)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Force cores | Out-Null

$h = @{ 'User-Agent' = 'ShieldVPN' }
if ($env:GH_TOKEN) { $h['Authorization'] = "Bearer $($env:GH_TOKEN)" }

$rel = $null
foreach ($page in 1..8) {
  $list = Invoke-RestMethod "https://api.github.com/repos/SagerNet/sing-box/releases?per_page=100&page=$page" -Headers $h
  if (-not $list -or $list.Count -eq 0) { break }
  $rel = $list | Where-Object { -not $_.prerelease -and $_.tag_name -like 'v1.12.*' } | Select-Object -First 1
  if ($rel) { break }
}
if (-not $rel) { throw 'sing-box 1.12.x release not found' }

$asset = $rel.assets | Where-Object { $_.name -match '-windows-amd64\.zip$' } | Select-Object -First 1
if (-not $asset) { throw "windows-amd64 asset not found in $($rel.tag_name)" }
Write-Host "Using sing-box $($rel.tag_name): $($asset.name)"

Invoke-WebRequest $asset.browser_download_url -OutFile sb.zip
Expand-Archive sb.zip sbx -Force
Copy-Item "sbx/*/*" cores/ -Force

Invoke-WebRequest "https://www.wintun.net/builds/wintun-0.14.1.zip" -OutFile wt.zip
Expand-Archive wt.zip wtx -Force
Copy-Item "wtx/wintun/bin/amd64/wintun.dll" cores/ -Force

Remove-Item sb.zip, wt.zip, sbx, wtx -Recurse -Force
Get-ChildItem cores
Write-Host "Cores ready"
