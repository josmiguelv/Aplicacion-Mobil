import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';

const load = name => readFileSync(new URL('../'+name,import.meta.url),'utf8');
const gradle=load('app/build.gradle');
const envExample=load('.env.example');
const ignore=load('.gitignore');
const java=load('app/src/main/java/com/integrab2g/pollosb3/MainActivity.java');
const js=load('app/src/main/assets/app.js');

test('Android uses a single fixed HTTPS production origin',()=>{
 assert.match(gradle,/def apiBase = 'https:\/\/integrador\.integra-b2g\.com'/);
 assert.doesNotMatch(gradle,/getProperty\('B3_API_BASE'\)|findProperty\('B3_API_BASE'\)|getenv\('B3_API_BASE'\)/);
 assert.equal((gradle.match(/def apiBase\s*=/g)||[]).length,1);
});

test('both REST and notifications use the exact same configured API origin',()=>{
 assert.match(gradle,/resValue 'string', 'b3_api_base', apiBase/);
 assert.match(gradle,/resValue 'string', 'b3_notifications_api_base', apiBase/);
 assert.match(java,/getString\(R\.string\.b3_api_base\)/);
 assert.match(java,/getString\(R\.string\.b3_notifications_api_base\)/);
 assert.match(java,/getString\(R\.string\.b3_api_base\)\.trim\(\)\.replaceAll/);
 assert.match(js,/getApiBase\?\.\(\)/);
 assert.match(js,/getNotificationsApiBase\?\.\(\)/);
});

test('local env is ignored and only public Google OAuth ID is configurable',()=>{
 assert.doesNotMatch(envExample,/^B3_API_BASE=/m);
 assert.match(envExample,/^B3_GOOGLE_WEB_CLIENT_ID=/m);
 assert.match(ignore,/(?:^|\n)\.env(?:\r?\n|$)/);
 assert.doesNotMatch(ignore,/(?:^|\n)\.env\.example(?:\r?\n|$)/);
});
