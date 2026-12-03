# Pollos B3 — local release preflight. No uploads/deploys.
[CmdletBinding()]
param([switch]$Release)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
$temporarySecrets = @()
function Run-Checked([string]$program, [string[]]$arguments) {
    & $program @arguments
    if ($LASTEXITCODE -ne 0) { throw "$program failed (exit $LASTEXITCODE)." }
}
function Request-Value([string]$name, [string]$label) {
    $value = [Environment]::GetEnvironmentVariable($name, 'Process')
    if ([string]::IsNullOrWhiteSpace($value)) {
        $value = Read-Host $label
        if ([string]::IsNullOrWhiteSpace($value)) { throw "$name is required." }
        [Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
}
function Request-Secret([string]$name, [string]$label) {
    if ([string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($name, 'Process'))) {
        $secure = Read-Host $label -AsSecureString
        $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        try {
            $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
            if ([string]::IsNullOrEmpty($value)) { throw "$name is required." }
            [Environment]::SetEnvironmentVariable($name, $value, 'Process')
            $script:temporarySecrets += $name
        } finally {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
            $secure.Dispose()
        }
    }
}
try {
    foreach ($command in @('java','node')) {
        if (-not (Get-Command $command -ErrorAction SilentlyContinue)) { throw "Install $command first (JDK 17 / Node 22)." }
    }
    $sdk = $env:ANDROID_HOME
    if (-not $sdk) { $sdk = $env:ANDROID_SDK_ROOT }
    if (-not $sdk) { $sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
    if (-not (Test-Path (Join-Path $sdk 'platforms\android-36\android.jar'))) {
        throw 'Install Android SDK Platform 36 using Android Studio > SDK Manager.'
    }
    $env:ANDROID_HOME = $sdk
    $javaVersion = (& cmd /c 'java -version 2>&1' | Out-String)
    if ($javaVersion -notmatch 'version "17(\.|\")') {
        Write-Warning 'Android build is validated with JDK 17; set JAVA_HOME to JDK 17 before Release.'
    }
    Run-Checked 'java' @('-version')
    Run-Checked 'node' @('--version')
    Get-ChildItem 'app/src/main/assets' -Filter '*.js' | ForEach-Object {
        Run-Checked 'node' @('--check', $_.FullName)
    }
    Run-Checked 'node' @('--test','scripts/android-api-env.test.mjs','scripts/mobile-chat-agent-images.test.mjs','scripts/playstore-release.test.mjs')
    Run-Checked 'node' @('scripts/app-links-smoke.mjs')
    if (-not $Release) {
        Run-Checked '.\gradlew.bat' @('--no-daemon',':app:lintDebug',':app:assembleDebug')
        Write-Host 'Debug validation completed. Run physical acceptance tests before Release.'
        return
    }
    Request-Value 'B3_UPLOAD_KEYSTORE' 'Absolute path to existing upload keystore'
    Request-Value 'B3_UPLOAD_KEY_ALIAS' 'Upload key alias'
    Request-Value 'B3_PRIVACY_POLICY_URL' 'Public HTTPS privacy policy'
    Request-Value 'B3_ACCOUNT_DELETION_URL' 'Public HTTPS account/data deletion request page'
    Request-Value 'B3_GOOGLE_WEB_CLIENT_ID' 'Public Google Web OAuth client ID'
    if (-not (Test-Path $env:B3_UPLOAD_KEYSTORE -PathType Leaf)) { throw 'Upload keystore not found.' }
    foreach ($name in @('B3_PRIVACY_POLICY_URL','B3_ACCOUNT_DELETION_URL')) {
        $uri = [uri][Environment]::GetEnvironmentVariable($name, 'Process')
        if (-not $uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.IsLoopback) { throw "$name must be public HTTPS." }
        # Anonymous reachability check only. A 200 does not certify policy or deletion functionality.
        $result = Invoke-WebRequest -Uri $uri -UseBasicParsing -TimeoutSec 25
        if ($result.StatusCode -ne 200) { throw "$name did not return HTTP 200." }
    }
    if (-not (Get-Command jarsigner -ErrorAction SilentlyContinue)) { throw 'JDK jarsigner not found.' }
    Request-Secret 'B3_UPLOAD_STORE_PASSWORD' 'Keystore password'
    Request-Secret 'B3_UPLOAD_KEY_PASSWORD' 'Key password'
    if (-not (Get-Command keytool -ErrorAction SilentlyContinue)) { throw 'JDK keytool not found.' }
    Run-Checked 'keytool' @('-list','-keystore',$env:B3_UPLOAD_KEYSTORE,'-alias',$env:B3_UPLOAD_KEY_ALIAS,'-storepass:env','B3_UPLOAD_STORE_PASSWORD')
    Run-Checked '.\gradlew.bat' @('--no-daemon',':app:lintRelease',':app:assembleRelease',':app:bundleRelease')
    $bundle = Get-Item 'app/build/outputs/bundle/release/app-release.aab'
    # Inspect actual packaged dependencies, not just the Java source tree.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead($bundle.FullName)
    try {
        $nativeLibraries = @($archive.Entries | Where-Object { $_.FullName.EndsWith('.so', [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.FullName })
    } finally { $archive.Dispose() }
    if ($nativeLibraries.Count -eq 0) {
        Write-Host '16 KiB preflight: no native .so libraries found in the AAB.'
    } else {
        Write-Host 'Native libraries found; ELF LOAD alignment and generated APK alignment require verification:'
        $nativeLibraries | ForEach-Object { Write-Host $_ }
        $requires16KiBVerification = $true
        Write-Warning '16 KiB certification pending: verify native ELF segments and bundletool-generated APKs before publication.'
    }

    $verify = & jarsigner '-J-Duser.language=en' '-J-Duser.country=US' -verify $bundle.FullName 2>&1
    if ($LASTEXITCODE -ne 0 -or ($verify | Out-String) -notmatch '(?im)^\s*jar verified\.') { throw 'AAB signature verification failed.' }
    Get-FileHash $bundle.FullName -Algorithm SHA256
    Write-Host "Signed bundle: $($bundle.FullName)"
    if ($requires16KiBVerification) {
        throw 'AAB signature verified, but 16 KiB native-library certification is still pending. Do not upload this AAB to Google Play.'
    }
    Write-Host 'NOT published. Verify bundletool, 16 KiB, Firebase certificates, legal workflow and physical QA before uploading.'
} finally {
    foreach ($name in $temporarySecrets) {
        [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
    Pop-Location
}
