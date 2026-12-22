param(
    [string]$PluginDir,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

if (-not $PluginDir) {
    $documents = [Environment]::GetFolderPath("MyDocuments")
    $kicadDocuments = if ($env:KICAD_DOCUMENTS_HOME) { $env:KICAD_DOCUMENTS_HOME } else { Join-Path $documents "KiCad" }
    $PluginDir = Join-Path $kicadDocuments "11.0\plugins\ez-lcsc2kicad"
}

$sourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$files = @("plugin.json", "requirements.txt", "ezlcsc_plugin.py")

New-Item -ItemType Directory -Force -Path $PluginDir | Out-Null

foreach ($file in $files) {
    $source = Join-Path $sourceDir $file
    $destination = Join-Path $PluginDir $file
    if ((Test-Path $destination) -and -not $Force) {
        $existing = Get-Content -Raw $destination
        $incoming = Get-Content -Raw $source
        if ($existing -ne $incoming) {
            Copy-Item -Force $source $destination
        }
    } else {
        Copy-Item -Force $source $destination
    }
}

Write-Host "Installed EZ LCSC2KiCAD KiCad plugin to $PluginDir"
Write-Host "Restart KiCad 11, wait for the plugin environment to be created, then use the EZ LCSC2KiCAD toolbar action in the Schematic Editor."
