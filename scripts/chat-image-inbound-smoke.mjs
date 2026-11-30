import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const a=read('app/src/main/assets/app.js'),o=read('app/src/main/assets/order-availability.js'),j=read('app/src/main/java/com/integrab2g/pollosb3/MainActivity.java');
assert.match(a,/data-chat-attach/);assert.match(a,/sendCustomerChatImage\(entry,draft.url.split\(','\)\[1\],draft.key\)/);assert.match(o,/result.data\?\.type!=='IMAGE'/);assert.match(j,/\/chat-image\?appId=/);assert.match(j,/application\/octet-stream/);assert.match(j,/if\(uri!=null&&!chatImageChooser\)/);console.log('PASS: static chat-image integration contract');
