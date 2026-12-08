# ----------------------------------------------------------------------------
# Bootstrap a clean Windows-11 system for RStudio development.
#
# Run this from an Administrator PowerShell prompt after enabling scripts
# via 'Set-ExecutionPolicy Unrestricted -force'.
#
# See README.md for more details.
# ----------------------------------------------------------------------------

# Set to $false to keep downloads after installing; helpful for debugging script
$DeleteDownloads = $true

function Test-Administrator {
    [CmdletBinding()]
    $user = [Security.Principal.WindowsIdentity]::GetCurrent();
    (New-Object Security.Principal.WindowsPrincipal $user).IsInRole([Security.Principal.WindowsBuiltinRole]::Administrator)
}

function Invoke-DownloadFile {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$url,

        [Parameter(Mandatory = $true)]
        [string]$output
    )
    Write-Verbose "Downloading from $url to $output"
    try {
        Invoke-WebRequest -Uri $url -OutFile $output -ErrorAction Stop
        Write-Verbose "Download completed successfully"
    }
    catch {
        Write-Error "Download failed: $_"
    }
}

function Install-ChocoPackageIfMissing {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)]
        [string]$PackageName,

        [Parameter(Mandatory=$true)]
        [string]$TestCommand
    )

    if (!(Get-Command $TestCommand -ErrorAction SilentlyContinue)) {
        Write-Host "$TestCommand not found, installing $PackageName via chocolatey..."
        choco install -y $PackageName
    } else {
        Write-Host "$TestCommand already installed, skipping $PackageName installation"
    }
}

##############################################################################
# script execution starts here
##############################################################################
If (-Not (Test-Administrator)) {
    Write-Host "Error: Must run this script as Administrator"
    exit
}
if ($PSVersionTable.PSVersion.Major -lt 5) {
    Write-Host "Error: Requires PowerShell 5.0 or newer"
    exit
}

# Installation instructions borrowed from:
#
#   https://learn.microsoft.com/en-us/visualstudio/install/build-tools-container?view=vs-2022
#
# If you need to add (or change) the components installed here, use:
#
#   https://learn.microsoft.com/en-us/visualstudio/install/workload-component-id-vs-community?view=vs-2022
#
# to look up the associated component name.
#
# Note that we use this tool to install Visual Studio's build tools, as well as the
# required Windows 10 SDK, as chocolatey doesn't seem to provide the versions we need.
#

# Install a pinned release of the VS 2026 Build Tools (18.7.3). Fixed-version
# bootstrapper URLs for other releases are published at:
#
#   https://learn.microsoft.com/en-us/visualstudio/releases/2026/release-history
#
# Note that VS 2026 replaced the versioned 'vs/<version>/release' aka.ms URLs
# with channel-based URLs (e.g. 'vs/stable/vs_buildtools.exe') that always
# track the latest release; use a fixed-version bootstrapper to stay pinned.
# Beware that unknown aka.ms links silently redirect to a Bing HTML page,
# which fails later with 'The system cannot execute the specified program.'
#
# Keep this pinned version in sync with docker/jenkins/Dockerfile.windows.
$VsBuildToolsUrl = 'https://download.visualstudio.microsoft.com/download/pr/4037ccca-d103-412b-a678-bc0aa164315e/07b09afd416dc05c781f171c881c23e42907eeb8d812fa1d2993dffb9323c869/vs_BuildTools.exe'

# Download the Build Tools bootstrapper.
Invoke-DownloadFile $VsBuildToolsUrl vs_buildtools.exe

# Install Build Tools. For whatever reason, this fails when we try to install
# into C:/Program Files (x86), so just use the "regular" C:/Program Files.
Write-Host "Installing Visual Studio Build Tools..."
$installArgs = @(
    '--quiet', '--wait', '--norestart', '--nocache',
    '--installPath', '"C:/Program Files/Microsoft Visual Studio/2026/BuildTools"',
    '--add', 'Microsoft.VisualStudio.Workload.VCTools',
    '--add', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '--add', 'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
    '--add', 'Microsoft.VisualStudio.Component.Windows11SDK.26100'
)
$vsProcess = Start-Process -FilePath ".\vs_buildtools.exe" -ArgumentList $installArgs -Wait -NoNewWindow -PassThru
if ($vsProcess.ExitCode -ne 0) {
    Write-Error "Visual Studio Build Tools installation failed with exit code $($vsProcess.ExitCode)"
    exit
}

# Try testing the build tools. You might see some telemetry errors here;
# they can apparently be ignored.
Write-Host "Testing VsDevCmd.bat..."
$vsDevCmdPath = "C:\Program Files\Microsoft Visual Studio\2026\BuildTools\Common7\Tools\VsDevCmd.bat"
if (Test-Path $vsDevCmdPath) {
    Push-Location "C:\Program Files\Microsoft Visual Studio\2026\BuildTools\Common7\Tools"
    cmd /c "VsDevCmd.bat -clean_env -no_logo && VsDevCmd.bat -arch=x86 -startdir=none -host_arch=x86 -no_logo && echo -- Testing VsDevCmd.bat -- success"
    Pop-Location
    Write-Host "Build tools verification completed"
} else {
    Write-Warning "VsDevCmd.bat not found at expected path, skipping verification"
}

# Clean up.
if ($DeleteDownloads -and (Test-Path "vs_buildtools.exe")) {
    Remove-Item vs_buildtools.exe -Force -ErrorAction SilentlyContinue
}

# install R
if (-Not (Test-Path -Path "C:\R")) {
    $RSetupPackage = "C:\R-3.6.3-win.exe"
    if (-Not (Test-Path -Path $RSetupPackage)) {
        Invoke-DownloadFile https://rstudio-buildtools.s3.amazonaws.com/R/R-3.6.3-win.exe $RSetupPackage -Verbose
    } else {
        Write-Host "Using previously downloaded R installer"
    }
    Write-Host "Installing R..."
    $rProcess = Start-Process $RSetupPackage -Wait -ArgumentList '/VERYSILENT /DIR="C:\R\R-3.6.3\"' -PassThru
    if ($rProcess.ExitCode -ne 0) {
        Write-Error "R installation failed with exit code $($rProcess.ExitCode)"
        exit
    }
    if ($DeleteDownloads) { Remove-Item $RSetupPackage -Force -ErrorAction SilentlyContinue }
    $rBinPath = 'C:\R\R-3.6.3\bin\x64\'
    $env:path += ";$rBinPath"
    $machinePath = [Environment]::GetEnvironmentVariable('Path', [System.EnvironmentVariableTarget]::Machine)
    if ($machinePath -notlike "*$rBinPath*") {
        [Environment]::SetEnvironmentVariable('Path', "$machinePath;$rBinPath", [System.EnvironmentVariableTarget]::Machine)
    }
} else {
    Write-Host "C:\R already exists, skipping R installation"
}

# install the ARM64 R that make-package.bat arm64 builds the ARM64 rsession against; checked on its own bin\R.dll,
# so a machine with R 3.6.3 still gets it and a half-finished install is redone
$RArm64Home = "C:\R\R-4.4.0-arm64"
if (-Not (Test-Path -Path "$RArm64Home\bin\R.dll")) {
    $RArm64Zip = "C:\R-4.4.0-win-arm64.zip"
    if (Test-Path -Path $RArm64Home) { Remove-Item $RArm64Home -Recurse -Force }
    if (-Not (Test-Path -Path $RArm64Zip)) {
        Invoke-DownloadFile https://rstudio-buildtools.s3.amazonaws.com/R/R-4.4.0-win-arm64.zip $RArm64Zip -Verbose
    } else {
        Write-Host "Using previously downloaded ARM64 R zip"
    }
    Write-Host "Installing the ARM64 R..."
    Expand-Archive -Path $RArm64Zip -DestinationPath $RArm64Home
    if (-Not (Test-Path -Path "$RArm64Home\bin\R.dll")) {
        # remove both, so the next run downloads and unpacks again
        Remove-Item $RArm64Home -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item $RArm64Zip -Force -ErrorAction SilentlyContinue
        Write-Error "ARM64 R installation failed: no bin\R.dll in $RArm64Home"
        exit
    }
    if ($DeleteDownloads) { Remove-Item $RArm64Zip -Force -ErrorAction SilentlyContinue }
} else {
    Write-Host "$RArm64Home already has R, skipping ARM64 R installation"
}

# install chocolatey
Invoke-Expression ((New-Object System.Net.WebClient).DownloadString('https://chocolatey.org/install.ps1'))
refreshenv

# install some deps via chocolatey
choco install -y cmake --installargs 'ADD_CMAKE_TO_PATH=""System""' --fail-on-error-output
refreshenv
choco install -y temurin17
choco install -y -i ant
choco install -y 7zip
choco install -y ninja
choco install -y nsis
choco install -y python313
choco install -y strawberryperl
choco install -y jq
Install-ChocoPackageIfMissing -PackageName "git" -TestCommand "git"

# cpack (an alias from chocolatey) and cmake's cpack conflict.
# Newer choco doesn't have this so don't fail if not found
$ChocoCPack = 'C:\ProgramData\chocolatey\bin\cpack.exe'
if (Test-Path $ChocoCPack) { Remove-Item -Force $ChocoCPack }

Write-Host "-----------------------------------------------------------"
Write-Host "Core dependencies successfully installed. Next steps:"
Write-Host "(1) Start a non-administrator Command Prompt"
Write-Host "(2) git clone https://github.com/rstudio/rstudio"
Write-Host "(3) change working dir to rstudio\dependencies\windows"
Write-Host "(4) install-dependencies.cmd"
Write-Host "-----------------------------------------------------------"
