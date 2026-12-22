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
$files = @("plugin.json", "requirements.txt", "ezlcsc_plugin.py", "register_kicad_project.py", "icon.png")
$directories = @("icons", "app", "chrome-extension")

New-Item -ItemType Directory -Force -Path $PluginDir | Out-Null

foreach ($file in $files) {
    $source = Join-Path $sourceDir $file
    if (Test-Path $source) {
        Copy-Item -Force $source (Join-Path $PluginDir $file)
    }
}

foreach ($directory in $directories) {
    $source = Join-Path $sourceDir $directory
    if (Test-Path $source) {
        $destination = Join-Path $PluginDir $directory
        if (Test-Path $destination) {
            Remove-Item -Recurse -Force $destination
        }
        Copy-Item -Recurse -Force $source $destination
    }
}

Write-Host "Installed EZ LCSC2KiCAD KiCad plugin to $PluginDir"
Write-Host "Restart KiCad 11, wait for the plugin environment to be created, then use the EZ LCSC2KiCAD toolbar action in the Schematic Editor."
