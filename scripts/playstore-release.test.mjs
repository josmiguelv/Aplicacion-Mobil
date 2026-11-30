import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const gradle=read('app/build.gradle'), root=read('build.gradle'), wrapper=read('gradle/wrapper/gradle-wrapper.properties');
const manifest=read('app/src/main/AndroidManifest.xml'), java=read('app/src/main/java/com/integrab2g/pollosb3/MainActivity.java'), js=read('app/src/main/assets/app.js');
test('API 36 release candidate and permanent application identity',()=>{
  assert.match(gradle,/compileSdk 36/);
  assert.match(gradle,/targetSdk 36/);
  assert.match(gradle,/minSdk 24/);
  assert.match(gradle,/applicationId 'com\.integrab2g\.pollosb3'/);
  assert.match(gradle,/versionCode 23/);
  assert.match(root,/8\.10\.1/);
  assert.match(wrapper,/gradle-8\.11\.1-bin\.zip/);
});
test('publishable builds require private local signing and public legal configuration',()=>{
  assert.match(gradle,/signingConfigs\.uploadRelease/);
  assert.match(gradle,/debuggable false/);
  assert.match(gradle,/if \(!hasSigning\) throw new GradleException/);
  assert.match(gradle,/if \(!privacyUrl \|\| !deletionUrl\) throw new GradleException/);
  assert.match(gradle,/B3_UPLOAD_STORE_PASSWORD/);
  assert.match(gradle,/B3_GOOGLE_WEB_CLIENT_ID/);
});
test('WebView and API 35+ insets protections are present',()=>{
  assert.match(java,/setWebContentsDebuggingEnabled\(BuildConfig\.DEBUG\)/);
  assert.match(java,/if \(Build\.VERSION\.SDK_INT >= 26\) settings\.setSafeBrowsingEnabled\(true\)/);
  assert.match(java,/setAllowFileAccess\(false\)/);
  assert.match(java,/MIXED_CONTENT_NEVER_ALLOW/);
  assert.match(java,/WindowInsets\.Type\.ime\(\)/);
  assert.match(manifest,/android:usesCleartextTraffic="false"/);
  assert.match(manifest,/android:allowBackup="false"/);
  assert.match(manifest,/android:enableOnBackInvokedCallback="false"/);
  assert.doesNotMatch(manifest,/READ_MEDIA_IMAGES|READ_MEDIA_VIDEO|READ_EXTERNAL_STORAGE|ACCESS_BACKGROUND_LOCATION/);
});
test('legal links are fixed at build time and distinct from local deletion',()=>{
  assert.match(java,/getString\(R\.string\.b3_privacy_policy_url\)/);
  assert.match(java,/getString\(R\.string\.b3_account_deletion_url\)/);
  assert.match(js,/openLegalPage\?\.\('privacy'\)/);
  assert.match(js,/openLegalPage\?\.\('deletion'\)/);
  assert.match(js,/No solicita eliminar información que pudiera existir en sistemas externos/);
  assert.match(js,/data-privacy-clear/);
});
