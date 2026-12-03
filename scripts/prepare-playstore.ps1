# Pollos B3 — local release preflight. No uploads/deploys.
[CmdletBinding()]
param([switch]$Release, [string]$BundletoolJar = "$env:USERPROFILE\PollosB3-Tools\bundletool-all-1.18.3.jar")
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
$temporarySecrets = @()
$signingNames = @('B3_UPLOAD_KEYSTORE','B3_UPLOAD_KEY_ALIAS','B3_UPLOAD_STORE_PASSWORD','B3_UPLOAD_KEY_PASSWORD')
$originalSigning = @{}
foreach ($name in $signingNames) { $originalSigning[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }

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
        foreach ($name in $signingNames) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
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
        $archive = [System.IO.Compression.ZipFile]::OpenRead($bundle.FullName)
        try {
            foreach ($entry in $archive.Entries) {
                if ($entry.FullName -notmatch '/lib/(arm64-v8a|x86_64)/[^/]+\.so$') { continue }
                $memory = New-Object System.IO.MemoryStream
                $stream = $entry.Open()
                try { $stream.CopyTo($memory); $bytes = $memory.ToArray() } finally { $stream.Dispose(); $memory.Dispose() }
                if ($bytes.Length -lt 64 -or $bytes[0] -ne 127 -or $bytes[1] -ne 69 -or $bytes[2] -ne 76 -or $bytes[3] -ne 70 -or $bytes[4] -ne 2 -or $bytes[5] -ne 1) { throw "Unsupported ELF64 header: $($entry.FullName)" }
                $offset = [BitConverter]::ToUInt64($bytes, 32)
                $size = [BitConverter]::ToUInt16($bytes, 54)
                $count = [BitConverter]::ToUInt16($bytes, 56)
                if ($size -lt 56 -or $count -eq 0 -or $offset -gt $bytes.Length -or ($offset + [long]$size * $count) -gt $bytes.Length) { throw "Invalid ELF program headers: $($entry.FullName)" }
                $loads = 0
                for ($i = 0; $i -lt $count; $i++) {
                    $p = [int]($offset + $i * $size)
                    if ([BitConverter]::ToUInt32($bytes, $p) -ne 1) { continue }
                    $loads++
                    $alignment = [BitConverter]::ToUInt64($bytes, ($p + 48))
                    $fileOffset = [BitConverter]::ToUInt64($bytes, ($p + 8))
                    $virtualAddress = [BitConverter]::ToUInt64($bytes, ($p + 16))
                    if ($alignment -lt 16384 -or ($alignment -band ($alignment - 1)) -ne 0 -or ($fileOffset % 16384) -ne ($virtualAddress % 16384)) { throw "16 KiB ELF LOAD alignment failed: $($entry.FullName), alignment=$alignment" }
                }
                if ($loads -eq 0) { throw "No ELF LOAD segments: $($entry.FullName)" }
                Write-Host "PASS: 16 KiB ELF LOAD alignment: $($entry.FullName)"
            }
        } finally { $archive.Dispose() }


    }

    $verify = & jarsigner '-J-Duser.language=en' '-J-Duser.country=US' -verify $bundle.FullName 2>&1
    if ($LASTEXITCODE -ne 0 -or ($verify | Out-String) -notmatch '(?im)^\s*jar verified\.') { throw 'AAB signature verification failed.' }
    Get-FileHash $bundle.FullName -Algorithm SHA256
    Write-Host "Signed bundle: $($bundle.FullName)"
    if (-not (Test-Path $BundletoolJar -PathType Leaf)) { throw 'Bundletool missing; install official bundletool 1.18.3 or supply -BundletoolJar.' }
    $BundletoolJar = (Resolve-Path $BundletoolJar).Path
    Run-Checked 'java' @('-jar',$BundletoolJar,'validate',"--bundle=$($bundle.FullName)")
    $config = & java -jar $BundletoolJar dump config "--bundle=$($bundle.FullName)"
    if ($LASTEXITCODE -ne 0) { throw 'Bundletool dump config failed.' }
    if ($nativeLibraries.Count -gt 0 -and ($config | Out-String) -notmatch 'PAGE_ALIGNMENT_16K') { throw 'AAB does not request 16 KiB alignment.' }
    $zipalign = Join-Path $sdk 'build-tools\36.0.0\zipalign.exe'
    if (-not (Test-Path $zipalign -PathType Leaf)) { throw 'Install Android Build Tools 36.0.0.' }
    $work = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Path $work | Out-Null
    try {
        foreach ($mode in @('universal','default')) {
            $apks = Join-Path $work "$mode.apks"
            Run-Checked 'java' @('-jar',$BundletoolJar,'build-apks',"--bundle=$($bundle.FullName)","--output=$apks","--mode=$mode")
            $archive = [System.IO.Compression.ZipFile]::OpenRead($apks)
            try {
                $entries = @($archive.Entries | Where-Object { $_.FullName.EndsWith('.apk') })
                if ($entries.Count -eq 0) { throw 'No APKs generated.' }
                foreach ($entry in $entries) {
                    $apk = Join-Path $work 'check.apk'
                    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$apk,$true)
                    Run-Checked $zipalign @('-c','-P','16','4',$apk)
                    Write-Host "PASS: 16 KiB APK alignment: $($entry.FullName)"
                }
            } finally { $archive.Dispose() }
        }
    } finally { Remove-Item -LiteralPath $work -Recurse -Force }
    Write-Host 'PASS: static 16 KiB checks. Runtime QA and publication approval remain mandatory.'
    Write-Host 'NOT published. Verify bundletool, 16 KiB, Firebase certificates, legal workflow and physical QA before uploading.'
} finally {
    foreach ($name in $signingNames) {
        [Environment]::SetEnvironmentVariable($name, $originalSigning[$name], 'Process')
    }
    Pop-Location
}
