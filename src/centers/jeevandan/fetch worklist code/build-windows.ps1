# Native Windows build; no changes to another hospital's installation.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Push-Location $PSScriptRoot
try {
    $releaseFiles = @('api-token.example.txt', 'config.txt', 'manage-startup.ps1', 'WINDOWS.md', 'Enable PC Startup.cmd', 'Enable Startup.cmd', 'Start Worklist.cmd', 'Stop Worklist.cmd', 'Check Status.cmd', 'Disable Startup.cmd')
    foreach ($required in @('main.py', 'utils\utils.py', 'requirements.txt', 'test_worklist.py', 'diagnose-startup.py', 'fixtures\fuji-worklist-query.json', 'fixtures\siemens-worklist-query.json') + $releaseFiles) {
        if (-not (Test-Path $required -PathType Leaf)) { throw "Incomplete source folder: missing $required." }
    }
    if (-not (Test-Path '.venv\Scripts\python.exe')) {
        & py -3 -m venv .venv
        if ($LASTEXITCODE -ne 0) { throw 'Could not create the Python environment.' }
    }
    $python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
    & $python -c 'import sys, struct; assert sys.version_info >= (3, 10), "Python 3.10+ is required"; assert struct.calcsize("P") == 8, "Use 64-bit Python for the Windows x64 package"'
    if ($LASTEXITCODE -ne 0) { throw 'Use Python 3.10 or newer, 64-bit, on Windows.' }
    & $python -m pip install -r requirements.txt pyinstaller==6.22.3
    if ($LASTEXITCODE -ne 0) { throw 'Build dependency installation failed.' }
    # Only synthetic HTTP/DICOM peers are used by the tests.
    & $python -m unittest discover -s . -p test_worklist.py -v
    if ($LASTEXITCODE -ne 0) { throw 'Worklist regressions failed; executable was not rebuilt.' }
    & $python -c 'import configparser; c=configparser.ConfigParser(); c.read("config.txt"); assert not c.get("jeevandan", "simulation_url", fallback="").strip(), "Remove the simulation URL before packaging"'
    if ($LASTEXITCODE -ne 0) { throw 'The release configuration still contains a simulation override.' }
    & $python -m PyInstaller --noconfirm --clean --onedir --noconsole --name JeevandanWorklist --distpath build/windows-package main.py
    if ($LASTEXITCODE -ne 0) { throw 'Windows executable build failed.' }
    $package = Join-Path $PSScriptRoot 'build\windows-package\JeevandanWorklist'
    Copy-Item $releaseFiles $package -Force
    if (Test-Path (Join-Path $package 'api-token.txt')) { throw 'Private token must not be included in a release package.' }
    New-Item -ItemType Directory -Force -Path dist | Out-Null
    # Stage only release files. Do not overwrite an installed config or bundle logs.
    Compress-Archive -Path $package -DestinationPath 'dist\JeevandanWorklist-Windows-x64.zip' -Force
    Write-Host "Ready: $package\JeevandanWorklist.exe"
    Write-Host "Portable ZIP: $PSScriptRoot\dist\JeevandanWorklist-Windows-x64.zip"
    Write-Host 'Copy the entire app folder, including _internal, to the worklist PC.'
} finally { Pop-Location }
