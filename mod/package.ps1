# Builds dist/PlayerDB.zip, laid out so it can be unzipped straight into the game folder.
$ErrorActionPreference = 'Stop'
$project = Join-Path $PSScriptRoot 'PlayerDB.csproj'
$dist = Join-Path $PSScriptRoot '..\dist'

if ((Get-Content (Join-Path $PSScriptRoot 'Plugin.cs') -Raw) -match 'example\.workers\.dev') {
    Write-Warning 'DefaultApiUrl in Plugin.cs is still the placeholder. Do not release this build.'
}

dotnet build $project -c Release --nologo
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }

$stage = Join-Path $dist 'stage'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
$plugin = New-Item -ItemType Directory -Force (Join-Path $stage 'BepInEx\plugins\PlayerDB')
Copy-Item (Join-Path $PSScriptRoot 'bin\Release\netstandard2.1\PlayerDB.dll') $plugin
Compress-Archive -Path (Join-Path $stage 'BepInEx') -DestinationPath (Join-Path $dist 'PlayerDB.zip') -Force
Remove-Item $stage -Recurse -Force
Get-FileHash (Join-Path $dist 'PlayerDB.zip') -Algorithm SHA256
