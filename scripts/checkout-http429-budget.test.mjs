import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import vm from 'node:vm'

// No live requests: all traffic is simulated with an in-memory clock.
const src=readFileSync(new URL('../app/src/main/assets/order-availability.js',import.meta.url),'utf8')
const app=readFileSync(new URL('../app/src/main/assets/app.js',import.meta.url),'utf8')
const java=readFileSync(new URL('../app/src/main/java/com/integrab2g/pollosb3/MainActivity.java',import.meta.url),'utf8')
const pickupContract=readFileSync(new URL('../app/src/main/assets/pickup-order-contract.js',import.meta.url),'utf8')
const start=src.indexOf("  const TRAFFIC_KEY='b3-mobile-interaction-traffic-v1'")
const end=src.indexOf('  function nativeRequestRaw(',start)
const sharedStart=src.indexOf('  const statusReadsInFlight=new Map();')
const sharedEnd=src.indexOf('  async function pollInteraction(',sharedStart)
assert.ok(start>=0&&end>start&&sharedStart>=0&&sharedEnd>sharedStart)
// Evaluate the real commercial guard in each isolated VM, not a permissive stub.
const guardSource=['hasOrderApproval','paymentCheckoutAllowed'].map(name=>{
 const start=src.indexOf('  function '+name+'(');
 const end=src.indexOf('\n  }',start)+4;
 assert.ok(start>=0&&end>start);
 return src.slice(start,end);
}).join('\n')
function installPaymentGuard(ctx){
 // Simulate an open communication unless a test explicitly closes it.
 ctx.isCommunicationCloseConfirmed=()=>false;
 vm.runInNewContext(guardSource,ctx);
}
const block=src.slice(start,end)
const sharedCode=src.slice(sharedStart,sharedEnd)

function harness({manualTimers=false,responder=async()=>({status:200,data:{}})}={}){
 const saved=new Map(),traces=[],traffic=[],calls=[],timers=[],events=[]
 let clock=1000000
 class FakeDate extends Date {static now(){return clock}}
 const window={
  AndroidBridge:{
   orderAvailabilityRequest(){},
   orderTrafficDiagnostic:(operation,stage,used,metricMs)=>
    traffic.push({operation,stage,used,metricMs})
  },
  localStorage:{
   getItem:k=>saved.get(k)??null,
   setItem:(k,v)=>saved.set(k,String(v))
  },
  setTimeout:(fn,ms)=>{
   if(manualTimers)timers.push({at:clock+ms,fn})
   else {clock+=ms;queueMicrotask(fn)}
  },
  CustomEvent:class{constructor(type,{detail}){this.type=type;this.detail=detail}},
  dispatchEvent:event=>events.push(event)
 }
 const ctx={
  root:window,Date:FakeDate,console:{info(){}},
  traceOrder:(stage,elapsed)=>traces.push({stage,elapsed}),
  readInteraction:()=>({interactionId:'same-order',
   paymentExpiresAt:new Date(clock+300000).toISOString()}),
  nativeRequestRaw:async(action)=>{calls.push(action.operation);return responder(action)},
 }
 vm.runInNewContext(block+'\nthis.wait=waitForTrafficBudget;this.request=nativeRequest;this.calls=recentInteractionCalls;this.allowance=trafficAllowance;this.chatPriority=setChatPriorityActive;',ctx)
 // The shared-status implementation is evaluated in another isolated VM:
 // provide the already compiled nativeRequest explicitly, not a global.
 ctx.nativeRequest=ctx.request
 vm.runInNewContext(sharedCode+'\nthis.sharedStatus=sharedInteractionStatus;',ctx)
 const advance=async(ms)=>{
  clock+=ms
  const due=timers.filter(x=>x.at<=clock)
  for(const timer of due){timers.splice(timers.indexOf(timer),1);timer.fn()}
  for(let i=0;i<8;i++)await Promise.resolve()
 }
 return {wait:ctx.wait,request:ctx.request,requests:calls,readCalls:ctx.calls,
  sharedStatus:ctx.sharedStatus,allowance:ctx.allowance,chatPriority:ctx.chatPriority,
  traces,traffic,events,now:()=>clock,advance,queue:timers}
}
const status={operation:'INTERACTION_STATUS'}
const important=['INTERACTION_CREATE','INTERACTION_MESSAGE','INTERACTION_RECEIPT_UPLOAD','INTERACTION_PAYMENT_FORM']
const entry={interactionId:'same-order',idempotencyKey:'same-key',body:{appId:'com.integrab2g.pollosb3',storeId:'store-a'}}

test('background status reads reserve capacity for CREATE, first FORM and payment FORM',async()=>{
 const h=harness()
 const begin=h.now()
 for(let i=0;i<6;i++)await h.wait(status)
 for(const operation of important)await h.wait({operation})
 assert.equal(h.now(),begin,'commercial requests must not wait behind background GETs')
 assert.equal(h.readCalls(h.now()).length,10,'GET and POST still use ONE shared counter')
 assert.equal(h.allowance(status),30)
 assert.equal(h.allowance({operation:'INTERACTION_STATUS',wsWake:true}),36)
 assert.equal(h.allowance({operation:'INTERACTION_MESSAGE'}),10)
})

test('verified agent GET works immediately after six or eight prior calls',async()=>{
 const h=harness()
 for(let i=0;i<8;i++)await h.wait(status)
 const begin=h.now()
 await h.wait(status)
 await h.wait({...status,wsWake:true})
 assert.equal(h.now(),begin,'authenticated reply must not wait 50s on local reservation')
 assert.equal(h.readCalls(h.now()).length,10)
 assert.ok(!h.traffic.some(x=>x.operation==='INTERACTION_STATUS'&&x.stage==='WAIT_RESERVED'))
})

test('GET decision reads are bounded under server GET ceiling, even when WSS wakes',async()=>{
 const h=harness()
 for(let i=0;i<30;i++)await h.wait(status)
 const begin=h.now()
 for(let i=0;i<6;i++)await h.wait({...status,wsWake:true})
 assert.equal(h.now(),begin)
 assert.equal(h.readCalls(h.now()).length,36)
 await h.wait({...status,wsWake:true})
 assert.ok(h.now()-begin>=61000,'37th urgent GET respects a 36/min client ceiling')
})

test('even critical FORM requests wait at the real shared 10-slot ceiling',async()=>{
 const h=harness()
 for(let i=0;i<6;i++)await h.wait(status)
 for(const operation of important)await h.wait({operation})
 const begin=h.now()
 await h.wait({operation:'INTERACTION_MESSAGE'})
 assert.ok(h.now()-begin>=61000)
 assert.equal(h.readCalls(h.now()).length,1)
})

test('a queued fallback GET is promoted by WebSocket hint rather than duplicated',async()=>{
 const h=harness({manualTimers:true})
 for(let i=0;i<30;i++)await h.wait(status)
 const first=h.sharedStatus(entry)
 assert.ok(h.queue.length>0,'GET is waiting on the reserved background cap')
 const second=h.sharedStatus(entry,{wsWake:true})
 assert.strictEqual(first,second,'coalesce concurrent GETs of the same interaction')
 await h.advance(500)
 const response=await first
 assert.equal(response.status,200)
 assert.deepEqual(h.requests,['INTERACTION_STATUS'])
 assert.equal(h.readCalls(h.now()).length,31)
 assert.ok(h.traces.some(x=>x.stage==='STATUS_PRIORITY_PROMOTED'))
})

test('real 429 imposes cooldown even for critical messages',async()=>{
 let n=0
 const h=harness({responder:async()=>({status:++n===1?429:200,data:{}})})
 assert.equal((await h.request({operation:'INTERACTION_MESSAGE'})).status,429)
 const begin=h.now()
 assert.equal((await h.request({operation:'INTERACTION_MESSAGE'})).status,200)
 assert.ok(h.now()-begin>=61000,'do not bypass server-side throttle')
})

test('payment WSS signal reaches the authenticated read and is not lost while busy',()=>{
 assert.match(src,/async function pollPaymentConfirmation\(entry,\{wsWake=false\}=\{\}\)/)
 assert.match(src,/sharedInteractionStatus\(entry,\{wsWake\}\)/)
 assert.match(app,/void pollPaymentDecision\(wsWake\)/)
 assert.match(app,/pollPaymentConfirmation\(entry,\{wsWake\}\)/)
 assert.match(app,/if\(wsWake\)\s*\{\s*paymentWsWakeQueued=true;/)
 assert.match(app,/schedulePaymentDecisionPoll\(wake\?100:delay,wake\)/)
})

test('idempotency and FORM HTTP 429 uncertainty guards remain intact',()=>{
 const begin=src.indexOf('async function sendPaymentConfirmation(entry)')
 const finish=src.indexOf('async function pollPaymentConfirmation(entry',begin)
 const form=src.slice(begin,finish)
 assert.match(form,/response\.data\?\.error==='Demasiadas solicitudes; vuelve a intentarlo más tarde'/)
 assert.match(form,/confirmation\.status=definitelyNotSent\?'PREPARED':'UNCERTAIN'/)
 assert.match(form,/idempotencyKey:confirmation\.messageKey/)
 assert.match(src,/if\(formPostsInFlight\.get\(interactionId\)===task\)/)
 assert.match(java,/android\.util\.Log\.i\("B3HttpAudit","operation="\+operation/)
})

test('diagnostic audit reports reserved, shared and 429 waits with safe numeric context',async()=>{
 const h=harness()
 for(let i=0;i<30;i++)await h.wait(status)
 assert.equal(h.traffic.filter(x=>x.operation==='INTERACTION_STATUS'&&x.stage==='ADMITTED').length,30)
 await h.wait(status)
 assert.ok(h.traffic.some(x=>x.operation==='INTERACTION_STATUS'&&x.stage==='WAIT_GET_CAP'&&x.used===30))
 for(let i=0;i<9;i++)await h.wait({operation:'INTERACTION_CREATE'})
 const before=h.now()
 await h.wait({operation:'INTERACTION_MESSAGE'})
 assert.ok(h.traffic.some(x=>x.operation==='INTERACTION_MESSAGE'&&x.stage==='WAIT_SHARED'&&x.used===10))
 assert.ok(h.now()-before>=61000)
 assert.ok(h.traffic.every(x=>['operation','stage','used','metricMs'].every(k=>Object.hasOwn(x,k))))
 const limited=harness({responder:async()=>({status:429,data:{}})})
 await limited.request({operation:'INTERACTION_MESSAGE'})
 assert.ok(limited.traffic.some(x=>x.stage==='HTTP_429'&&x.metricMs===61000))
 const start=limited.now()
 await limited.wait({operation:'INTERACTION_MESSAGE'})
 assert.ok(limited.traffic.some(x=>x.stage==='WAIT_SERVER429'))
 assert.ok(limited.now()-start>=61000)
})

test('both FORM phases and payment WSS verification are logged without personal data',()=>{
 assert.match(src,/traceOrder\('FORM1_SEND_ATTEMPT'\)/)
 assert.match(src,/traceOrder\('FORM1_SEND_TO_ACK',Date\.now\(\)-formSendAt\)/)
 assert.match(src,/traceOrder\('FORM2_SEND_ATTEMPT'\)/)
 assert.match(src,/traceOrder\('FORM2_SEND_TO_ACK',Date\.now\(\)-formSendAt\)/)
 assert.match(src,/root\.AndroidBridge\?\.orderTrafficDiagnostic\?\.\(action\.operation,event,/)
 assert.match(java,/@JavascriptInterface public void orderTrafficDiagnostic\(String operation,String stage,int used,long metricMs\)/)
 assert.match(java,/android\.util\.Log\.i\("B3TrafficAudit","t="/)
 assert.match(java,/stage==null\|\|!stage\.matches\(/)
 assert.match(app,/b3FlowTrace\(wsWake\?'PAYMENT_VERIFY_WSS_START':'PAYMENT_VERIFY_FALLBACK_START'\)/)
 assert.match(app,/b3FlowTrace\('PAYMENT_VERIFY_STILL_PENDING'/)
 assert.match(app,/b3FlowTrace\('PAYMENT_WSS_HINT_REPLAY'\)/)
})


test('first and second decisions retain timely fallback even with WSS OPEN',()=>{
 assert.match(app,/return b3WsConnectionState==='OPEN'\?5500/)
 assert.match(app,/Math\.max\(5000,Math\.min\(6500/)
 assert.match(app,/function schedulePaymentDecisionPoll\(delay=4500,wsWake=false\)/)
 assert.match(app,/paymentDecisionBusy=true;let delay=4500/)
 assert.match(app,/delay=error\?\.httpStatus===429\?65000:5000/)
})

test('second FORM logs distinguish click, receipt, history baseline, POST and server ACK',()=>{
 const submit=app.slice(app.indexOf('async function submitPaymentForm(){'),
   app.indexOf('let paymentWsWakeQueued=false;'))
 assert.match(submit,/b3FlowTrace\('FORM2_CONFIRM_CLICK'\)/)
 assert.match(submit,/b3FlowTrace\('FORM2_CLICK_TO_BUSY_RENDER',performance\.now\(\)-flowAt\)/)
 assert.match(submit,/b3FlowTrace\('FORM2_RECEIPT_UPLOAD_START'\)/)
 assert.match(submit,/b3FlowTrace\('FORM2_RECEIPT_UPLOAD_DONE',performance\.now\(\)-receiptAt\)/)
 assert.match(submit,/b3FlowTrace\('FORM2_PREPARE_START'\)/)
 assert.match(submit,/b3FlowTrace\('FORM2_PREPARE_DONE',performance\.now\(\)-prepareAt\)/)
 assert.match(submit,/b3FlowTrace\('FORM2_CLICK_TO_POST_READY',performance\.now\(\)-flowAt\)/)
 assert.match(submit,/b3FlowTrace\('FORM2_CLICK_TO_ACK',performance\.now\(\)-flowAt\)/)
 assert.match(submit,/b3FlowTrace\('FORM2_SUBMIT_FAILED',performance\.now\(\)-flowAt\)/)
 for(const stage of ['FORM2_RECEIPT_HTTP_REQUEST','FORM2_RECEIPT_HTTP_DONE',
  'FORM2_RECEIPT_CERTIFIED','FORM2_BASELINE_GET_START','FORM2_BASELINE_GET_DONE',
  'FORM2_BASELINE_SAVED','FORM2_DISPATCH_START','FORM2_DISPATCH_PERSISTED',
  'FORM2_SEND_ATTEMPT','FORM2_SEND_TO_ACK','FORM2_DELIVERED_ACK','FORM2_ACK_SAVED']){
  assert.ok(src.includes("traceOrder('"+stage+"'"),stage+' stage missing')
 }
 assert.match(java,/android\.util\.Log\.i\("B3PaymentTrace","stage=RECEIPT_READ_DONE elapsedMs="/)
 assert.match(java,/android\.util\.Log\.i\("B3PaymentTrace","stage=HTTP_BODY_WRITTEN operation="/)
})

test('second FORM diagnostics preserve single-send, verified history and original checkout order',()=>{
 const submit=app.slice(app.indexOf('async function submitPaymentForm(){'),
   app.indexOf('let paymentWsWakeQueued=false;'))
 const milestones=['if(paymentFormBusy)',"const uploaded=await api.uploadPaymentReceipt(entry)",
  'await api.preparePaymentConfirmation(api.readInteraction()',
  "screen('paymentWaiting')","await api.sendPaymentConfirmation(api.readInteraction())",
  'syncOrderSocket(api.readInteraction())','schedulePaymentDecisionPoll(1000)']
 for(const mark of milestones)assert.ok(submit.includes(mark),mark+' missing')
 const cash=submit.indexOf("if(st.pay==='cash')")
 assert.ok(cash>=0&&cash<submit.indexOf('const receiptAt=performance.now()'))
 assert.match(src,/if\(confirmation\.status==='UNCERTAIN'\|\|confirmation\.status==='SENDING'\)/)
 assert.match(src,/if\(Number\(response\.status\)!==200\|\|response\.data\?\.delivered!==true/)
 assert.match(src,/baselineIds:data\.agentMessages\.map\(m=>m\.id\)/)
 assert.match(src,/if\(TRAFFIC_OPS\.has\(action\.operation\)\&\&Number\(response\?\.status\)===429\)/)
})

test('historical automatic status reads cannot exhaust active agent decision capacity',async()=>{
 const h=harness()
 const begin=h.now()
 for(let i=0;i<4;i++)await h.wait({operation:'INTERACTION_STATUS',background:true})
 assert.equal(h.allowance({operation:'INTERACTION_STATUS',background:true}),4)
 assert.equal(h.allowance(status),30)
 assert.equal(h.allowance({operation:'INTERACTION_STATUS',wsWake:true}),36)
 await h.wait(status)
 await h.wait({operation:'INTERACTION_CREATE'})
 await h.wait({operation:'INTERACTION_MESSAGE'})
 assert.equal(h.now(),begin,'active order requests must continue while historical GETs use a lower cap')
 assert.equal(h.readCalls(h.now()).length,7)
})

test('queued FORM outranks passive device registration and durable close replay',async()=>{
 let releaseForm
 const reply=new Promise(resolve=>{releaseForm=resolve})
 const h=harness({manualTimers:true,responder:async action=>
  action.operation==='INTERACTION_MESSAGE'?reply:{status:200,data:{}}})
 const form=h.request({operation:'INTERACTION_MESSAGE'})
 for(let i=0;i<8;i++)await Promise.resolve()
 assert.deepEqual(h.requests,['INTERACTION_MESSAGE'])
 const close=h.request({operation:'INTERACTION_COMMUNICATION_CLOSE',background:true})
 const device=h.request({operation:'INTERACTION_DEVICE'})
 for(let i=0;i<8;i++)await Promise.resolve()
 assert.deepEqual(h.requests,['INTERACTION_MESSAGE'],'background calls must not overtake an in-flight form')
 assert.ok(h.traffic.some(x=>x.operation==='INTERACTION_DEVICE'&&x.stage==='WAIT_FORM_PRIORITY'))
 assert.ok(h.traffic.some(x=>x.operation==='INTERACTION_COMMUNICATION_CLOSE'&&x.stage==='WAIT_FORM_PRIORITY'))
 releaseForm({status:200,data:{}})
 await form
 await h.advance(250)
 const results=await Promise.all([close,device])
 assert.equal(results[0].status,200)
 assert.equal(results[1].status,200)
 assert.equal(h.requests.length,3)
 assert.equal(h.allowance({operation:'INTERACTION_COMMUNICATION_CLOSE',background:true}),7)
})

test('previous-order polling pauses during checkout, but manual My Orders refresh stays active',()=>{
 const section=app.slice(app.indexOf('let trackingPollTimer=null'),
  app.indexOf('function vibrateCartAddition()'))
 assert.match(section,/function checkoutPrioritizesOrderSubmission\(\)/)
 assert.match(section,/B3_CHECKOUT_PRIORITY_SCREENS\.has\(st\.stage\)/)
 assert.match(section,/if\(checkoutPrioritizesOrderSubmission\(\)\)return null/)
 for(const stage of ['cart','availability','payment','paymentProofPreview','paymentWaiting']){
  assert.ok(section.includes("'"+stage+"'"),stage+' must pause previous-order polling')
 }
 assert.match(app,/async function refreshLiveTracking\(\{manual=false\}=\{\}\)/)
 assert.match(app,/api\.readTrackingMessages\(entry,\{background\}\)/)
 assert.match(app,/refreshLiveTracking\(\{manual:true\}\)/)
 assert.match(src,/async function readTrackingMessages\(entry,\{background=false,wsWake=false,chatNotification=false\}=\{\}\)/)
 assert.match(src,/background:item\.reason==='ORDER_DELIVERED'/)
 assert.match(src,/let pendingInteractivePosts=0/)
 assert.match(src,/if\(commercialPost\)pendingInteractivePosts--/)
})

test('payment waiting screen distinguishes queued/sending FORM from server ACK',()=>{
 const section=app.slice(app.indexOf('function paymentWaiting(){'),
  app.indexOf('function clearApprovedOrderBasket('))
 assert.match(section,/const formSending=c\?\.status==='PREPARED'\|\|c\?\.status==='SENDING'/)
 assert.match(section,/const formSent=c\?\.status==='SENT'/)
 assert.match(section,/formSending\?'Enviando formulario'/)
 assert.match(section,/formSent\?'Esperando confirmación del asesor'/)
 assert.match(section,/Estamos enviando tu formulario a la sede/)
 assert.match(java,/WAIT_FORM_PRIORITY/)
})

test('manual tracking check promotes an existing background read without duplicating GET',async()=>{
 const h=harness({manualTimers:true})
 for(let i=0;i<4;i++)await h.wait({operation:'INTERACTION_STATUS',background:true})
 const first=h.sharedStatus(entry,{background:true})
 assert.ok(h.queue.length>0,'background GET waits at its four-read cap')
 const second=h.sharedStatus(entry,{background:false})
 assert.strictEqual(first,second,'reuse the same authenticated in-flight request')
 await h.advance(500)
 const response=await first
 assert.equal(response.status,200)
 assert.deepEqual(h.requests,['INTERACTION_STATUS'])
 assert.equal(h.readCalls(h.now()).length,5)
 assert.ok(h.traces.some(x=>x.stage==='STATUS_PRIORITY_PROMOTED'))
})

test('pickup cash screens never describe an uploaded receipt',()=>{
 const cashPattern=/^(?:PAGO (?:AL RECIBIR|DE RESERVA - EFECTIVO)|PAGO RECOJO - EFECTIVO)$/
 assert.ok(cashPattern.test('PAGO RECOJO - EFECTIVO'))
 assert.ok(cashPattern.test('PAGO AL RECIBIR'))
 assert.ok(!cashPattern.test('PAGO RECOJO - YAPE'))
 const marker='const cashOrder=/^(?:PAGO (?:AL RECIBIR|DE RESERVA - EFECTIVO)|PAGO RECOJO - EFECTIVO)$/.test('
 assert.equal(app.split(marker).length-1,3)
})

test('cancellation stays high priority while only historical delivery closure is deferred',()=>{
 const h=harness()
 assert.equal(h.allowance({operation:'INTERACTION_COMMUNICATION_CLOSE',background:false}),10)
 assert.equal(h.allowance({operation:'INTERACTION_COMMUNICATION_CLOSE',background:true}),7)
 assert.match(src,/background:item\.reason==='ORDER_DELIVERED'/)
 assert.match(src,/async function closeCommunication\(entry,\{reason\}=\{\}\)/)
 assert.match(src,/nativeRequest\(\{operation:'INTERACTION_COMMUNICATION_CLOSE'/)
})

test('Yape and Plin receipt must preserve Administrator-signed URL capability',()=>{
 const imageId='2e21b25f-3412-4c78-83b1-8956cff34730'
 const signedUrl='https://example.com/api/v1/mobile/payment-receipts/images/'+imageId+'?s='+'a'.repeat(64)
 const exact=/^https:\/\/[^\s<>"']+\/api\/v1\/mobile\/payment-receipts\/images\/[0-9a-f-]{36}\?s=[0-9a-f]{64}$/i
 assert.ok(exact.test(signedUrl),'signed URLs are accepted')
 assert.ok(!exact.test(signedUrl.split('?')[0]),'unsigned URLs are refused')
 assert.ok(!exact.test(signedUrl+'&x=1'),'extra parameters are refused')
 assert.ok(src.includes("keys.length!==1||keys[0]!=='s'"))
 assert.ok(src.includes("signed.get('s')"))
 assert.ok(app.includes('payment-receipts\\/images\\/[0-9a-f-]{36}\\?s=[0-9a-f]{64}'))
 assert.ok(java.includes('String.valueOf(image.getRawQuery()).matches("s=[0-9a-fA-F]{64}")'))
 assert.ok(java.includes('/payment-receipts/images/'))
})

test('chat sends have commercial priority and no redundant GET before POST',async()=>{
 const area=app.slice(app.indexOf('async function sendChatTextFromOverlay(){'),
  app.indexOf('function chatTranscript(){'))
 assert.ok(!app.includes('async function verifyChatStillOpen('))
 assert.ok(!area.includes('verifyChatStillOpen('))
 assert.ok(area.includes('sendCustomerChatText(latest,text,key)'))
 assert.ok(area.includes('b3ChatSending.set(id,{id:key,text,at:sentAt,state:'))
 assert.ok(area.includes('b3ChatSending.delete(id)'))
 assert.ok(area.includes("b3FlowTrace('CHAT_SEND_ACK'"))
 const h=harness()
 for(let i=0;i<7;i++)await h.wait(status)
 const now=h.now()
 await h.wait({operation:'INTERACTION_CHAT_TEXT'})
 assert.equal(h.now(),now)
 assert.equal(h.allowance({operation:'INTERACTION_CHAT_TEXT'}),10)
})

test('chat receives WebSocket updates promptly with bounded fallback',()=>{
 assert.ok(app.includes('fetchOrderChatMessages(id,{wsWake:true})'))
 assert.ok(app.includes('fetchOrderChatMessages(active.interactionId,{background:true})'))
 assert.ok(app.includes('},12000);'))
 assert.ok(app.includes('return api.readTrackingMessages(entry,{background,wsWake,chatNotification});'))
 assert.ok(src.includes('sharedInteractionStatus(entry,{background,wsWake,chatNotification})'))
 assert.ok(!app.includes('const b3ChatReadPromises=new Map()'))
 assert.ok(java.includes('B3ChatAudit'))
 assert.ok(java.includes('"INTERACTION_CHAT_TEXT".equals(operation)'))
})

test('checkout pickup availability separates loading and verified store groups',()=>{
 const section=app.slice(app.indexOf('function locations(){'),app.indexOf('function localDetail(){'))
 assert.ok(section.includes('Se están consultando las sedes disponibles'))
 assert.ok(section.includes('Estas son nuestras sedes disponibles'))
 assert.ok(section.includes('Sedes no disponibles'))
 assert.ok(section.includes('data-pickup-refresh'))
 assert.ok(app.includes("pickupAgentCheckState='loading'"))
 assert.ok(app.includes("pickupAgentCheckState='ready'"))
 assert.ok(app.includes("pickupAgentCheckState='error'"))
})

test('new advisor replies append below customer bubbles despite clock offset',()=>{
 const start=app.indexOf('function stableChatTimeline(interactionId,items){')
 const end=app.indexOf('let b3ChatInteractionId=null;',start)
 assert.ok(start>0&&end>start)
 const code=app.slice(start,end)
 const saved=new Map()
 const storage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)}
 const context={localStorage:storage}
 vm.runInNewContext(
  "const B3_CHAT_ORDER_KEY='b3-visible-chat-sequence-v1';"+
  "const b3ChatVisibleSequences=new Map();"+code+
  String.fromCharCode(10)+"this.stable=stableChatTimeline;",context)
 const make=(key,time,index,kind='customer')=>({key,time,index,kind,order:60,text:key})
 const user=make('chat:customer-one',100000,0)
 const initial=context.stable('order-b3',[user])
 assert.equal(initial.at(-1).key,user.key)
 // Agent's server clock lags by one minute. Arrival must still append.
 const advisor=make('chat:advisor-one',40000,1,'advisor')
 assert.equal(context.stable('order-b3',[user,advisor]).at(-1).key,advisor.key)
 const second=make('chat:customer-two',100100,2)
 assert.deepEqual(Array.from(context.stable('order-b3',[advisor,second,user]),x=>x.key),
  ['chat:customer-one','chat:advisor-one','chat:customer-two'])
 const third=make('chat:advisor-two',45000,3,'advisor')
 assert.deepEqual(Array.from(context.stable('order-b3',[third,second,user,advisor]),x=>x.key),
  ['chat:customer-one','chat:advisor-one','chat:customer-two','chat:advisor-two'])
 assert.ok(!saved.get('b3-visible-chat-sequence-v1').includes('chat message body'))
 // Reloading the webview retains the visible sequence of this conversation.
 const restarted={localStorage:storage}
 vm.runInNewContext(
  "const B3_CHAT_ORDER_KEY='b3-visible-chat-sequence-v1';"+
  "const b3ChatVisibleSequences=new Map();"+code+
  String.fromCharCode(10)+"this.stable=stableChatTimeline;",restarted)
 assert.deepEqual(Array.from(restarted.stable('order-b3',[third,second,user,advisor]),x=>x.key),
  ['chat:customer-one','chat:advisor-one','chat:customer-two','chat:advisor-two'])
})

test('pending customer chat bubble remains at same position after HTTP ACK',()=>{
 const start=app.indexOf('function stableChatTimeline(interactionId,items){')
 const end=app.indexOf('let b3ChatInteractionId=null;',start)
 assert.ok(start>0&&end>start)
 const context={localStorage:{getItem:()=>null,setItem(){}}}
 vm.runInNewContext(
  "const B3_CHAT_ORDER_KEY='b3-visible-chat-sequence-v1';"+
  "const b3ChatVisibleSequences=new Map();"+app.slice(start,end)+
  String.fromCharCode(10)+"this.stable=stableChatTimeline;",context)
 const earlier={key:'chat:old',time:50,index:0,order:50,kind:'advisor'}
 const pending={key:'chat:sent-uuid',time:200,index:1,order:65,kind:'sending'}
 assert.equal(context.stable('order-a',[earlier,pending]).at(-1).kind,'sending')
 const confirmed={...pending,kind:'customer'}
 assert.equal(context.stable('order-a',[confirmed,earlier]).at(-1).kind,'customer')
 assert.match(app,/b3ChatSending\.set\(id,\{id:key,text,at:sentAt,state:'HTTP_START'\}\)/)
 assert.match(app,/sent\.push\(\{id:key,text,at:sentAt\}\)/)
 assert.match(app,/key:'chat:'\+pending\.id/)
})

test('chat keeps newest messages next to fixed composer with familiar sender alignment',()=>{
 assert.match(app,/const ordered=stableChatTimeline\(entry\.interactionId,lines\)/)
 assert.match(app,/history\.scrollTop=history\.scrollHeight/)
 assert.match(app,/const typing=chatOverlay\.querySelector\('#b3-chat-input'\)===document\.activeElement/)
 assert.match(app,/if\(atBottom\|\|typing\)history\.scrollTop=history\.scrollHeight/)
 assert.match(app,/requestAnimationFrame\(\(\)=>\{if\(chatOverlay===layer&&list\)list\.scrollTop=list\.scrollHeight\}\)/)
 const css=readFileSync(new URL('../app/src/main/assets/styles.css',import.meta.url),'utf8')
 assert.match(css,/\.b3-chat-history > :first-child\{margin-top:auto\}/)
 assert.match(css,/\.b3-chat-history \.b3-chat-line\.customer\{\s*align-self:flex-end/)
 assert.match(css,/\.b3-chat-history \.b3-chat-line\.advisor\{\s*align-self:flex-start/)
})

function receiptUploadHarness(responder){
 const begin=src.indexOf('  async function uploadPaymentReceipt(entry) {')
 const end=src.indexOf('  // A second FORM is independent',begin)
 assert.ok(begin>0&&end>begin)
 const id='8bc7671e-6106-44af-96f2-a4dd6efb1f55'
 const receiptId='df388c34-53b4-4554-9aac-4f4149839970'
 const entry={interactionId:id,idempotencyKey:receiptId,status:'ACCEPTED',agentDecision:'ACCEPTED',
  paymentCheckoutReady:true,paymentExpiresAt:new Date(Date.now()+180000).toISOString(),
  body:{appId:'com.integrab2g.pollosb3',storeId:'de1da37d-a9b3-4ed5-9220-34dc20c97d5b'}}
 const trace=[]
 const ctx={URL,Date,UUID:/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  readInteraction:()=>entry,uuid:()=>id,persistInteraction:()=>{},
  traceOrder:(stage,elapsed)=>trace.push({stage,elapsed}),
  nativeRequest:responder,responseError:(r,context)=>{
   const error=Error(context+' (HTTP '+(Number(r?.status)||'sin respuesta')+')')
   error.httpStatus=Number(r?.status)||0;return error
  }}
 installPaymentGuard(ctx)
 vm.runInNewContext(src.slice(begin,end)+'\nthis.upload=uploadPaymentReceipt;',ctx)
 return {entry,upload:()=>ctx.upload(entry),trace}
}

test('receipt local rejection remains retryable and does not get stuck as UNCERTAIN',async()=>{
 const id='ca1211ae-37b2-46f3-a0ea-2ef3f8dad23a'
 const signature='a'.repeat(64)
 let attempt=0
 const h=receiptUploadHarness(async()=>{
  if(++attempt===1)return {error:'LOCAL_CONTRACT_REJECTED'}
  return {status:201,data:{imageId:id,imageUrl:'https://b3.example.org/api/v1/mobile/payment-receipts/images/'+id+'?s='+signature}}
 })
 await assert.rejects(h.upload(),/Android no pudo acceder al archivo elegido/)
 assert.equal(h.entry.receiptUpload.status,'PREPARED','native rejection never reached server')
 assert.ok(h.trace.some(x=>x.stage==='FORM2_RECEIPT_NATIVE_REJECT'))
 const result=await h.upload()
 assert.equal(result.status,'UPLOADED')
 assert.equal(result.imageId,id)
 assert.equal(attempt,2,'retry only on explicit customer action')
})

test('receipt server 4xx rejection is retryable but 503 is uncertain',async()=>{
 for(const status of [400,403,409,413,415,429]){
  const h=receiptUploadHarness(async()=>({status,data:{error:'Rejected'}}))
  await assert.rejects(h.upload(),new RegExp('HTTP '+status))
  assert.equal(h.entry.receiptUpload.status,'PREPARED','HTTP '+status+' must not lock uploader')
 }
 const uncertain=receiptUploadHarness(async()=>({status:503,data:{error:'Unavailable'}}))
 await assert.rejects(uncertain.upload(),/No vuelvas a enviarlo automáticamente/)
 assert.equal(uncertain.entry.receiptUpload.status,'UNCERTAIN')
 await assert.rejects(uncertain.upload(),/No se confirmó la carga anterior/)
})

test('successful unsigned receipt response never advances second FORM',async()=>{
 const id='ca1211ae-37b2-46f3-a0ea-2ef3f8dad23a'
 const h=receiptUploadHarness(async()=>({status:201,data:{imageId:id,
  imageUrl:'https://b3.example.org/api/v1/mobile/payment-receipts/images/'+id}}))
 await assert.rejects(h.upload(),/No se pudo confirmar la recepción/)
 assert.equal(h.entry.receiptUpload.status,'UNCERTAIN')
})

test('receipt picker shows stable selected filename, upload phase and retryable native errors',()=>{
 const preview=app.slice(app.indexOf('function paymentProofPreview(){'),
  app.indexOf('function isPaymentFormReady(){'))
 assert.ok(preview.includes('receiptSelectedName'))
 assert.ok(preview.includes('Imagen seleccionada: '))
 assert.ok(preview.includes('Subiendo comprobante'))
 assert.ok(preview.includes('Comprobante recibido por el servidor'))
 assert.ok(preview.includes('b3-receipt-input'))
 assert.ok(app.includes('receiptSelectedName=String(file.name'))
 assert.ok(app.includes("paymentFormPhase=st.pay==='cash'?'prepare':'upload'"))
 const css=readFileSync(new URL('../app/src/main/assets/styles.css',import.meta.url),'utf8')
 assert.match(css,/\.b3-receipt-input\{position:absolute/)
 assert.match(java,/stage=UPLOAD_LOCAL_REJECT reason=/)
 assert.match(java,/stage=RECEIPT_READ_START/)
 assert.match(java,/PICKER_CANCELLED/)
 assert.match(java,/stage=RECEIPT_READ_DONE elapsedMs=/)
 assert.match(java,/throw new IllegalArgumentException\("Proof unreadable",error\)/)
})

function pickupSelectionHarness({ageMs=1000,agentAnswer=true}={}){
 const startFresh=app.indexOf('function recentVerifiedPickupStore(id){')
 const endFresh=app.indexOf('function pickupPaymentConfigured(s){',startFresh)
 const startChoose=app.indexOf('async function confirmStore(mode,id,{showDetails=false}={}){')
 const endChoose=app.indexOf('\nconst save=()=>',startChoose)
 assert.ok(startFresh>0&&endFresh>startFresh&&startChoose>0&&endChoose>startChoose)
 const store={id:'21e5116d-9ac8-49d8-87d7-21fdc186e195',active:true,
  pickup_enabled:true,hoursConfigured:true,isOpen:true,name:'Nogales'}
 const now=200000,checks={catalog:0,agent:0,renders:0,screens:[]}
 const ctx={
  Date:{now:()=>now},B3_PICKUP_SELECTION_FRESH_MS:30000,
  pickupAgentCheckState:'ready',pickupAgentCheckedRevision:5,publishedRevision:5,
  pickupAgentStatus:new Map([[store.id,true]]),
  pickupAgentCheckedAt:new Map([[store.id,now-ageMs]]),pickupAgentCheckFailed:new Set(),
  st:{configReady:true,mode:'pickup',store:'',pay:'',cash:''},
  shops:[store],checkoutRefreshPending:false,pickupSelectingStoreId:'',
  checkoutPending:true,checkoutReviewNote:'',fulfillmentModal:null,
  window:{B3OrderAvailability:{checkAgentAvailability:async()=>{
   checks.agent++;return {available:agentAnswer}
  }}},
  APP_ID:'com.integrab2g.pollosb3',
  render:()=>{checks.renders++},
  fetchConfig:async()=>{checks.catalog++},
  eligibleForPickup:s=>!!s&&s.active===true&&s.pickup_enabled===true&&
   s.hoursConfigured===true&&s.isOpen===true&&ctx.pickupAgentStatus.get(String(s.id))===true,
  save:()=>{},checkoutCartIssue:()=>'',screen:n=>checks.screens.push(n),
  toast:()=>{},console:{warn:()=>{}}
 }
 vm.runInNewContext(app.slice(startFresh,endFresh)+app.slice(startChoose,endChoose)+
  '\nthis.selectPickup=confirmStore;',ctx)
 return {ctx,checks,select:()=>ctx.selectPickup('pickup',store.id)}
}

test('fresh pickup store selection reuses already verified availability without duplicate GET',async()=>{
 const h=pickupSelectionHarness()
 const ok=await h.select()
 assert.equal(ok,true)
 assert.deepEqual(h.checks.screens,['identity'])
 assert.equal(h.checks.catalog,0,'do not refetch catalog immediately after picker')
 assert.equal(h.checks.agent,0,'do not call agent availability twice')
 assert.equal(h.checks.renders,1,'no intervening checking spinner')
 assert.equal(h.ctx.st.store,'21e5116d-9ac8-49d8-87d7-21fdc186e195')
})

test('stale pickup store must revalidate before proceeding',async()=>{
 const h=pickupSelectionHarness({ageMs:31000})
 const ok=await h.select()
 assert.equal(ok,true)
 assert.equal(h.checks.catalog,1)
 assert.equal(h.checks.agent,1)
 assert.deepEqual(h.checks.screens,['identity'])
 assert.equal(h.ctx.pickupAgentCheckedRevision,5)
 assert.ok(h.ctx.pickupAgentCheckedAt.get(h.ctx.st.store)>0)
})

test('pickup store rejected by fresh API cannot be selected',async()=>{
 const h=pickupSelectionHarness({ageMs:31000,agentAnswer:false})
 const ok=await h.select()
 assert.equal(ok,false)
 assert.equal(h.checks.agent,1)
 assert.equal(h.ctx.st.store,'')
 assert.deepEqual(h.checks.screens,['locations'])
 assert.ok(app.includes("checkoutReviewNote='Este local está cerrado o dejó de aceptar recojos."))
})

test('pickup availability is rechecked at actual order submission',()=>{
 const section=app.slice(app.indexOf('async function submitPickupRequest(){'),
  app.indexOf('function completeAcceptedPickup('))
 assert.match(section,/await fetchConfig\(\{strict:true\}\)/)
 assert.match(section,/pickupAvailabilityIssue\(selected,/)
 assert.match(section,/await api\.createInteraction\(entry\)/)
})

test('pickup Yape/Plin payment FORM accepts only authenticated signed receipt URL',()=>{
 const globals={window:{},URL}
 vm.runInNewContext(pickupContract,globals)
 const payment=globals.window.B3PickupOrderContract.payment
 const uuid='98bcd8a7-34e7-4b1b-b2a2-fb5e9dc34362'
 const signed='https://receipt.example.com/api/v1/mobile/payment-receipts/images/'+uuid+'?s='+'b'.repeat(64)
 const base={storeName:'Nogales',when:'now',items:[{name:'1/2 pollo + papas',quantity:1,unitPrice:20}],
  orderCode:'B3-98BCD8A734E7',imageUrl:signed}
 for(const method of ['yape','plin','card']){
  const result=payment({...base,method})
  assert.equal(result.type,'FORM')
  assert.equal(result.form.title,'PAGO RECOJO - '+({yape:'YAPE',plin:'PLIN',card:'TARJETA'}[method]))
  assert.equal(result.form.subtitle,'Comprobante adjunto')
  assert.equal(result.form.imageUrl,signed)
  assert.deepEqual(Array.from(result.form.fields,x=>x.variable),
   ['N.º de pedido','Pedido','Subtotal','Tienda de recojo','Modalidad','Total'])
 }
 for(const imageUrl of [signed.split('?')[0],signed.replace('b'.repeat(64),'abc'),
  signed+'&extra=1',signed.replace('?s=','?token='),signed.replace('https:','http:'),
  signed+'#fragment']){
  assert.throws(()=>payment({...base,method:'yape',imageUrl}),/URL HTTPS firmada/)
 }
})

test('previously uploaded signed receipt prepares second pickup FORM without another image POST',async()=>{
 const context={window:{},URL}
 vm.runInNewContext(pickupContract,context)
 const id='98bcd8a7-34e7-4b1b-b2a2-fb5e9dc34362'
 const storeId='3f3b5b1e-bd53-4c79-8f3d-10572c93400a'
 const signed='https://receipt.example.com/api/v1/mobile/payment-receipts/images/'+
  '9e28b511-5e20-4a1f-8e4f-16db71e02109'+'?s='+'a'.repeat(64)
 const entry={interactionId:id,idempotencyKey:'411aae34-6cfa-4e4f-a0b8-124f677d163b',
  status:'ACCEPTED',agentDecision:'ACCEPTED',
  paymentCheckoutReady:true,paymentExpiresAt:new Date(Date.now()+360000).toISOString(),
  receiptUpload:{status:'UPLOADED',imageUrl:signed},
  orderForm:{title:'VALIDACIÓN DE RECOJO',fields:[
   {variable:'Tienda de recojo',value:'Nogales'},
   {variable:'Modalidad',value:'Retirar ahora'}]},
  body:{appId:'com.integrab2g.pollosb3',storeId}}
 const form=context.window.B3PickupOrderContract.payment({
  storeName:'Nogales',when:'now',items:[{name:'1/2 pollo + papas',quantity:1,unitPrice:20}],
  orderCode:'B3-'+id.replace(/-/g,'').slice(0,12).toUpperCase(),method:'yape',imageUrl:signed})
 const start=src.indexOf('  async function preparePaymentConfirmation(entry,form) {')
 const end=src.indexOf('  async function sendPaymentConfirmation(entry) {',start)
 assert.ok(start>=0&&end>start)
 let reads=0;const traces=[]
 const ctx={Date,UUID:/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  traceOrder:stage=>traces.push(stage),readInteraction:()=>entry,
  nativeRequest:async action=>{
   assert.equal(action.operation,'INTERACTION_STATUS');reads++;
   return {status:200,data:{interactionId:id,storeId,messagesAvailable:true,
    agentMessages:[{id:'af8de549-d602-4114-9271-187d9dbb6d03'}]}}
  },uuid:()=> '5910f259-5dbf-40de-8821-2c3f08753b92',
  persistInteraction:()=>{},responseError:()=>Error('Unexpected status')}
 installPaymentGuard(ctx)
 vm.runInNewContext(src.slice(start,end)+'\nthis.prepare=preparePaymentConfirmation;',ctx)
 const prepared=await ctx.prepare(entry,form)
 assert.equal(prepared.status,'PREPARED')
 assert.equal(prepared.form.form.imageUrl,signed)
 assert.equal(reads,1)
 assert.ok(traces.includes('FORM2_PREPARE_VALIDATED'))
 assert.ok(traces.includes('FORM2_BASELINE_SAVED'))
 // Retry of the same prepared FORM must not trigger another status GET or
 // another image upload.
 const again=await ctx.prepare(entry,form)
 assert.equal(again.status,'PREPARED')
 assert.equal(reads,1)
})

test('receipt preview chooses signed server image after HTTP 201 and gracefully hides broken image',()=>{
 const screen=app.slice(app.indexOf('function paymentProofPreview(){'),app.indexOf('function isPaymentFormReady(){'))
 assert.match(screen,/const previewSrc=uploaded\?receipt\.imageUrl:receiptPreviewUrl/)
 assert.match(screen,/data-b3-receipt-preview="1"/)
 assert.match(screen,/data-b3-receipt-fallback="1"/)
 assert.match(screen,/el servidor confirmó que recibió el comprobante/)
 assert.match(app,/root\.addEventListener\('error',event=>\{/)
 assert.match(app,/image\.style\.display='none'/)
 assert.match(app,/notice\.style\.display='block'/)
})

test('foreground chat reserves GET capacity so customer text does not wait behind polling',async()=>{
 const h=harness()
 h.chatPriority(true)
 assert.equal(h.allowance(status),6)
 assert.equal(h.allowance({...status,wsWake:true}),8)
 assert.equal(h.allowance({...status,background:true}),3)
 for(let i=0;i<6;i++)await h.wait(status)
 const before=h.now()
 await h.request({operation:'INTERACTION_CHAT_TEXT'})
 assert.equal(h.now(),before,'one chat POST must proceed after six verified GETs')
 await h.wait({...status,wsWake:true})
 await h.request({operation:'INTERACTION_CHAT_TEXT'})
 await h.request({operation:'INTERACTION_CHAT_TEXT'})
 assert.equal(h.now(),before,'chat sends keep two budget slots after WSS verification')
 assert.equal(h.readCalls(h.now()).length,10)
 assert.equal(h.allowance({operation:'INTERACTION_CHAT_TEXT'}),10)
 assert.equal(h.allowance({operation:'INTERACTION_STATUS',chatNotification:true}),8)
 h.chatPriority(false)
 assert.equal(h.allowance(status),30,'do not slow first/second FORM decision reads outside chat')
})

test('local chat send visibly distinguishes queued POST from HTTP transmission',async()=>{
 const h=harness()
 for(let i=0;i<10;i++)await h.wait({operation:'INTERACTION_CREATE'})
 const sent=await h.request({operation:'INTERACTION_CHAT_TEXT'})
 assert.equal(sent.status,200)
 const stages=h.events.filter(x=>x.type==='b3-chat-send-traffic').map(x=>x.detail.state)
 assert.deepEqual(stages,['QUEUED','HTTP_START'])
 assert.ok(h.traffic.some(x=>x.operation==='INTERACTION_CHAT_TEXT'&&x.stage==='WAIT_SHARED'))
 assert.ok(app.includes("window.addEventListener('b3-chat-send-traffic'"))
 assert.ok(app.includes("Tú · Esperando turno de envío"))
 assert.ok(app.includes("Tú · Enviando"))
})

function verifiedReplyNotificationHarness(){
 const start=app.indexOf("const B3_CHAT_OBSERVED_KEY='b3-chat-observed-advisor-ids-v1'")
 const end=app.indexOf('const b3ChatPendingRefresh=new Set();',start)
 assert.ok(start>0&&end>start)
 const state=new Map(),vibrations=[],status=[]
 const id='c8c5751e-cf2d-4f21-a786-6308923d4e9b'
 const oldId='61fb3073-6dbc-47d4-8a8b-d50d108faf3d'
 const newerId='d6f8e673-d594-4ca4-8b44-86d88b9b5e02'
 const latestId='e8ca2c8c-94f1-4392-878e-62d5951e1a08'
 const entry={interactionId:id,status:'ACCEPTED',agentDecision:'ACCEPTED',agentMessages:[]}
 let badge=null
 const button={
  dataset:{},labels:[],setAttribute(k,v){this.labels.push({k,v})},
  querySelector:()=>badge,
  appendChild(node){badge=node}
 }
 const root={querySelector:()=>button}
 const document={visibilityState:'visible',createElement:()=>({className:'',
  setAttribute(){},remove(){badge=null}})}
 const ctx={root,document,localStorage:{
   getItem:k=>state.get(k)??null,setItem:(k,v)=>state.set(k,String(v))
  },window:{AndroidBridge:{vibrateChatReply:()=>vibrations.push('once')},
   B3OrderAvailability:{readInteraction:()=>entry}},
  chatOverlay:null,chatEntry:()=>entry,b3FlowTrace:stage=>status.push(stage),
  navigator:{vibrate:()=>{throw Error('native bridge expected')}}
 }
 vm.runInNewContext(app.slice(start,end)+
  '\nthis.observe=observeVerifiedAdvisorMessages;this.unread=chatUnreadIds;this.markSeen=markChatRepliesSeen;this.setOpen=v=>chatOverlay=v;',ctx)
 const msg=(id,text='Respuesta del asesor')=>({id,text})
 return {ctx,entry,id,state,vibrations,status,button,oldId,newerId,latestId,
  msg,observe:ctx.observe,unread:ctx.unread,markSeen:ctx.markSeen}
}

test('verified advisor reply vibrates once and increments unread badge only once per messageId',()=>{
 const h=verifiedReplyNotificationHarness()
 h.observe(h.entry,[h.msg(h.oldId)],{realtime:false}) // historic snapshot
 assert.equal(h.vibrations.length,0)
 assert.equal(h.unread(h.id).length,0)
 h.observe(h.entry,[h.msg(h.oldId),h.msg(h.newerId)],{realtime:true})
 assert.equal(h.vibrations.length,1)
 assert.deepEqual(Array.from(h.unread(h.id)),[h.newerId])
 assert.ok(h.button.labels.some(x=>x.k==='aria-label'&&x.v.includes('1 mensaje nuevo')))
 h.observe(h.entry,[h.msg(h.oldId),h.msg(h.newerId)],{realtime:true})
 assert.equal(h.vibrations.length,1,'duplicate WSS sync never vibrates again')
 h.observe(h.entry,[h.msg(h.oldId),h.msg(h.newerId),h.msg(h.latestId)],{realtime:true})
 assert.equal(h.vibrations.length,2)
 assert.equal(h.unread(h.id).length,2)
 h.markSeen(h.id)
 assert.equal(h.unread(h.id).length,0)
 assert.ok(h.status.every(x=>x==='CHAT_AGENT_REPLY_NEW'))
 assert.ok(![...h.state.values()].some(v=>v.includes('Respuesta del asesor')),
  'do not persist full message text in notification metadata')
})

test('chat already open vibrates once for new advisor reply but does not mark unread',()=>{
 const h=verifiedReplyNotificationHarness()
 h.observe(h.entry,[h.msg(h.oldId)],{realtime:false})
 h.ctx.setOpen({})
 h.observe(h.entry,[h.msg(h.oldId),h.msg(h.newerId)],{realtime:true})
 assert.equal(h.vibrations.length,1)
 assert.equal(h.unread(h.id).length,0)
 h.ctx.document.visibilityState='hidden'
 h.observe(h.entry,[h.msg(h.oldId),h.msg(h.newerId),h.msg(h.latestId)],{realtime:true})
 assert.equal(h.vibrations.length,1,'no vibration while WebView is hidden')
})

test('Android receives advisor WSS hints while overlay is closed and keeps badges isolated',()=>{
 assert.match(app,/const eligibleBackground=!chatOverlay&&activeChat\?\.interactionId===payload\.interactionId/)
 assert.match(app,/fetchOrderChatMessages\(id,\{wsWake:true,realtime,/)
 assert.match(app,/chatNotification:!chatOverlay/)
 assert.match(app,/observeVerifiedAdvisorMessages\(entry,result\.messages,\{realtime\}\)/)
 assert.match(app,/markChatRepliesSeen\(entry\?\.interactionId\)/)
 assert.match(app,/setChatPriorityActive\?\.\(chatWritable\(entry\)\)/)
 assert.match(app,/setChatPriorityActive\?\.\(false\)/)
 assert.match(app,/syncChatUnreadButton\(\);if\(st\.stage==='app'/)
 assert.match(java,/@JavascriptInterface public void vibrateChatReply\(\)/)
 assert.match(java,/VibrationEffect\.createOneShot\(/)
 const css=readFileSync(new URL('../app/src/main/assets/styles.css',import.meta.url),'utf8')
 assert.match(css,/\.persistent-chat \.b3-chat-unread-count/)
})
