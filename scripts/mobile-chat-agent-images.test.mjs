import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const {safeImageUrl,projectAgentMessage}=require('../app/src/main/assets/chat-image-contract.js')
const tenant='4fd05b0d-c64b-4995-ad1a-2527a7cc4b16'
const file='eefaf9f3-f8a7-4f12-9091-d0483098b3e7'
const url='https://api.tuverso.integra-b2g.com/api/v1/mobile-agent-images/'+tenant+'/'+file+'?s='+'a'.repeat(64)

test('signed image URL is retained without rewriting or downloading it',()=>{
 assert.equal(safeImageUrl(url),url)
 assert.deepEqual(projectAgentMessage({id:'x',text:'📷 Imagen',type:'IMAGE',imageUrl:url,createdAt:'x'}),{
  id:'x',text:'📷 Imagen',type:'IMAGE',imageUrl:url,createdAt:'x',
 })
})

test('external URLs, arbitrary params and non-images cannot create images',()=>{
 for(const v of [
  'javascript:alert(1)',url.replace('https://','http://'),
  url.replace('api.tuverso.integra-b2g.com','evil.example.com'),
  url.replace('a'.repeat(64),'oops'),
  url+'&redirect=https://evil.example',
 ])assert.equal(safeImageUrl(v),null)
 assert.equal(projectAgentMessage({id:'1',text:'aceptar',imageUrl:url,createdAt:'x'}).imageUrl,undefined)
})

test('text responses and conversational decisions are unchanged',()=>{
 assert.deepEqual(projectAgentMessage({id:'y',text:'rechazar',createdAt:'y'}),{
  id:'y',text:'rechazar',createdAt:'y',
 })
})
