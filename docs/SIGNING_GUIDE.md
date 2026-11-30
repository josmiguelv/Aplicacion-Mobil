# Firma segura y AAB

No compartir contraseña, keystore ni clave privada en chat, GitHub o logs. Guardar copia cifrada fuera del repo y designar custodio. Si ya existe upload key, reutilizarla; no crear otra sin verificar.

En PowerShell, con JDK17 y keytool en PATH:
```powershell
$dir = Join-Path $env:USERPROFILE 'PollosB3-Keys'
New-Item -ItemType Directory -Force $dir | Out-Null
$key = Join-Path $dir 'pollosb3-upload.jks'
if (Test-Path $key) { throw 'Ya existe una clave; verificar y reutilizar.' }
keytool -genkeypair -v -keystore $key -storetype JKS -alias pollosb3-upload -keyalg RSA -keysize 2048 -validity 10000
```
El comando solicita contraseña e identidad interactivamente. Configurar datos reales del titular. Para un nuevo app usar Play App Signing gestionado por Google, conservar upload key propia.

Variables locales: B3_UPLOAD_KEYSTORE (ruta absoluta), B3_UPLOAD_STORE_PASSWORD, B3_UPLOAD_KEY_ALIAS, B3_UPLOAD_KEY_PASSWORD, B3_GOOGLE_WEB_CLIENT_ID (público), B3_PRIVACY_POLICY_URL, B3_ACCOUNT_DELETION_URL. No poner contraseñas en comandos -P ni en .env versionado. El script solicita contraseñas ocultas si no están en el entorno y las limpia al terminar. Usar terminal privada. No publicar desde Android Studio con firma debug.

```powershell
$env:B3_UPLOAD_KEYSTORE = Join-Path $env:USERPROFILE 'PollosB3-Keys\pollosb3-upload.jks'
$env:B3_UPLOAD_KEY_ALIAS = 'pollosb3-upload'
# Ingresar las URLs públicas reales y el OAuth Web Client ID en el entorno, o en el prompt del script.
.\scripts\prepare-playstore.ps1 -Release
```
Resultado esperado: app/build/outputs/bundle/release/app-release.aab. Verificar firma con jarsigner -verify, certificado con keytool -printcert -jarfile <aab>, SHA-256 de archivo. El script no sube ni distribuye.

Registrar huellas públicas SHA-1/SHA-256 de upload y firma de app de Play en Firebase Authentication (Google), obtener google-services.json actualizado de Firebase si corresponde. No registrar/compartir claves privadas. En Play Console > Integridad de la app se obtiene la huella del certificado de distribución. Comprobar App Links / assetlinks.json y login en el canal interno. Un APK firmado con clave distinta no actualiza una instalación debug; usar otro dispositivo o exportar datos de prueba autorizados antes de desinstalar. No borrar datos de pedidos reales.
