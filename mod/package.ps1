$ErrorActionPreference = 'Stop'
$project = Join-Path $PSScriptRoot 'PlayerDB.csproj'
$dist = Join-Path $PSScriptRoot '..\dist'

dotnet build $project -c Release --nologo
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }

$stage = Join-Path $dist 'stage'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
$plugin = New-Item -ItemType Directory -Force (Join-Path $stage 'BepInEx\plugins\PlayerDB')
Copy-Item (Join-Path $PSScriptRoot 'bin\Release\netstandard2.1\PlayerDB.dll') $plugin
Copy-Item (Join-Path $PSScriptRoot '..\LICENSE') $plugin
# Compress-Archive in Windows PowerShell writes backslash paths, which break the zip format.
& "$env:SystemRoot\System32\tar.exe" -a -cf (Join-Path $dist 'PlayerDB.zip') -C $stage BepInEx
if ($LASTEXITCODE -ne 0) { throw 'Zip failed.' }
Remove-Item $stage -Recurse -Force
Get-FileHash (Join-Path $dist 'PlayerDB.zip') -Algorithm SHA256
