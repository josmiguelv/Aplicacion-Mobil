/* Pollos B3 - isolated Android order-availability client.
 * The Android native bridge performs HTTPS (no WebView CORS dependency).
 * Validation secrets live only in this WebView session, never in app state/logs.
 */
(function (root) {
  'use strict';
  const SESSION_KEY = 'b3-order-availability-session-v1';
  const CUSTOMER_KEY = 'b3-order-customer-external-v1';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const TOKEN = /^ordv1_[A-Za-z0-9_-]{43}$/;
  const requests = new Map();
  function traceOrder(stage,elapsed=0){
    try{root.AndroidBridge?.orderFlowDiagnostic?.('B3_'+stage,
      Math.max(0,Math.min(300000,Math.round(elapsed))));}catch(_){}
  }
  // Prevent simultaneous FORM POSTs when checkout and the status poll overlap.
  const formPostsInFlight = new Map();
  const pushRegistrationsInFlight = new Map();
  let sequence = 0;
  const secureBytes = length => {
    if (!root.crypto || typeof root.crypto.getRandomValues !== 'function')
      throw Error('La generación segura de identificadores no está disponible.');
    const bytes = new Uint8Array(length);
    root.crypto.getRandomValues(bytes);
    return bytes;
  };
  const base64url = bytes => root.btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  function uuid() {
    if (typeof root.crypto.randomUUID === 'function') return root.crypto.randomUUID();
    const b = secureBytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(n => n.toString(16).padStart(2, '0')).join('');
    return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
  }
  function externalCustomerId() {
    const saved = root.localStorage.getItem(CUSTOMER_KEY);
    if (typeof saved === 'string' && /^b3_[A-Za-z0-9_-]{24}$/.test(saved)) return saved;
    const id = 'b3_' + base64url(secureBytes(18));
    root.localStorage.setItem(CUSTOMER_KEY, id);
    return id;
  }
  function read() {
    try {
      const entry = JSON.parse(root.sessionStorage.getItem(SESSION_KEY) || 'null');
      if (!entry || typeof entry.fingerprint !== 'string' || !TOKEN.test(entry.token) ||
        !UUID.test(entry.idempotencyKey) ||
        (entry.validationId && !UUID.test(entry.validationId))) return null;
      return entry;
    } catch (_) { return null; }
  }
  function save(entry) {
    root.sessionStorage.setItem(SESSION_KEY, JSON.stringify(entry));
    return entry;
  }
  function clear() {
    root.sessionStorage.removeItem(SESSION_KEY);
  }
  function prepare({appId, items, address, district, revision, latitude, longitude, useGps}) {
    if (typeof appId !== 'string' || !/^[a-zA-Z0-9._-]{3,180}$/.test(appId))
      throw Error('Identificador de aplicación inválido.');
    if (!Array.isArray(items) || items.length < 1 || items.length > 50 ||
      !items.every(x => x && UUID.test(x.productId) && Number.isInteger(x.quantity) &&
        x.quantity >= 1 && x.quantity <= 99))
      throw Error('La solicitud requiere productos publicados en la carta y cantidades válidas. Actualiza tu carrito.');
    const orderedItems = items.map(x => ({productId:x.productId.toLowerCase(),quantity:x.quantity}))
      .sort((a,b) => a.productId.localeCompare(b.productId));
    if (new Set(orderedItems.map(x => x.productId)).size !== orderedItems.length)
      throw Error('Hay productos duplicados en el carrito.');
    const gps = useGps === true && Number.isFinite(latitude) && Number.isFinite(longitude) &&
      Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
    const street = String(address || '').trim(), area = String(district || '').trim();
    if (!gps && (street.length < 6 || area.length < 2))
      throw Error('Completa la dirección y distrito para solicitar la validación.');
    const body = {appId, validationToken:'', customerExternalId:externalCustomerId(), items:orderedItems,
      address:street, district:area, city:'Lima', country:'Perú', useGps:gps};
    if (gps) { body.latitude = latitude; body.longitude = longitude; }
    const fingerprint = JSON.stringify({appId, items:orderedItems, address:street, district:area,
      gps:gps ? [latitude,longitude] : null, revision});
    const existing = read();
    if (existing && existing.fingerprint === fingerprint) return existing;
    const entry = {fingerprint, token:'ordv1_'+base64url(secureBytes(32)),
      idempotencyKey:uuid(), validationId:null, body, createdAt:Date.now(), lastStatus:null};
    entry.body.validationToken = entry.token;
    return save(entry);
  }
  function onNativeReply(raw) {
    let reply;
    try { reply = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_) { return; }
    if (!reply || typeof reply.requestId !== 'string') return;
    const pending = requests.get(reply.requestId);
    if (!pending) return;
    root.clearTimeout(pending.timer);
    requests.delete(reply.requestId);
    if (reply.error) {
      const surveyReasons={
        'Invalid survey identifiers':'No se pudieron validar los identificadores del pedido y de la encuesta.',
        'Invalid survey payload':'La aplicación no construyó correctamente los datos de la encuesta.',
        'Invalid survey interactionId':'El identificador del pedido no tiene un formato válido.',
        'Invalid survey accessKey':'La autorización local del pedido no tiene un formato válido.',
        'Invalid survey idempotencyKey':'El identificador del envío de la encuesta no es válido.',
        'Invalid survey duplicateKey':'La encuesta está utilizando incorrectamente la clave del pedido.',
        'Invalid survey appId':'El identificador de la aplicación no corresponde a Pollos B3.',
        'Invalid survey storeId':'El identificador de la sede no es válido.',
        'Invalid survey rating':'La calificación debe ser un número entero de 1 a 5.',
        'Invalid survey tags':'Las categorías seleccionadas no cumplen el formato requerido.',
        'Invalid survey tag':'Una categoría de la encuesta no está permitida.',
        'Invalid survey comment':'El comentario supera el límite o contiene un formato inválido.'
      };
      const surveyFailure=reply.surveyValidationError&&surveyReasons[reply.surveyValidationError];
      const error = Error(reply.error==='LOCAL_CONTRACT_REJECTED'?
        (surveyFailure||'Android rechazó los datos antes de emitir la petición HTTP. Revisa los datos y actualiza la APK si persiste.'):
        'No fue posible completar la comunicación con el Administrador.');
      error.code = String(reply.error);
      pending.reject(error);
    } else {
      pending.resolve(reply);
    }
  }
  // Administrator's live route uses a shared IP counter but applies a
  // 60/min GET ceiling and a 10/min POST ceiling. A six-slot Android GET
  // ceiling blocked authenticated agent decisions for 50+ seconds even
  // though the server could answer immediately. Allow decision GETs up
  // to a conservative 30/min while keeping the POST guard and real 429
  // cooldown. No payloads, identifiers or customer data are recorded.
  const TRAFFIC_KEY='b3-mobile-interaction-traffic-v1';
  const TRAFFIC_OPS=new Set(['AGENT_AVAILABILITY','INTERACTION_CREATE','INTERACTION_MESSAGE','INTERACTION_CHAT_TEXT',
    'INTERACTION_CHAT_IMAGE','INTERACTION_STATUS','INTERACTION_CANCEL','INTERACTION_COMMUNICATION_CLOSE','INTERACTION_DEVICE','INTERACTION_PAYMENT',
    'INTERACTION_PAYMENT_STATUS','INTERACTION_RECEIPT_UPLOAD','INTERACTION_PAYMENT_FORM']);
  let blockedUntil=0;
  const POST_TRAFFIC_KEY='b3-mobile-interaction-post-traffic-v2';
  const GET_TRAFFIC_OPS=new Set(['AGENT_AVAILABILITY','INTERACTION_STATUS','INTERACTION_PAYMENT_STATUS']);
  // Explicit terminal closes have reserved POST capacity, independently of GET reads.
  function recentPostCalls(now=Date.now()){
    try{const rows=JSON.parse(root.localStorage.getItem(POST_TRAFFIC_KEY)||'[]');
      return Array.isArray(rows)?rows.filter(n=>Number.isFinite(n)&&n<=now&&now-n<61000).slice(-70):[];
    }catch(_){return []}
  }
  const CRITICAL_TRAFFIC_OPS=new Set(['INTERACTION_CREATE','INTERACTION_MESSAGE','INTERACTION_CHAT_TEXT','INTERACTION_CHAT_IMAGE',
    'INTERACTION_PAYMENT_FORM','INTERACTION_PAYMENT','INTERACTION_RECEIPT_UPLOAD',
    'INTERACTION_CANCEL','INTERACTION_COMMUNICATION_CLOSE']);
  // FORM POSTs (including the receipt-upload prerequisite) outrank optional
  // device registration and durable close-outbox replay, without bypassing
  // the server's shared GET/POST limiter or its 429 cooldown.
  const FORM_SEND_TRAFFIC_OPS=new Set([
    'INTERACTION_MESSAGE','INTERACTION_PAYMENT_FORM','INTERACTION_RECEIPT_UPLOAD','INTERACTION_CHAT_TEXT','INTERACTION_CHAT_IMAGE'
  ]);
  let pendingInteractivePosts=0;
  // Only the foreground, writable customer chat receives a reserved traffic
  // allowance. Never change the first/second FORM decision-read priorities.
  let interactiveChatOpen=false;
  function setChatPriorityActive(active){interactiveChatOpen=active===true}
  function trafficAllowance(action){
    // Critical order/payment decisions must never wait behind the former
    // six-status reservation. GET responses are authorized by the server,
    // and the server applies its own GET 60/min IP limiter.
    if(action.operation==='INTERACTION_STATUS')
      return action.chatNotification===true?(action.background===true?4:8):
        interactiveChatOpen?(action.background===true?3:(action.wsWake===true?8:6)):
        (action.background===true?4:(action.wsWake===true?36:30));
    if(action.background===true)return interactiveChatOpen?3:7;
    if(CRITICAL_TRAFFIC_OPS.has(action.operation))return 10;
    // Keep noncritical device/availability calls sparse.
    return 7;
  }
  function recentInteractionCalls(now=Date.now()){
    try{
      const rows=JSON.parse(root.localStorage.getItem(TRAFFIC_KEY)||'[]');
      return Array.isArray(rows)?rows.filter(n=>Number.isFinite(n)&&n<=now&&now-n<61000).slice(-70):[];
    }catch(_){return []}
  }
  function traceNetwork(action,stage,elapsed=0){
    if(!['INTERACTION_CREATE','INTERACTION_MESSAGE','INTERACTION_CHAT_TEXT','INTERACTION_STATUS','INTERACTION_PAYMENT_FORM','INTERACTION_RECEIPT_UPLOAD'].includes(action.operation))return;
    traceOrder(action.operation+'_'+stage,elapsed);
  }
  // Native diagnostics accept only fixed operation/event enums and numeric
  // counts/durations. Never include message text, customer data or IDs.
  function traceTraffic(action,event,used,metricMs){
    try{
      root.AndroidBridge?.orderTrafficDiagnostic?.(action.operation,event,
        Math.max(0,Math.min(70,Math.trunc(Number(used)||0))),
        Math.max(0,Math.min(300000,Math.round(Number(metricMs)||0))));
    }catch(_){}
  }
  function announceChatPostState(action,state){
    if(action.operation!=='INTERACTION_CHAT_TEXT')return;
    try{
      root.dispatchEvent(new root.CustomEvent('b3-chat-send-traffic',{detail:{state}}));
    }catch(_){}
  }
  async function waitForTrafficBudget(action){
    if(!TRAFFIC_OPS.has(action.operation))return;
    const statusRead=action.operation==='INTERACTION_STATUS';
    const budgetStart=Date.now();
    let lastBlockedUntil=0,lastAllowance=-1,priorityBlocked=false;
    traceNetwork(action,'BUDGET_ENTER');
    while(true){
      // Passive tasks must never take the last available slot ahead of a
      // FORM already waiting. Explicit cancel/close isn't marked background.
      if(pendingInteractivePosts>0&&(action.background===true||
         action.operation==='INTERACTION_DEVICE'||action.operation==='AGENT_AVAILABILITY'||
         (interactiveChatOpen&&action.operation==='INTERACTION_STATUS'&&
          action.wsWake!==true))){
        if(!priorityBlocked){
          traceTraffic(action,'WAIT_FORM_PRIORITY',recentInteractionCalls().length,0);
          priorityBlocked=true;
        }
        await new Promise(resolve=>root.setTimeout(resolve,250));
        continue;
      }
      priorityBlocked=false;
      // The in-flight request may be promoted by a WebSocket hint; recompute
      // priority on each attempt instead of freezing it at queue entry.
      const terminalClose=action.operation==='INTERACTION_COMMUNICATION_CLOSE'&&action.background!==true;
      const allowance=trafficAllowance(action);
      const now=Date.now(),shared=recentInteractionCalls(now),posts=recentPostCalls(now);
      const rows=terminalClose?posts:shared;
      const postWait=!GET_TRAFFIC_OPS.has(action.operation)&&posts.length>=(terminalClose?10:9)?posts[0]+61000:now;
      const next=Math.max(blockedUntil,postWait,rows.length>=allowance?rows[0]+61000:now);
      if(next<=now){
        shared.push(now);root.localStorage.setItem(TRAFFIC_KEY,JSON.stringify(shared));
        if(!GET_TRAFFIC_OPS.has(action.operation)){posts.push(now);root.localStorage.setItem(POST_TRAFFIC_KEY,JSON.stringify(posts));}
        const waitedMs=Date.now()-budgetStart;
        traceTraffic(action,'ADMITTED',rows.length,waitedMs);
        traceNetwork(action,'BUDGET_EXIT',waitedMs);
        return;
      }
      if(next!==lastBlockedUntil||allowance!==lastAllowance){
        const reason=blockedUntil>now?'WAIT_SERVER429':
          statusRead?'WAIT_GET_CAP':
          CRITICAL_TRAFFIC_OPS.has(action.operation)?'WAIT_SHARED':'WAIT_BACKGROUND';
        // metricMs is estimated remaining wait here; ADMITTED is actual wait.
        traceTraffic(action,reason,rows.length,next-now);
        traceNetwork(action,'BUDGET_BLOCKED',next-now);
        announceChatPostState(action,'QUEUED');
        lastBlockedUntil=next;lastAllowance=allowance;
      }
      // Periodic wake permits a waiting GET to adopt WebSocket priority,
      // without creating another GET or bypassing a real HTTP 429 cooldown.
      await new Promise(resolve=>root.setTimeout(resolve,
        Math.min(statusRead||action.operation==='INTERACTION_CHAT_TEXT'||terminalClose?500:60000,
          Math.max(20,next-now))));
      // Never send payment after the local clock expires while rate-limited.
      if(['INTERACTION_PAYMENT_FORM','INTERACTION_RECEIPT_UPLOAD'].includes(action.operation)){
        const current=readInteraction();
        if(!current||current.interactionId!==action.interactionId||
           !paymentCheckoutAllowed(current)){
          traceTraffic(action,'PAYMENT_EXPIRED',recentInteractionCalls().length,
            Date.now()-budgetStart);
          throw Error('El plazo de pago terminó durante la espera. No se enviará el comprobante.');
        }
      }
    }
  }
  async function nativeRequest(action) {
    if (!root.AndroidBridge || typeof root.AndroidBridge.orderAvailabilityRequest !== 'function')
      throw Error('La conexión segura de pedidos requiere la aplicación Android actualizada.');
    const queuedAt=Date.now();
    const commercialPost=FORM_SEND_TRAFFIC_OPS.has(action.operation);
    if(commercialPost)pendingInteractivePosts++;
    try{
      traceNetwork(action,'REQUEST_START');
      await waitForTrafficBudget(action);
      const budgetWaitMs=Date.now()-queuedAt;
      if(budgetWaitMs>=200)
        console.info('[B3 order timing] traffic_budget_wait',action.operation,budgetWaitMs+'ms');
      const sentAt=Date.now();
      if(action.operation==='INTERACTION_COMMUNICATION_CLOSE')console.info('[B3 order timing] close_http_start',budgetWaitMs+'ms');
      announceChatPostState(action,'HTTP_START');
      traceNetwork(action,'HTTP_START',sentAt-queuedAt);
      try{
        const response=await nativeRequestRaw(action);
        traceNetwork(action,'HTTP_DONE',Date.now()-sentAt);
        if(['INTERACTION_CREATE','INTERACTION_MESSAGE','INTERACTION_CHAT_TEXT','INTERACTION_STATUS','INTERACTION_PAYMENT_FORM','INTERACTION_RECEIPT_UPLOAD'].includes(action.operation))
          traceOrder('RESPONSE_HTTP_'+(Number(response?.status)||0));
        if(TRAFFIC_OPS.has(action.operation)&&Number(response?.status)===429){
          blockedUntil=Math.max(blockedUntil,Date.now()+61000);
          traceTraffic(action,'HTTP_429',recentInteractionCalls().length,61000);
        }
        console.info('[B3 order timing] http',action.operation,Number(response?.status)||0,(Date.now()-sentAt)+'ms');
        return response;
      }catch(error){
        traceNetwork(action,'HTTP_FAILED',Date.now()-sentAt);
        console.info('[B3 order timing] http_failed',action.operation,(Date.now()-sentAt)+'ms');
        throw error;
      }
    }finally{
      if(commercialPost)pendingInteractivePosts--;
    }
  }
  function nativeRequestRaw(action) {
    const requestId = 'oa_' + (++sequence);
    return new Promise((resolve,reject) => {
      const timer = root.setTimeout(() => {
        requests.delete(requestId);
        const error = Error('La consulta tardó demasiado. Puedes volver a comprobar sin duplicar tu solicitud.');
        error.code = 'TIMEOUT';
        reject(error);
      }, ['INTERACTION_RECEIPT_UPLOAD','INTERACTION_CHAT_IMAGE'].includes(action.operation)?65000:['INTERACTION_MESSAGE','INTERACTION_PAYMENT_FORM'].includes(action.operation)?35000:25000);
      requests.set(requestId,{resolve,reject,timer});
      try {
        root.AndroidBridge.orderAvailabilityRequest(JSON.stringify({...action,requestId}));
      } catch (_) {
        root.clearTimeout(timer);
        requests.delete(requestId);
        reject(Error('No se pudo iniciar la consulta segura.'));
      }
    });
  }
  async function execute(entry) {
    if (!entry || !TOKEN.test(entry.token) || !UUID.test(entry.idempotencyKey))
      throw Error('No existe una solicitud de validación válida.');
    const action = entry.validationId ?
      {operation:'GET',validationId:entry.validationId,validationToken:entry.token} :
      {operation:'POST',idempotencyKey:entry.idempotencyKey,body:entry.body};
    const response = await nativeRequest(action);
    const code = Number(response.status);
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    if (code !== 200 && code !== 202) {
      const err = Error(code===429?'Demasiadas consultas. Intenta nuevamente en unos segundos.':
        code===409?'La carta o los locales cambiaron. Actualiza tu pedido antes de volver a validar.':
        code===422?'La dirección necesita más detalles. Revísala.':
        code===404?'Esta validación ya no está disponible. Inicia una nueva solicitud.':
        'No se pudo validar el pedido en este momento.');
      err.httpStatus = code;
      // A missing/unauthorized/conflicting validation cannot be recovered with the old token.
      // Rate limits, server failures and network timeouts preserve idempotency for safe retries.
      if (code === 401 || code === 404 || code === 409) clear();
      throw err;
    }
    if (!UUID.test(data.validationId) || typeof data.status !== 'string' ||
      !['CHECKING_STORES','WAITING_APPROVAL','CREATE_UNCERTAIN','READY_FOR_PAYMENT','UNAVAILABLE','VALIDATION_ERROR','CANCELLED'].includes(data.status) ||
      (entry.validationId && entry.validationId !== data.validationId))
      throw Error('El servidor devolvió una validación incompleta o inconsistente.');
    entry.validationId = data.validationId;
    entry.lastStatus = data.status;
    save(entry);
    return data;
  }
  async function checkConnection() {
    // A readiness failure does not imply that the HTTPS tunnel itself is down.
    // Check the live endpoint only on failure, using read-only GET calls.
    const result = await nativeRequest({operation:'HEALTH'});
    const status = Number(result.status);
    const online = status === 200 && result.data?.status === 'ready';
    if (online) return {online:true,status,liveOnline:true,liveStatus:200};
    let liveStatus = null;
    try {
      const live = await nativeRequest({operation:'HEALTH_LIVE'});
      liveStatus = Number(live.status);
    } catch (_) { /* Readiness status remains authoritative. */ }
    return {online:false,status,liveOnline:liveStatus===200 && liveStatus!==null,
      liveStatus};
  }
  // Separate public mobile contract: no TU VERSO S2S token is ever present in Android.
  const INTERACTION_KEY = 'b3-mobile-interaction-request-v1';
  function responseError(response,context) {
    const status = Number(response?.status);
    const message = typeof response?.data?.error === 'string' ? response.data.error : '';
    const error = Error(status===429?context+': demasiadas consultas (HTTP 429).':
      status===409?context+': '+(message || 'La sede o el catálogo cambiaron. Verifica la configuración.')+' (HTTP 409).':
      status===503?context+' (HTTP 503): el Administrador no pudo completar esta operación. Revisa esta etapa específica; no implica necesariamente que TU VERSO esté desconectado.':
      context+' (HTTP '+(status || 'sin respuesta')+').');
    error.httpStatus = status;
    return error;
  }
  async function checkAgentAvailability({appId,storeId}) {
    if(typeof appId!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,149}$/.test(appId)||
      !UUID.test(storeId)) throw Error('Identificadores de sede o aplicación inválidos.');
    const response = await nativeRequest({operation:'AGENT_AVAILABILITY',appId,storeId});
    if(Number(response.status)!==200) throw responseError(response,'No se pudo consultar disponibilidad del asesor');
    const data=response.data||{};
    if(data.storeId!==storeId || !['AVAILABLE','UNAVAILABLE'].includes(data.status)||
       typeof data.available!=='boolean'||data.available!==(data.status==='AVAILABLE')||
       data.reservation!==false)
      throw Error('La disponibilidad de TU VERSO no corresponde a la sede solicitada.');
    return {storeId,status:data.status,available:data.available,checkedAt:data.checkedAt};
  }
  async function quoteDelivery({appId,storeId,address,district,latitude,longitude,useGps}) {
    if(typeof appId!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,149}$/.test(appId))
      throw Error('Identificador de aplicación inválido.');
    if(typeof address!=='string'||address.trim().length<6||typeof district!=='string'||
       district.trim().length<2) throw Error('Confirma la dirección para cotizar delivery.');
    const body={appId,mode:'delivery',address:address.trim(),district:district.trim(),
      city:'Lima',country:'Perú',useGps:useGps===true||Number.isFinite(latitude)&&Number.isFinite(longitude)};
    if(storeId!==undefined){
      if(!UUID.test(storeId))throw Error('La sede a cotizar no es válida.');
      body.storeId=storeId;
    }
    if(Number.isFinite(latitude)&&Number.isFinite(longitude)){
      body.latitude=latitude;body.longitude=longitude;
    }
    const response=await nativeRequest({operation:'DELIVERY_QUOTE',body});
    if(Number(response.status)!==200)throw responseError(response,'No se pudo cotizar el delivery');
    const data=response.data||{};
    if(!UUID.test(data.storeId)||(storeId&&data.storeId!==storeId)||
       !Number.isSafeInteger(data.revision)||data.revision<1||
       data.mode!=='delivery'||!Number.isFinite(Number(data.deliveryFeePen))||
       data.deliveryFeePen==null||Number(data.deliveryFeePen)<0||
       !Array.isArray(data.paymentMethods))
      throw Error('El Administrador devolvió una cotización incompleta.');
    return data;
  }
  function readInteraction() {
    try{
      const entry=JSON.parse(root.localStorage.getItem(INTERACTION_KEY)||'null');
      if(!entry||!UUID.test(entry.idempotencyKey)||
        typeof entry.fingerprint!=='string'||!entry.body||
        !['PREPARED','SUBMITTING','PENDING','ACCEPTED','REJECTED','CANCELLED','EXPIRED'].includes(entry.status)||
        (entry.interactionId&&!UUID.test(entry.interactionId)))return null;
      return entry;
    }catch(_){return null;}
  }
  // Keep completed, payment-approved interactions available for independent
  // tracking and surveys after a customer starts another purchase.
  const PAID_ARCHIVE_KEY='b3-mobile-paid-interactions-v1';
  function paidArchive(){
    try{
      const records=JSON.parse(root.localStorage.getItem(PAID_ARCHIVE_KEY)||'{}');
      return records&&typeof records==='object'&&!Array.isArray(records)?records:{};
    }catch(_){return {}}
  }
  function readOrderInteraction(interactionId){
    if(!UUID.test(interactionId||''))return null;
    const current=readInteraction();
    if(current?.interactionId===interactionId&&
       current.paymentConfirmation?.status==='ACCEPTED')return current;
    const archived=paidArchive()[interactionId];
    return archived?.interactionId===interactionId&&
      UUID.test(archived.idempotencyKey||'')&&UUID.test(archived.body?.storeId||'')&&
      archived.paymentConfirmation?.status==='ACCEPTED'&&
      UUID.test(archived.paymentConfirmation.agentMessageId||'')?archived:null;
  }
  function archiveConfirmedInteraction(interactionId){
    const entry=readInteraction();
    if(!entry||entry.interactionId!==interactionId||!UUID.test(interactionId)||
       entry.paymentConfirmation?.status!=='ACCEPTED'||
       !UUID.test(entry.paymentConfirmation.agentMessageId||''))return false;
    const archive=paidArchive();
    archive[interactionId]=entry;
    // Match the 60-day local order history; keep at most the latest 100.
    const recent=Object.entries(archive)
      .filter(([,v])=>Number.isFinite(v?.createdAt)&&
        Date.now()-v.createdAt<61*24*3600000)
      .sort((a,b)=>b[1].createdAt-a[1].createdAt).slice(0,100);
    // Persist the authorization and conversation snapshot before releasing it.
    root.localStorage.setItem(PAID_ARCHIVE_KEY,JSON.stringify(Object.fromEntries(recent)));
    root.localStorage.removeItem(INTERACTION_KEY);
    root.localStorage.removeItem(SERIES_KEY);
    clear();
    return true;
  }
  function persistInteraction(entry) {
    // An old async poll must never overwrite a newly created interaction.
    const current=readInteraction();
    if(entry?.interactionId&&
       (paidArchive()[entry.interactionId]||
        (current?.interactionId&&current.interactionId!==entry.interactionId)))return entry;
    root.localStorage.setItem(INTERACTION_KEY,JSON.stringify(entry));return entry;
  }
  // Poll and FORM POST can hold different snapshots of the same interaction.
  // Never let a stale status read erase an in-flight message's cooldown or ACK.
  function syncFormDeliveryState(entry) {
    const current=readInteraction();
    if(!entry||!current||current.interactionId!==entry.interactionId||
       current.idempotencyKey!==entry.idempotencyKey)return entry;
    for(const key of ['messageDelivered','orderFormAcknowledgedAt','orderAcceptanceDeadline','orderAcceptanceExpired','messageIdempotencyKey','messageRetryAt',
      'message429Attempts','messageDeliveryUncertain','messageDeliveryBlocked','paymentConfirmation','receiptUpload',
      'paymentStartedAt','paymentExpiresAt','paymentDurationMinutes','paymentClockSource','paymentCheckoutReady','paymentConfirmationRequired','paymentConfirmationMinutes','personalPushRegistered']){
      if(Object.prototype.hasOwnProperty.call(current,key))entry[key]=current[key];
      else delete entry[key];
    }
    return entry;
  }
  // Only locally confirmed milestones are recorded; no simulated server replies.
  // Records stay within the same private, per-device interaction entry.
  const ACTIVITY_TYPES=new Set(['prepared','created','detail_delivered','accepted',
    'rejected','expired','cancelled','cancel_requested','cancelled_before_send','payment_window']);
  function recordActivity(entry,type) {
    if(!entry||!ACTIVITY_TYPES.has(type))return entry;
    const events=Array.isArray(entry.activity)?entry.activity.filter(e=>e&&
      ACTIVITY_TYPES.has(e.type)&&Number.isFinite(e.at)).slice(-39):[];
    if(!events.some(e=>e.type===type)){
      events.push({type,at:Date.now()});
      entry.activity=events;
      persistInteraction(entry);
    }
    return entry;
  }
  // Store the exact display ticket once, separate from the CREATE payload.
  // No Cliente or Teléfono fields: identity already travels with customer.
  function normalizeOrderForm(form) {
    if(form?.title==='VALIDACIÓN DE RECOJO'){
      if(form.subtitle!=='Confirmar disponibilidad de productos para retiro en tienda'||
         !Array.isArray(form.fields)||form.fields.length<6||form.fields.length>7)
        throw Error('El FORM de recojo no cumple el contrato.');
      const labels=form.fields.map(x=>x?.variable).join('|');
      if(labels!=='Cliente|Celular|Productos|Subtotal|Tienda de recojo|Modalidad'&&
         labels!=='Cliente|Celular|Productos|Subtotal|Tienda de recojo|Modalidad|Fecha y hora'&&
         labels!=='Cliente|Celular|Tienda de recojo|Modalidad|Productos|Subtotal'&&
         labels!=='Cliente|Celular|Tienda de recojo|Modalidad|Fecha y hora|Productos|Subtotal')
        throw Error('Las variables del FORM de recojo no coinciden.');
      if(form.fields.some(x=>!x||typeof x.value!=='string'||!x.value.trim()||
         x.value.length>500||typeof x.variable!=='string'||x.variable.length>80))
        throw Error('Campos inválidos del FORM de recojo.');
      if(!['Retirar ahora','Recojo programado'].includes(form.fields.find(f=>f.variable==='Modalidad').value)||
         (form.fields.length===7)!==(form.fields.find(f=>f.variable==='Modalidad').value==='Recojo programado'))
        throw Error('Modalidad de recojo inconsistente.');
      return {title:form.title,subtitle:form.subtitle,
        fields:form.fields.map(x=>({variable:x.variable,value:x.value}))};
    }
    if(!form||typeof form!=='object'||Array.isArray(form)||
      Object.keys(form).some(k=>!['title','subtitle','fields'].includes(k))||
      !((form.title==='VALIDACIÓN DE PEDIDO'&&form.subtitle==='Confirmar disponibilidad para delivery')||
        (form.title==='VALIDACIÓN DE RESERVA'&&form.subtitle==='Confirmar disponibilidad para delivery programado'))||
      !Array.isArray(form.fields)||form.fields.length<3||form.fields.length>10)
      throw Error('La validación requiere productos, subtotal y dirección (máximo diez variables).');
    const fields=form.fields.map(item=>{
      if(!item||typeof item!=='object'||Array.isArray(item)||
        Object.keys(item).some(k=>!['variable','value'].includes(k))||
        typeof item.variable!=='string'||item.variable.length>80||
        typeof item.value!=='string'||!item.value.trim()||item.value.length>500||
        /[\x00-\x1f]/.test(item.value))
        throw Error('Los campos del FORM no corresponden al contrato de aprobación.');
      return {variable:item.variable,value:item.value};
    });
    const scheduled=form.title==='VALIDACIÓN DE RESERVA';
    if(scheduled&&(fields[0]?.variable!=='Fecha'||!fields[0].value.trim()))throw Error('Confirma la fecha de reserva.');
    const ticketFields=scheduled?fields.slice(1):fields.slice();
    if(ticketFields[0]?.variable==='Dirección y referencia')ticketFields.push(ticketFields.shift());
    const labels=ticketFields.map(f=>f.variable);
    const productFields=ticketFields.length-2;
    const legacy=labels.join('|')==='Productos|Subtotal|Dirección y referencia';
    const indexed=productFields>=1&&productFields<=8&&
      labels.slice(0,productFields).every((name,i)=>
        name==='Producto '+(i+1)||
        (i===7&&name==='Productos 8 en adelante'))&&
      labels[productFields]==='Subtotal'&&
      labels[productFields+1]==='Dirección y referencia';
    const productNames=labels.slice(0,productFields);
    const uniqueNames=new Set(productNames.map(x=>x.trim().toLocaleLowerCase('es-PE')));
    const named=productFields>=1&&productFields<=8&&
      uniqueNames.size===productNames.length&&
      productNames.every((name,i)=>name.trim()&&
       !['subtotal','dirección y referencia','productos'].includes(name.trim().toLocaleLowerCase('es-PE'))&&
       (name!=='Productos restantes'||i===productFields-1))&&
      labels[productFields]==='Subtotal'&&
      labels[productFields+1]==='Dirección y referencia'&&
      ticketFields.slice(0,productFields).every((field,i)=>
       field.variable==='Productos restantes'&&i===productFields-1?
        field.value.includes(' × S/ '):
        /^\d+ × S\/ \d+(?:\.\d{2})?$/.test(field.value));
    if(!legacy&&!indexed&&!named)throw Error('El FORM tiene nombres de variables incompatibles.');
    return {title:form.title,subtitle:form.subtitle,fields};
  }
  // Diagnostic metadata only. No UUIDs, client identity, addresses or JSON bodies.
  function formTrace(stage,fieldCount,status=0,returnedType='NONE',outcome='UNKNOWN') {
    try{
      root.AndroidBridge?.orderFormDiagnostic?.(stage,fieldCount,status,
        returnedType==='FORM'?'FORM':returnedType==='TEXT'?'TEXT':'OTHER',outcome);
    }catch(_){/* Diagnostics cannot interrupt checkout. */}
  }
  function expireOrderAcceptance(entry){
    const latest=readInteraction();
    if(!latest||latest.interactionId!==entry?.interactionId||latest.idempotencyKey!==entry.idempotencyKey||latest.status!=='PENDING'||latest.orderAcceptanceRequired!==true||!Number.isFinite(latest.orderAcceptanceDeadline)||Date.now()<latest.orderAcceptanceDeadline)return false;
    queueCommunicationClose(latest,'CLIENT_CANCELLED');
    latest.orderAcceptanceExpired=true;latest.status='EXPIRED';persistInteraction(latest);return true;
  }
  function hasOrderApproval(entry){
    return entry?.status==='ACCEPTED'&&(entry.agentDecision==='ACCEPTED'||
      (entry.orderApprovalSource==='PUBLISHED_POLICY'&&entry.orderAcceptanceRequired===false&&entry.messageDelivered===true));
  }
  function applyOrderAcceptancePolicy(entry){
    const latest=readInteraction();
    if(!latest||latest.interactionId!==entry?.interactionId||latest.idempotencyKey!==entry.idempotencyKey)return null;
    if(latest.orderAcceptanceRequired!==false||latest.messageDelivered!==true||latest.status!=='PENDING'||latest.agentDecision==='REJECTED')return latest;
    latest.status='ACCEPTED';latest.orderApprovalSource='PUBLISHED_POLICY';
    return persistInteraction(latest);
  }
  function prepareInteraction({appId,storeId,catalogRevision,items,address,district,customer,orderForm,orderAcceptanceRequired=true,orderAcceptanceMinutes=null,orderTriedStores=[]}) {
    if(typeof appId!=='string'||!UUID.test(storeId)||
      !Number.isSafeInteger(catalogRevision)||catalogRevision<1||
      !Array.isArray(items)||items.length<1||items.length>50||
      !items.every(i=>i&&UUID.test(i.productId)&&Number.isInteger(i.quantity)&&
        i.quantity>=1&&i.quantity<=99))
      throw Error('La solicitud de atención no tiene sede, revisión o productos publicados válidos.');
    // Attach the verified contact for every new interaction, including pickup.
    // Pickup has no delivery address: never invent one.
    let safeCustomer;
    if(customer!==undefined){
      const field=(value,min,max)=>typeof value==='string'&&value.trim().length>=min&&
        value.length<=max&&!/[\x00-\x1f]/.test(value);
      const mode=customer?.mode;
      const allowed=mode==='delivery'
        ?['firstName','lastName','phone','address','district','reference','mode','email']
        :['firstName','lastName','phone','mode','email'];
      if(!customer||typeof customer!=='object'||Array.isArray(customer)||
        !['delivery','pickup'].includes(mode)||
        Object.keys(customer).some(k=>!allowed.includes(k))||
        !field(customer.firstName,2,60)||!field(customer.lastName,2,60)||
        typeof customer.phone!=='string'||!/^\+[1-9][0-9]{6,14}$/.test(customer.phone))
        throw Error('Completa nombres, apellidos y celular internacional antes de enviar el pedido.');
      safeCustomer={firstName:customer.firstName.trim(),lastName:customer.lastName.trim(),
        phone:customer.phone,mode};
      if(customer.email!==undefined){
        if(!field(customer.email,3,150)||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email.trim()))throw Error('Verifica el correo electrónico');
        safeCustomer.email=customer.email.trim();
      }
      if(mode==='delivery'){
        if(!field(customer.address,6,180)||!field(customer.district,2,80)||
          (customer.reference!==undefined&&
           (typeof customer.reference!=='string'||customer.reference.length>180||
            /[\x00-\x1f]/.test(customer.reference))))
          throw Error('Completa la dirección de entrega.');
        safeCustomer.address=customer.address.trim();
        safeCustomer.district=customer.district.trim();
        safeCustomer.reference=String(customer.reference||'').trim();
        if(safeCustomer.address!==String(address||'').trim()||
          safeCustomer.district!==String(district||'').trim())
          throw Error('La dirección de la solicitud no coincide con la confirmada.');
      }
    }
    const body={appId,storeId,catalogRevision,customerExternalId:externalCustomerId(),
      items:items.map(i=>({productId:i.productId,quantity:i.quantity}))
        .sort((a,b)=>a.productId.localeCompare(b.productId))};
    if(safeCustomer)body.customer=safeCustomer;
    // Every customer-attached order must have an approval ticket before its message POST.
    // Do not change the CREATE payload or reissue an existing interaction.
    const formSnapshot=orderForm===undefined?null:normalizeOrderForm(orderForm);
    if(safeCustomer&&!formSnapshot)
      throw Error('La aprobación del pedido requiere un ticket FORM válido.');
    const fingerprint=JSON.stringify({...body,address:String(address||'').trim(),
      district:String(district||'').trim()});
    const prior=readInteraction();
    if(prior?.fingerprint===fingerprint&&!['REJECTED','CANCELLED','EXPIRED'].includes(prior.status)){
      // An older pending request may lack the ticket; upgrade the same request in place.
      // Never replace a snapshot that has already been sent or prepared.
      if(safeCustomer&&formSnapshot&&!prior.orderForm&&prior.messageDelivered!==true){
        prior.orderForm=formSnapshot;
        persistInteraction(prior);
      }
      return prior;
    }
    if(prior&&!['PREPARED','REJECTED','CANCELLED','EXPIRED'].includes(prior.status))
      throw Error('Ya existe una solicitud de atención iniciada. No enviaremos otro formulario mientras no se confirme su resolución.');
    const now=Date.now();
    const creationKey=uuid();
    let formKey=uuid();
    while(formKey===creationKey)formKey=uuid();
    return persistInteraction({fingerprint,body,
      ...(formSnapshot?{orderForm:formSnapshot}:{}),
      idempotencyKey:creationKey,messageIdempotencyKey:formKey,
      interactionId:null,status:'PREPARED',createdAt:now,orderAcceptanceRequired:orderAcceptanceRequired!==false,
      orderAcceptanceMinutes:Number.isInteger(orderAcceptanceMinutes)&&orderAcceptanceMinutes>0?orderAcceptanceMinutes:null,
      orderTriedStores:[...new Set(orderTriedStores.filter(id=>UUID.test(id)))],
      activity:[{type:'prepared',at:now}]});
  }
  async function createInteraction(entry) {
    traceOrder('CREATE_ENTER');
    if(!entry||!UUID.test(entry.idempotencyKey)||!entry.body)
      throw Error('No existe una solicitud de atención válida.');
    if(['PENDING','ACCEPTED'].includes(entry.status)&&UUID.test(entry.interactionId))
      return {interactionId:entry.interactionId,status:'PENDING',storeId:entry.body.storeId};
    entry.status='SUBMITTING';
    persistInteraction(entry); // Persist before network I/O: reuse the same key after timeout.
    const response=await nativeRequest({operation:'INTERACTION_CREATE',
      idempotencyKey:entry.idempotencyKey,body:entry.body});
    const status=Number(response.status);
    if(status!==201&&status!==200){
      if(status===409||status===400)
        {entry.status='PREPARED';persistInteraction(entry);}
      throw responseError(response,'No se pudo crear la interacción');
    }
    const data=response.data||{};
    if(!UUID.test(data.interactionId)||!['PENDING','ACCEPTED','REJECTED','EXPIRED'].includes(data.status)||
      data.storeId!==entry.body.storeId||
      typeof data.externalReference!=='string'||!data.externalReference.startsWith('mobile:'))
      throw Error('La respuesta de TU VERSO no confirmó una interacción pendiente válida.');
    // Persist the server-confirmed interaction before the separate message POST.
    traceOrder('CREATE_ACK');
    entry.status='PENDING';entry.interactionId=data.interactionId;
    entry.messageDelivered=!entry.body.customer&&!entry.orderForm;
    persistInteraction(entry);
    recordActivity(entry,'created'); // Confirmed by the Administrator's 200/201 response.
    return {...data,status:'PENDING'};
  }
  async function sendInteractionMessage(entry) {
    traceOrder('FORM_SEND_ENTRY');
    const interactionId=entry?.interactionId;
    if(UUID.test(interactionId)&&formPostsInFlight.has(interactionId)){
      traceOrder('FORM_ALREADY_IN_FLIGHT');
      return formPostsInFlight.get(interactionId);
    }
    const task=sendInteractionMessageOnce(entry);
    if(UUID.test(interactionId))formPostsInFlight.set(interactionId,task);
    try{return await task;}
    finally{
      if(formPostsInFlight.get(interactionId)===task)formPostsInFlight.delete(interactionId);
    }
  }
  async function sendInteractionMessageOnce(entry) {
    traceOrder('FORM_VALIDATE_START');
    syncFormDeliveryState(entry);
    if(!entry||!UUID.test(entry.interactionId)||!UUID.test(entry.idempotencyKey)||
       !(['delivery','pickup'].includes(entry.body?.customer?.mode)||entry.orderForm?.title==='VALIDACIÓN DE RECOJO')||
       !['PENDING','ACCEPTED'].includes(entry.status))
      throw Error('No existe una solicitud de aprobación pendiente.');
    if(entry.messageDelivered===true)return {interactionId:entry.interactionId,delivered:true};
    if(entry.messageDeliveryUncertain===true){
      const error=Error('La entrega del FORM no se pudo comprobar. No se reenviará automáticamente: se requiere confirmación del servidor.');
      error.code='FORM_DELIVERY_UNCERTAIN';throw error;
    }
    if(entry.messageDeliveryBlocked===true){
      const error=Error('El Administrador no confirmó el tipo FORM; no reenviamos el pedido.');
      error.code='FORM_CONTRACT_REJECTED';throw error;
    }
    // Persisted cooldown survives app restarts; no repeated POST during HTTP 429.
    if(Number.isFinite(entry.messageRetryAt)&&entry.messageRetryAt>Date.now()){
      const error=Error('El FORM tiene un reintento programado, sin crear otra interacción.');
      error.code='FORM_RETRY_DELAY';
      error.retryAfterMs=entry.messageRetryAt-Date.now();
      throw error;
    }
    if(!entry.orderForm)
      throw Error('Falta el ticket FORM obligatorio para la aprobación del pedido.');
    const messageBody={type:'FORM',appId:entry.body.appId,storeId:entry.body.storeId,
      form:normalizeOrderForm(entry.orderForm)};
    // Store a separate stable idempotency key BEFORE making any network request.
    if(!UUID.test(entry.messageIdempotencyKey)||entry.messageIdempotencyKey===entry.idempotencyKey){
      let next=uuid();
      while(next===entry.idempotencyKey)next=uuid();
      entry.messageIdempotencyKey=next;
      persistInteraction(entry);
    }
    formTrace('JS_BUILD',messageBody.form.fields.length,0,'FORM');
    traceOrder('FORM_PAYLOAD_READY');
    let response;
    const formSendAt=Date.now();
    try{
      traceOrder('FORM_POST_REQUEST');
      traceOrder('FORM1_SEND_ATTEMPT');
      response=await nativeRequest({operation:'INTERACTION_MESSAGE',
        interactionId:entry.interactionId,accessKey:entry.idempotencyKey,
        idempotencyKey:entry.messageIdempotencyKey,body:messageBody});
      traceOrder('FORM1_SEND_TO_ACK',Date.now()-formSendAt);
    }catch(error){
      traceOrder('FORM1_SEND_FAILED',Date.now()-formSendAt);
      // Timeout / transport failures could happen after the server accepted FORM.
      if(['TIMEOUT','NETWORK_OR_CONTRACT_ERROR','CONNECTION_FAILED','REDIRECT_BLOCKED'].includes(error?.code)){
        entry.messageDeliveryUncertain=true;persistInteraction(entry);
      }
      if(error?.code==='LOCAL_CONTRACT_REJECTED'){
        entry.messageDeliveryBlocked=true;persistInteraction(entry);
      }
      throw error;
    }
    const data=response.data||{};
    formTrace('JS_RESPONSE',messageBody.form.fields.length,Number(response.status),
      data.type,data.delivered===true?'ACK':'NO_ACK');
    if(Number(response.status)!==200){
      const status=Number(response.status);
      if([400,409].includes(status)){
        entry.messageDeliveryBlocked=true;persistInteraction(entry);
      }
      if(status===429){
        traceOrder('FORM_HTTP_429');
        // Each 429 increases the delay: 30 s, 60 s, 120 s, 240 s, then 5 min.
        // The message payload, interaction and idempotency key do not change.
        const attempts=Math.min(20,(Number.isInteger(entry.message429Attempts)?
          Math.max(0,entry.message429Attempts):0)+1);
        const backoffMs=Math.min(300000,30000*Math.pow(2,Math.min(4,attempts-1)));
        entry.message429Attempts=attempts;
        entry.messageRetryAt=Date.now()+backoffMs;
        persistInteraction(entry);
      }
      if(status===503){
        entry.messageDeliveryUncertain=true;persistInteraction(entry);
      }
      if(status===400&&data.error==='Datos de solicitud de texto inválidos'){
        const error=Error('HTTP 400: el Administrador solo admite el contrato TEXT en /message y rechaza type FORM.');
        error.httpStatus=400;error.code='ADMIN_FORM_UNSUPPORTED';throw error;
      }
      throw responseError(response,'No se pudo confirmar el ticket del pedido');
    }
    if(data.interactionId!==entry.interactionId||data.delivered!==true||
       !UUID.test(data.messageId)||data.type!=='FORM'){
      // A 200 without explicit FORM acknowledgement is NOT proof of delivery.
      entry.messageDeliveryBlocked=true;persistInteraction(entry);
      const error=Error('El Administrador respondió HTTP 200 pero no certificó type FORM y los identificadores del mensaje.');
      error.httpStatus=200;error.code='FORM_ACK_INVALID';throw error;
    }
    traceOrder('FORM_ACK_VERIFIED');
    entry.messageDelivered=true;
    // Record the real FORM acknowledgement once, not the CREATE or agent reply.
    if(!Number.isFinite(entry.orderFormAcknowledgedAt))entry.orderFormAcknowledgedAt=Date.now();
    if(entry.orderAcceptanceRequired===true&&Number.isInteger(entry.orderAcceptanceMinutes)&&entry.orderAcceptanceMinutes>0&&!Number.isFinite(entry.orderAcceptanceDeadline))entry.orderAcceptanceDeadline=entry.orderFormAcknowledgedAt+entry.orderAcceptanceMinutes*60000;
    delete entry.messageRetryAt;
    delete entry.message429Attempts;
    persistInteraction(entry);
    recordActivity(entry,'detail_delivered'); // Only a typed FORM acknowledgement confirms delivery.
    return data;
  }
  const SERIES_KEY='b3-mobile-rejected-stores-v1';
  // Dismiss the rejected checkout after explicit navigation; the independent
  // communication-close outbox remains available for retries.
  function dismissRejectedInteraction(interactionId){
    const entry=readInteraction();
    if((entry?.status!=='REJECTED'&&entry?.paymentConfirmation?.status!=='REJECTED')||!UUID.test(interactionId)||
       entry.interactionId!==interactionId)return false;
    root.localStorage.removeItem(INTERACTION_KEY);
    // A new order is a new consultation, even if the address and store match.
    root.localStorage.removeItem(SERIES_KEY);
    return true;
  }
  function rejectedStores(fingerprint){
    try{
      const data=JSON.parse(root.localStorage.getItem(SERIES_KEY)||'null');
      return data?.fingerprint===fingerprint&&Number.isFinite(data.createdAt)&&Date.now()-data.createdAt<300000&&Array.isArray(data.stores)?
        data.stores.filter(UUID.test.bind(UUID)).slice(0,30):[];
    }catch(_){return []}
  }
  function markRejectedStore(fingerprint,storeId){
    if(!UUID.test(storeId))throw Error('Sede rechazada inválida');
    const stores=[...new Set([...rejectedStores(fingerprint),storeId])].slice(0,30);
    root.localStorage.setItem(SERIES_KEY,JSON.stringify({fingerprint,stores,createdAt:Date.now()}));
    return stores;
  }
  // Pollos B3 mobile owns agent-text decisions and how the order proceeds.
  // Use complete, exact approval/rejection words; never infer from INBOUND text.
  function interpretAgentDecision(agentMessages) {
    for(const message of agentMessages) {
      const text=message.text.trim().toLocaleLowerCase('es-PE').replace(/[.!]+$/,'').trim();
      if(['aceptar','acepto','aceptado','aceptada'].includes(text))
        return {decision:'ACCEPTED',agentMessageId:message.id};
      if(['rechazar','rechazado','rechazada'].includes(text))
        return {decision:'REJECTED',agentMessageId:message.id};
    }
    return {decision:null,agentMessageId:null};
  }
  // Chat and first approval previously sent two independent status GETs
  // while looking for the same acceptance. Share only concurrent, authenticated
  // reads of the exact interaction; later requests still fetch fresh state.
  const statusReadsInFlight=new Map();
  function sharedInteractionStatus(entry,{wsWake=false,background=false,chatNotification=false}={}){
    const identity=entry.interactionId+':'+entry.idempotencyKey;
    const pending=statusReadsInFlight.get(identity);
    if(pending){
      // An explicit My Orders refresh or live decision must promote a queued
      // background tracking GET without issuing a second network request.
      if(!background&&pending.action.background===true){
        pending.action.background=false;
        traceOrder('STATUS_PRIORITY_PROMOTED');
      }
      // Promote the same queued GET instead of waiting behind a stale
      // background read or issuing a duplicate request on a WebSocket hint.
      if(wsWake&&pending.action.wsWake!==true){
        pending.action.wsWake=true;
        traceOrder('STATUS_PRIORITY_PROMOTED');
      }
      if(chatNotification&&pending.action.chatNotification!==true)
        pending.action.chatNotification=true;
      return pending.promise;
    }
    const action={operation:'INTERACTION_STATUS',
      interactionId:entry.interactionId,accessKey:entry.idempotencyKey,
      appId:entry.body.appId,storeId:entry.body.storeId,...(wsWake?{wsWake:true}:{}),
      ...(background?{background:true}:{}),
      ...(chatNotification?{chatNotification:true}:{})};
    const task=nativeRequest(action);
    const shared=task.finally(()=>{
      if(statusReadsInFlight.get(identity)?.promise===shared)statusReadsInFlight.delete(identity);
    });
    statusReadsInFlight.set(identity,{action,promise:shared});
    return shared;
  }
  async function pollInteraction(entry,{wsWake=false,verifiedStatus=null}={}){
    if(!entry||!UUID.test(entry.interactionId)||!UUID.test(entry.idempotencyKey))
      throw Error('No existe interacción para consultar.');
    // The chat may have obtained the SAME authenticated status HTTP response.
    // Reuse only that exact verified snapshot; all authoritative checks below
    // still run and no unverified WebSocket payload becomes approval.
    const response=verifiedStatus?{status:200,data:verifiedStatus}:
      await sharedInteractionStatus(entry,{wsWake});
    if(Number(response.status)!==200)
      throw responseError(response,'No se pudo consultar la decisión del asesor');
    const data=response.data||{};
    if(data.interactionId!==entry.interactionId||data.storeId!==entry.body.storeId||
       !['PENDING','ACCEPTED','REJECTED','EXPIRED','CANCELLED'].includes(data.status)||
       !Array.isArray(data.agentMessages)||data.agentMessages.length>100||
       data.agentMessages.some(m=>!m||!UUID.test(m.id)||typeof m.text!=='string'||
         m.text.length>8000||typeof m.createdAt!=='string'))
      throw Error('La respuesta del asesor no coincide con esta interacción.');
    // FORM delivery state can have changed while the status GET was in flight.
    syncFormDeliveryState(entry);
    if(entry.orderAcceptanceExpired||isCommunicationCloseConfirmed(entry.interactionId))return {decision:null,clientStatus:'EXPIRED'};
    // The Administrator returns only verified OUTBOUND conversation messages.
    // Never replace a verified snapshot after a transient history-read outage.
    if(data.messagesAvailable===true)
      entry.agentMessages=data.agentMessages.slice(-40).map(m=>window.B3ChatImageContract.projectAgentMessage(m));
    // A verified terminal canonical conversation with no commercial decision
    // is a rejection, not an endlessly pending interaction. Require a readable
    // agent-message snapshot: a transient history outage cannot reject an order.
    const canonicalClosed=['RESOLVED','CLOSED'].includes(data.operationalConversationStatus);
    if(typeof data.operationalConversationStatus==='string')entry.operationalConversationStatus=data.operationalConversationStatus;
    // Closure is an authoritative S2S fact even if message history is down.
    // Preserve any previously verified ACEPTADO; never infer one from an outage.
    const verifiedMessages=data.messagesAvailable===true?data.agentMessages:
      Array.isArray(entry.agentMessages)?entry.agentMessages:[];
    const closureDecision=canonicalClosed?interpretAgentDecision(verifiedMessages):null;
    // A formal TU VERSO status takes precedence over chat text, especially rejection/expiry.
    let decision=null,agentMessageId=null;
    if(data.status==='EXPIRED')entry.status='EXPIRED';
    else if(data.status==='CANCELLED')entry.status='CANCELLED';
    else if(data.status==='REJECTED'){entry.status='REJECTED';decision='REJECTED';}
    else if(canonicalClosed){
      decision=closureDecision.decision||(entry.agentDecision==='ACCEPTED'?'ACCEPTED':'REJECTED');
      agentMessageId=closureDecision.agentMessageId||
        (decision==='ACCEPTED'?entry.agentMessageId:null);
      entry.status=decision;
      if(decision==='REJECTED'&&!agentMessageId)
        entry.rejectionReason=data.messagesAvailable===true?'AGENT_CLOSED_WITHOUT_CONFIRMATION':
          'AGENT_CLOSED_UNCONFIRMED';
    }
    else if(data.status==='ACCEPTED'){
      // A technical agent assignment is not a commercial approval. During
      // a temporary history outage preserve only a previously verified answer.
      const agent=interpretAgentDecision(verifiedMessages);
      decision=agent.decision;
      agentMessageId=agent.agentMessageId;
      entry.status=decision||'PENDING';
    }
    else {
      // Do not erase an already verified reply when history is temporarily unavailable.
      const agent=interpretAgentDecision(verifiedMessages);
      decision=agent.decision;agentMessageId=agent.agentMessageId;
      if(decision==='ACCEPTED')entry.status='ACCEPTED';
      else if(decision==='REJECTED')entry.status='REJECTED';
      else entry.status='PENDING';
    }
    if(decision){entry.agentDecision=decision;entry.agentMessageId=agentMessageId;}
    if(entry.status==='PENDING'&&entry.orderApprovalSource==='PUBLISHED_POLICY'&&entry.orderAcceptanceRequired===false&&entry.messageDelivered===true)entry.status='ACCEPTED';
    persistInteraction(entry);
    if(entry.status==='EXPIRED')recordActivity(entry,'expired');
    else if(entry.status==='CANCELLED')recordActivity(entry,'cancelled');
    else if(decision==='ACCEPTED')recordActivity(entry,'accepted');
    else if(decision==='REJECTED')recordActivity(entry,'rejected');
    return {interactionId:data.interactionId,storeId:data.storeId,status:data.status,
      decision,agentMessageId,clientStatus:entry.status};
  }
  // Android owns the checkout clock. Use the timestamp of the verified
  // outbound acceptance message, never a fresh timestamp on every render/retry.
  // This is a local client deadline, not a server-authoritative expiry.
  function startLocalPaymentWindow(entry,minutes,enabled=true){
    const latest=readInteraction();
    if(!hasOrderApproval(entry)||!latest||latest.interactionId!==entry.interactionId||
       latest.idempotencyKey!==entry.idempotencyKey||!hasOrderApproval(latest))
      throw Error('La solicitud no permite habilitar el pago.');
    if(enabled!==false&&(!Number.isSafeInteger(minutes)||minutes<=0||!Number.isFinite(new Date(Date.now()+minutes*60000).getTime())))
      throw Error('El plazo de confirmación del pago no está publicado correctamente.');
    if(latest.paymentCheckoutReady!==true){
      latest.paymentCheckoutReady=true;
      latest.paymentConfirmationRequired=enabled!==false;
      latest.paymentConfirmationMinutes=enabled!==false?minutes:null;
      // No deadline while the customer selects a method or uploads a receipt.
      delete latest.paymentExpiresAt;delete latest.paymentStartedAt;
      persistInteraction(latest);
    }
    Object.assign(entry,latest);
    return {status:'PAYMENT_PENDING'};
  }
  function paymentCheckoutAllowed(entry){
    return hasOrderApproval(entry)&&entry.paymentCheckoutReady===true&&
      !['CANCELLED','EXPIRED'].includes(entry.status)&&
      !isCommunicationCloseConfirmed(entry.interactionId);
  }
  function expirePaymentConfirmation(entry){
    const latest=readInteraction(),c=latest?.paymentConfirmation;
    if(!latest||latest.interactionId!==entry?.interactionId||latest.idempotencyKey!==entry.idempotencyKey||
       c?.status!=='SENT'||!Number.isFinite(c.deadline)||Date.now()<c.deadline)return false;
    queueCommunicationClose(latest,'CLIENT_CANCELLED');
    c.status='EXPIRED';latest.status='EXPIRED';persistInteraction(latest);return true;
  }
  // Read-only verified OUTBOUND conversation messages for delivery follow-up.
  // This does not reinterpret the first order approval or mutate the payment.
  async function readTrackingMessages(entry,{background=false,wsWake=false,chatNotification=false}={}){
    if(!entry||!UUID.test(entry.interactionId)||!UUID.test(entry.idempotencyKey))
      throw Error('No existe una interacción para seguir el pedido.');
    const response=await sharedInteractionStatus(entry,{background,wsWake,chatNotification});
    if(Number(response.status)!==200)
      throw responseError(response,'No se pudo actualizar el seguimiento del pedido');
    const data=response.data||{};
    if(data.interactionId!==entry.interactionId||data.storeId!==entry.body.storeId||
       !Array.isArray(data.agentMessages)||data.agentMessages.length>100||
       data.agentMessages.some(m=>!m||!UUID.test(m.id)||typeof m.text!=='string'||
        m.text.length>8000||typeof m.createdAt!=='string'))
      throw Error('La respuesta de seguimiento no corresponde a este pedido.');
    if(data.messagesAvailable!==true)
      return {available:false,messages:[],conversationState:data.conversationState};
    // This is exactly the authenticated GET response for this interaction.
    // Keep the canonical fields for checkout approval; do not fabricate state.
    return {available:true,messages:data.agentMessages.map(m=>window.B3ChatImageContract.projectAgentMessage(m)),conversationState:data.conversationState,
     verifiedStatus:{interactionId:data.interactionId,storeId:data.storeId,
      status:data.status,agentMessages:data.agentMessages,
      messagesAvailable:true,...(typeof data.operationalConversationStatus==='string'?
       {operationalConversationStatus:data.operationalConversationStatus}:{})}};
  }
  async function uploadPaymentReceipt(entry) {
    if(!paymentCheckoutAllowed(entry)||!UUID.test(entry.interactionId))
      throw Error('Este pedido ya no tiene un plazo activo para enviar comprobantes.');
    if(entry.receiptUpload?.status==='UPLOADED'&&entry.receiptUpload.imageUrl){
      traceOrder('FORM2_RECEIPT_ALREADY_UPLOADED');
      return entry.receiptUpload;
    }
    const current=readInteraction();
    if(!current||current.interactionId!==entry.interactionId)
      throw Error('El pedido cambió durante la carga del comprobante.');
    if(!current.receiptUpload)current.receiptUpload={receiptId:uuid(),status:'PREPARED'};
    const item=current.receiptUpload;
    if(item.status==='UPLOADING')
      throw Error('La carga del comprobante ya está en curso.');
    // Pre-migration builds called a removed route and saved a 404 as UNCERTAIN.
    // Only those old records may be retried using the consolidated endpoint.
    if(item.status==='UNCERTAIN'&&item.contractVersion===2&&!item.definitiveFailure)
      throw Error('No se confirmó la carga anterior. No la repetiremos automáticamente para evitar archivos duplicados.');
    item.contractVersion=2;
    item.status='UPLOADING';
    delete item.definitiveFailure;
    persistInteraction(current);
    let response;
    const receiptApiAt=Date.now();
    traceOrder('FORM2_RECEIPT_HTTP_REQUEST');
    try{
      response=await nativeRequest({operation:'INTERACTION_RECEIPT_UPLOAD',
        interactionId:current.interactionId,accessKey:current.idempotencyKey,
        appId:current.body.appId,storeId:current.body.storeId,receiptId:item.receiptId});
      traceOrder('FORM2_RECEIPT_HTTP_DONE',Date.now()-receiptApiAt);
    }catch(error){
      traceOrder('FORM2_RECEIPT_HTTP_FAILED',Date.now()-receiptApiAt);
      item.status='UNCERTAIN';persistInteraction(current);throw error;
    }
    const status=Number(response.status)||0;
    // A local Android contract rejection never starts an HTTP upload.
    // HTTP 4xx errors from this dedicated route are also rejected before
    // the receipt image INSERT; ambiguous network/5xx remain UNCERTAIN.
    const localRejection=status===0&&response?.error==='LOCAL_CONTRACT_REJECTED';
    const rejectedBeforeUpload=localRejection||(status>=400&&status<500);
    traceOrder('FORM2_RECEIPT_HTTP_STATUS_'+(status||0));
    if(localRejection)traceOrder('FORM2_RECEIPT_NATIVE_REJECT');
    const url=response.data?.imageUrl;
    let imageId='';
    try{
      const parsed=new URL(url);
      const match=parsed.pathname.match(/^\/api\/v1\/mobile\/payment-receipts\/images\/([0-9a-f-]{36})$/i);
      // The Administrator signs every receipt capability URL with ?s=<HMAC>.
      // Reject unsigned or extra-parameter URLs; do NOT strip the signature.
      const signed=parsed.searchParams,keys=[...signed.keys()];
      if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.hash||
         parsed.port||parsed.hostname.length<4||parsed.origin==='null'||
         keys.length!==1||keys[0]!=='s'||
         !/^[0-9a-f]{64}$/i.test(signed.get('s')||'')||
         !match)throw Error('INVALID_SIGNED_RECEIPT_URL');
      imageId=match[1];
    }catch(_){/* Server response must contain a signed HTTPS receipt capability. */}
    if(![200,201].includes(status)||typeof url!=='string'||!imageId||
       String(response.data?.imageId||'').toLowerCase()!==imageId.toLowerCase()){
      // The API rejects HTTP 4xx before persisting a receipt; the native
      // Android LOCAL_CONTRACT_REJECTED also occurs before network access.
      // Only those definitive failures allow an explicit user-controlled retry.
      traceOrder('FORM2_RECEIPT_NOT_CERTIFIED',Date.now()-receiptApiAt);
      item.status=rejectedBeforeUpload?'PREPARED':'UNCERTAIN';
      if(rejectedBeforeUpload)delete item.definitiveFailure;
      persistInteraction(current);
      const context=localRejection?
        'Android no pudo acceder al archivo elegido. Selecciona nuevamente una imagen JPG o PNG':
        status===400?'El servidor rechazó los datos de la carga del comprobante':
        status===403?'El servidor no autorizó el comprobante de este pedido':
        status===409?'La solicitud ya no permite recibir comprobantes':
        status===413?'La imagen supera el límite permitido por el servidor':
        status===415?'El servidor no reconoce el archivo como una imagen válida':
        status===429?'Hay demasiadas consultas. El comprobante no se recibió; vuelve a intentarlo después de la espera':
        status===503?'El servicio de comprobantes del Administrador no está disponible':
        'No se pudo confirmar la recepción del comprobante';
      const error=responseError(response,context);
      if(!rejectedBeforeUpload){
        error.message+=' No vuelvas a enviarlo automáticamente hasta verificar si se recibió.';
      }
      throw error;
    }
    item.status='UPLOADED';
    item.imageUrl=url;
    item.imageId=imageId;
    delete item.imagePath;
    persistInteraction(current);
    entry.receiptUpload=item;
    traceOrder('FORM2_RECEIPT_CERTIFIED',Date.now()-receiptApiAt);
    return item;
  }
  // A second FORM is independent of the store availability approval ticket.
  // Capture the verified outbound history BEFORE POST so the first "Aceptar"
  // cannot ever approve the payment.
  async function preparePaymentConfirmation(entry,form) {
    const preparingAt=Date.now();
    traceOrder('FORM2_PREPARE_VALIDATE_START');
    if(!paymentCheckoutAllowed(entry)||!UUID.test(entry.interactionId))
      throw Error('La solicitud no permite enviar el formulario de pago.');
    const pickup=entry.orderForm?.title==='VALIDACIÓN DE RECOJO';
    if(pickup){
      const ticket=form?.form;
      const title=ticket?.title||'';
      const isCash=title==='PAGO RECOJO - EFECTIVO';
      const labels='N.º de pedido|Pedido|Subtotal|Tienda de recojo|Modalidad|Total';
      const scheduled=entry.orderForm.fields.some(x=>x.variable==='Fecha y hora');
      const expected=labels+(scheduled?'|Fecha y hora':'')+(isCash?'|Paga con|Vuelto':'');
      if(form?.type!=='FORM'||!ticket||!Array.isArray(ticket.fields)||
         ![expected,'N.º de pedido|Tienda de recojo|Modalidad'+(scheduled?'|Fecha y hora':'')+'|Pedido|Subtotal|Total'+(isCash?'|Paga con|Vuelto':'')].includes(ticket.fields.map(x=>x?.variable).join('|'))||
         ticket.fields[0]?.value!=='B3-'+entry.interactionId.replace(/-/g,'').slice(0,12).toUpperCase()||
         ticket.fields.some(x=>typeof x.value!=='string'||!x.value.trim()||x.value.length>500)||
         ticket.fields.find(x=>x.variable==='Tienda de recojo')?.value!==entry.orderForm.fields.find(x=>x.variable==='Tienda de recojo')?.value||
         ticket.fields.find(x=>x.variable==='Modalidad')?.value!==entry.orderForm.fields.find(x=>x.variable==='Modalidad')?.value||
         (scheduled&&ticket.fields.find(x=>x.variable==='Fecha y hora')?.value!==entry.orderForm.fields.find(x=>x.variable==='Fecha y hora')?.value)||
         (isCash?(ticket.imageUrl!==undefined||ticket.subtitle!=='Confirmar pago en efectivo al retirar'):
         (!/^PAGO RECOJO - (YAPE|PLIN|TARJETA)$/.test(title)||
          ticket.subtitle!=='Comprobante adjunto'||
          entry.receiptUpload?.status!=='UPLOADED'||ticket.imageUrl!==entry.receiptUpload.imageUrl)))
        throw Error('El FORM de pago de recojo no coincide con la solicitud aceptada.');
    }else{
    const ticket=form?.form, title=ticket?.title||'', cash=/^PAGO (AL RECIBIR|DE RESERVA - EFECTIVO)$/.test(title);
    const scheduled=title.startsWith('PAGO DE RESERVA');
    const labels=(scheduled?'Fecha|':'')+'N.º de pedido|Pedido|Subtotal|Delivery|Dirección|Total'+(cash?'|Paga con|Vuelto':'');
    if(form?.type!=='FORM'||!ticket||!Array.isArray(ticket.fields)||
       ![labels,(scheduled?'Fecha|':'')+'N.º de pedido|Dirección|Pedido|Subtotal|Delivery|Total'+(cash?'|Paga con|Vuelto':'')].includes(ticket.fields.map(x=>x?.variable).join('|'))||
       ticket.fields[scheduled?1:0]?.value!=='B3-'+entry.interactionId.replace(/-/g,'').slice(0,12).toUpperCase()||
       ticket.fields.some(x=>typeof x.value!=='string'||!x.value.trim()||x.value.length>500)||
       (cash?(ticket.imageUrl!==undefined||ticket.subtitle!=='Confirmar pedido con pago en efectivo'):
       (!entry.receiptUpload||entry.receiptUpload.status!=='UPLOADED'||ticket.imageUrl!==entry.receiptUpload.imageUrl||
       !/^PAGO (REALIZADO|DE RESERVA) - (YAPE|PLIN|TARJETA)$/.test(title))))
      throw Error('El formulario de confirmación no cumple el contrato.');
    }
    if(entry.paymentConfirmation){
      if(entry.paymentConfirmation.form?.form?.title!==form.form.title)
        throw Error('Este pedido ya tiene otra confirmacion de pago iniciada.');
      traceOrder('FORM2_PREPARE_REUSED',Date.now()-preparingAt);
      return entry.paymentConfirmation;
    }
    traceOrder('FORM2_PREPARE_VALIDATED',Date.now()-preparingAt);
    const baselineAt=Date.now();
    traceOrder('FORM2_BASELINE_GET_START');
    const response=await nativeRequest({operation:'INTERACTION_STATUS',
      interactionId:entry.interactionId,accessKey:entry.idempotencyKey,
      appId:entry.body.appId,storeId:entry.body.storeId});
    traceOrder('FORM2_BASELINE_GET_DONE',Date.now()-baselineAt);
    if(Number(response.status)!==200)throw responseError(response,'No se pudo verificar el historial previo al pago');
    const data=response.data||{};
    if(data.interactionId!==entry.interactionId||data.storeId!==entry.body.storeId||
       data.messagesAvailable!==true||!Array.isArray(data.agentMessages)||
       data.agentMessages.some(m=>!m||!UUID.test(m.id)))
      throw Error('No se pudo verificar el historial del agente. No se envio el FORM.');
    const current=readInteraction();
    if(current?.interactionId!==entry.interactionId)
      throw Error('El pedido cambio durante la preparacion del pago.');
    const confirmation={form,baselineIds:data.agentMessages.map(m=>m.id),
      messageKey:uuid(),status:'PREPARED'};
    current.paymentConfirmation=confirmation;
    persistInteraction(current);
    entry.paymentConfirmation=confirmation;
    traceOrder('FORM2_BASELINE_SAVED',Date.now()-preparingAt);
    return confirmation;
  }
  async function sendPaymentConfirmation(entry) {
    const confirmation=entry?.paymentConfirmation;
    if(!confirmation||!UUID.test(entry.interactionId)||!UUID.test(confirmation.messageKey))
      throw Error('Falta preparar la confirmacion de pago.');
    if(confirmation.status==='SENT'||confirmation.status==='ACCEPTED'||confirmation.status==='REJECTED')
      return confirmation;
    if(confirmation.status==='UNCERTAIN'||confirmation.status==='SENDING')
      throw Error('No se pudo verificar si el FORM llego. No se reenviara para evitar duplicados.');
    if(confirmation.status!=='PREPARED')
      throw Error('La confirmacion de pago esta en curso.');
    if(!paymentCheckoutAllowed(entry))
      throw Error('La solicitud no permite enviar el formulario de pago.');
    const dispatchAt=Date.now();
    traceOrder('FORM2_DISPATCH_START');
    confirmation.status='SENDING';persistInteraction(entry);
    traceOrder('FORM2_DISPATCH_PERSISTED',Date.now()-dispatchAt);
    let response;
    const formSendAt=Date.now();
    traceOrder('FORM2_SEND_ATTEMPT');
    try {
      const pickup=entry.orderForm?.title==='VALIDACIÓN DE RECOJO';
      const cash=/^PAGO (AL RECIBIR|DE RESERVA - EFECTIVO)$/.test(confirmation.form.form.title);
      response=await nativeRequest({operation:pickup||cash?'INTERACTION_MESSAGE':'INTERACTION_PAYMENT_FORM',
        interactionId:entry.interactionId,accessKey:entry.idempotencyKey,
        idempotencyKey:confirmation.messageKey,
        body:{appId:entry.body.appId,storeId:entry.body.storeId,...((pickup||cash)?{type:'FORM'}:{}),form:confirmation.form.form}});
      traceOrder('FORM2_SEND_TO_ACK',Date.now()-formSendAt);
    }catch(error){
      traceOrder('FORM2_SEND_FAILED',Date.now()-formSendAt);
      // Native contract rejection happens BEFORE the HTTP request. It is safe
      // to correct the APK and retry the same FORM with its original message key.
      // Network errors remain UNCERTAIN: never resend without confirmation.
      confirmation.status=error?.code==='LOCAL_CONTRACT_REJECTED'?'PREPARED':'UNCERTAIN';
      persistInteraction(entry);
      throw error;
    }
    if(Number(response.status)!==200||response.data?.delivered!==true||
       response.data?.type!=='FORM'||response.data?.interactionId!==entry.interactionId||
       !UUID.test(response.data?.messageId||'')){
      // Only this exact 429 response is generated by the Administrator's
      // local pre-handler rate limiter. It rejects the request BEFORE sending
      // any FORM. Keep the same message key for a later explicit retry.
      const definitelyNotSent=Number(response.status)===429&&
        response.data?.error==='Demasiadas solicitudes; vuelve a intentarlo más tarde';
      confirmation.status=definitelyNotSent?'PREPARED':'UNCERTAIN';
      persistInteraction(entry);
      throw responseError(response,definitelyNotSent?
        'El servidor limitó las consultas; el formulario no se envió. Reintenta cuando se habilite':
        'No se pudo certificar el FORM de pago');
    }
    traceOrder('FORM2_DELIVERED_ACK',Date.now()-formSendAt);
    confirmation.status='SENT';
    confirmation.messageId=response.data.messageId;
    // The second FORM has its own independent acknowledgement timestamp.
    if(!Number.isFinite(confirmation.acknowledgedAt))confirmation.acknowledgedAt=Date.now();
    if(entry.paymentConfirmationRequired===true&&!Number.isFinite(confirmation.deadline))confirmation.deadline=confirmation.acknowledgedAt+entry.paymentConfirmationMinutes*60000;
    persistInteraction(entry);
    traceOrder('FORM2_ACK_SAVED',Date.now()-dispatchAt);
    return confirmation;
  }
  async function pollPaymentConfirmation(entry,{wsWake=false}={}){
    const confirmation=entry?.paymentConfirmation;
    if(!confirmation||!['SENT','ACCEPTED','REJECTED'].includes(confirmation.status))
      return {decision:null,status:confirmation?.status||'NOT_SENT'};
    if(['ACCEPTED','REJECTED'].includes(confirmation.status))
      return {decision:confirmation.status,status:confirmation.status};
    // Payment and order approval are replies in the SAME authenticated chat.
    // Reuse concurrent reads without reusing any previous FORM acceptance.
    const response=await sharedInteractionStatus(entry,{wsWake});
    if(Number(response.status)!==200)throw responseError(response,'No se pudo consultar la validacion de pago');
    const data=response.data||{};
    if(data.interactionId!==entry.interactionId||data.storeId!==entry.body.storeId||
       !Array.isArray(data.agentMessages)||data.agentMessages.some(m=>!m||!UUID.test(m.id)||typeof m.text!=='string'))
      throw Error('El historial de validacion no corresponde a este pedido.');
    const latest=readInteraction();
    if(latest?.interactionId!==entry.interactionId||latest.paymentConfirmation?.status!=='SENT')return {decision:null,status:'TERMINAL'};
    if(Number.isFinite(latest.paymentConfirmation.deadline)&&Date.now()>=latest.paymentConfirmation.deadline){expirePaymentConfirmation(latest);return {decision:null,status:'EXPIRED'};}
    if(data.messagesAvailable!==true)return {decision:null,status:'PENDING'};
    const baseline=new Set(confirmation.baselineIds);
    // Only NEW outbound messages qualify. Never reuse the earlier order approval.
    const fresh=data.agentMessages.filter(m=>!baseline.has(m.id));
    const answer=interpretAgentDecision(fresh);
    if(!answer.decision)return {decision:null,status:'PENDING'};
    confirmation.status=answer.decision;
    confirmation.agentMessageId=answer.agentMessageId;
    persistInteraction(entry);
    return {decision:answer.decision,status:answer.decision};
  }
  async function registerPersonalDevice(entry,fcmToken){
    if(!entry||!UUID.test(entry.interactionId)||!UUID.test(entry.idempotencyKey))
      throw Error('No existe una solicitud a la cual asociar el dispositivo.');
    if(typeof fcmToken!=='string'||fcmToken.length<50||fcmToken.length>4096||
       !/^[A-Za-z0-9_:.-]+$/.test(fcmToken))throw Error('Token de notificación inválido.');
    const current=readInteraction();
    if(current?.interactionId===entry.interactionId&&current.personalPushRegistered===true)
      return {registered:true};
    if(pushRegistrationsInFlight.has(entry.interactionId))
      return pushRegistrationsInFlight.get(entry.interactionId);
    const task=(async()=>{
      const response=await nativeRequest({operation:'INTERACTION_DEVICE',interactionId:entry.interactionId,
        accessKey:entry.idempotencyKey,appId:entry.body.appId,storeId:entry.body.storeId,fcmToken});
      if(Number(response.status)!==200||response.data?.registered!==true)
        throw responseError(response,'No se pudo registrar la notificación individual');
      const latest=readInteraction();
      if(latest?.interactionId===entry.interactionId&&latest.idempotencyKey===entry.idempotencyKey){
        latest.personalPushRegistered=true;persistInteraction(latest);
      }
      entry.personalPushRegistered=true;
      return response.data;
    })();
    pushRegistrationsInFlight.set(entry.interactionId,task);
    try{return await task;}
    finally{
      if(pushRegistrationsInFlight.get(entry.interactionId)===task)
        pushRegistrationsInFlight.delete(entry.interactionId);
    }
  }
  // Payment start is idempotent on the server. If its response is lost, read
  // the same interaction's payment state before considering another POST.
  // Never open checkout from a locally guessed window or a stale interaction.
  async function readPaymentWait(entry){
    if(!entry||!UUID.test(entry.interactionId))throw Error('Interacción inválida.');
    const response=await nativeRequest({operation:'INTERACTION_PAYMENT_STATUS',interactionId:entry.interactionId,
      accessKey:entry.idempotencyKey,appId:entry.body.appId,storeId:entry.body.storeId});
    if(Number(response.status)!==200)throw responseError(response,'No se pudo actualizar el estado del pago');
    const data=response.data||{};
    if(data.status==='EXPIRED'){
      entry.status='EXPIRED';entry.paymentExpiresAt=data.expiresAt;
      persistInteraction(entry);recordActivity(entry,'expired');
    }else if(data.status==='PAYMENT_PENDING'&&
      Number.isFinite(Date.parse(data.expiresAt))&&Date.parse(data.expiresAt)>Date.now()){
      const current=readInteraction();
      if(!current||current.interactionId!==entry.interactionId||
         current.idempotencyKey!==entry.idempotencyKey)
        throw Error('La solicitud cambió durante la consulta del pago.');
      current.paymentExpiresAt=data.expiresAt;
      persistInteraction(current);
      entry.paymentExpiresAt=data.expiresAt;
      recordActivity(current,'payment_window');
    }
    return data;
  }
  async function beginPaymentWait(entry){
    if(!entry||entry.status!=='ACCEPTED'||entry.agentDecision!=='ACCEPTED'||
       !UUID.test(entry.interactionId))
      throw Error('Todavía no se confirmó el pedido.');
    const current=readInteraction();
    if(!current||current.interactionId!==entry.interactionId||
       current.idempotencyKey!==entry.idempotencyKey)
      throw Error('La solicitud cambió antes de habilitar el pago.');
    let response;
    try{
      response=await nativeRequest({operation:'INTERACTION_PAYMENT',interactionId:entry.interactionId,
        accessKey:entry.idempotencyKey,appId:entry.body.appId,storeId:entry.body.storeId});
    }catch(error){
      // Recover only by an authoritative GET. No duplicate POST and no invented timer.
      try{
        const recovered=await readPaymentWait(entry);
        if(recovered.status==='PAYMENT_PENDING'&&
           Number.isFinite(Date.parse(recovered.expiresAt))&&Date.parse(recovered.expiresAt)>Date.now())
          return recovered;
      }catch(_){/* Preserve the original transport error. */}
      throw error;
    }
    if(Number(response.status)!==200||response.data?.status!=='PAYMENT_PENDING'||
       !Number.isFinite(Date.parse(response.data.expiresAt))||
       Date.parse(response.data.expiresAt)<=Date.now()){
      const error=responseError(response,'No se pudo confirmar el plazo del pago');
      // A 5xx or uncertain success can mean the server committed despite an
      // invalid/lost response; check its state once before offering a retry.
      if(Number(response.status)>=500||Number(response.status)===200){
        try{
          const recovered=await readPaymentWait(entry);
          if(recovered.status==='PAYMENT_PENDING'&&
             Number.isFinite(Date.parse(recovered.expiresAt))&&Date.parse(recovered.expiresAt)>Date.now())
            return recovered;
        }catch(_){/* Do not mask the original failure. */}
      }
      throw error;
    }
    entry.paymentExpiresAt=response.data.expiresAt;
    const latest=readInteraction();
    if(!latest||latest.interactionId!==entry.interactionId||
       latest.idempotencyKey!==entry.idempotencyKey)
      throw Error('La solicitud cambió mientras se habilitaba el pago.');
    latest.paymentExpiresAt=response.data.expiresAt;
    persistInteraction(latest);
    recordActivity(latest,'payment_window');
    return response.data;
  }
  function requestCancelWhenRecovered(entry){
    if(!entry||entry.status!=='SUBMITTING'||entry.interactionId)throw Error('La solicitud ya permite cancelación directa.');
    entry.cancelRequested=true;
    persistInteraction(entry);
    return recordActivity(entry,'cancel_requested');
  }
  // Durable close-only outbox. Never replay /cancel or any agent notification.
  const CLOSE_OUTBOX_KEY='b3-communication-close-outbox-v1';
  const closeInFlight=new Set();
  function readCloseOutbox(){
    try{
      const value=JSON.parse(root.localStorage.getItem(CLOSE_OUTBOX_KEY)||'{}');
      return value&&typeof value==='object'&&!Array.isArray(value)?value:{};
    }catch{return {}}
  }
  function saveCloseOutbox(items){
    root.localStorage.setItem(CLOSE_OUTBOX_KEY,JSON.stringify(items));
  }
  const CLOSE_CONFIRMED_KEY='b3-communication-close-confirmed-v1';
  function confirmedCommunicationCloses(){
    try{
      const data=JSON.parse(root.localStorage.getItem(CLOSE_CONFIRMED_KEY)||'{}');
      return data&&typeof data==='object'&&!Array.isArray(data)?data:{};
    }catch{return {}}
  }
  function isCommunicationCloseConfirmed(interactionId){
    return UUID.test(interactionId||'')&&Boolean(confirmedCommunicationCloses()[interactionId]);
  }
  function markCommunicationCloseConfirmed(interactionId){
    const data=confirmedCommunicationCloses();
    data[interactionId]=Date.now();
    const recent=Object.entries(data).sort((a,b)=>b[1]-a[1]).slice(0,100);
    root.localStorage.setItem(CLOSE_CONFIRMED_KEY,JSON.stringify(Object.fromEntries(recent)));
  }
  function queueCommunicationClose(entry,reason){
    if(!entry||!UUID.test(entry.interactionId||'')||
       !UUID.test(entry.idempotencyKey||'')||!UUID.test(entry.body?.storeId||'')||
       typeof entry.body?.appId!=='string'||
       !['CLIENT_CANCELLED','ORDER_DELIVERED'].includes(reason))
      throw Error('No se puede registrar el cierre sin identificadores válidos.');
    const items=readCloseOutbox(),key=entry.interactionId;
    if(isCommunicationCloseConfirmed(key))return null;
    if(!items[key]){
      items[key]={interactionId:key,idempotencyKey:entry.idempotencyKey,
        appId:entry.body.appId,storeId:entry.body.storeId,reason,
        attempts:0,nextAt:0,createdAt:Date.now()};
      saveCloseOutbox(items);
    }
    return items[key];
  }
  async function flushCommunicationCloses(){
    if(!root.AndroidBridge?.orderAvailabilityRequest)return;
    const items=readCloseOutbox();
    for(const [key,item] of Object.entries(items).sort((a,b)=>Number(b[1]?.reason==='CLIENT_CANCELLED')-Number(a[1]?.reason==='CLIENT_CANCELLED'))){
      if(closeInFlight.has(key)||Date.now()<Number(item?.nextAt||0))continue;
      if(!UUID.test(key)||!UUID.test(item?.idempotencyKey||'')||
         !UUID.test(item?.storeId||'')||
         !['CLIENT_CANCELLED','ORDER_DELIVERED'].includes(item?.reason)){
        delete items[key];saveCloseOutbox(items);continue;
      }
      closeInFlight.add(key);
      try{
        const result=await nativeRequest({operation:'INTERACTION_COMMUNICATION_CLOSE',
          interactionId:key,accessKey:item.idempotencyKey,appId:item.appId,
          storeId:item.storeId,reason:item.reason,
          background:item.reason==='ORDER_DELIVERED'});
        if(Number(result.status)!==200||result.data?.interactionId!==key||
           result.data?.communicationStatus!=='CLOSED'||
           (item.reason==='CLIENT_CANCELLED'&&result.data?.status!=='CANCELLED'))
          throw responseError(result,'No se confirmó el cierre de comunicación');
        const current=readCloseOutbox();
        if(current[key]?.idempotencyKey===item.idempotencyKey){
          delete current[key];saveCloseOutbox(current);
        }
        markCommunicationCloseConfirmed(key);
        console.info('[B3 order] communication close confirmed',item.reason);
      }catch(error){
        const current=readCloseOutbox();
        if(current[key]?.idempotencyKey===item.idempotencyKey){
          const attempts=Math.min(20,(Number(current[key].attempts)||0)+1);
          current[key].attempts=attempts;
          current[key].nextAt=Date.now()+Math.min(300000,15000*Math.pow(2,Math.min(5,attempts-1)));
          current[key].lastStatus=Number(error?.httpStatus)||0;
          saveCloseOutbox(current);
        }
        console.warn('[B3 order] communication close pending',item.reason,
          Number(error?.httpStatus)||0);
      }finally{closeInFlight.delete(key)}
    }
  }
  // Resume pending closures on app launch, foreground and connectivity recovery.
  root.setTimeout(()=>{void flushCommunicationCloses()},1500);
  root.setInterval(()=>{void flushCommunicationCloses()},30000);
  root.addEventListener?.('online',()=>{void flushCommunicationCloses()});
  root.document?.addEventListener?.('visibilitychange',()=>{
    if(root.document.visibilityState==='visible')void flushCommunicationCloses();
  });
  async function closeCommunication(entry,{reason}={}){
    if(!entry||!UUID.test(entry.interactionId)||!UUID.test(entry.idempotencyKey)||
       !UUID.test(entry.body?.storeId)||!['CLIENT_CANCELLED','ORDER_DELIVERED'].includes(reason))
      throw Error('No hay una comunicación válida para finalizar.');
    const response=await nativeRequest({operation:'INTERACTION_COMMUNICATION_CLOSE',
      interactionId:entry.interactionId,accessKey:entry.idempotencyKey,
      appId:entry.body.appId,storeId:entry.body.storeId,reason});
    if(Number(response.status)!==200||
       response.data?.interactionId!==entry.interactionId||
       response.data?.communicationStatus!=='CLOSED')
      throw responseError(response,'No se confirmó el cierre de comunicación');
    if(reason==='CLIENT_CANCELLED'){
      if(response.data?.status!=='CANCELLED')throw Error('El servidor no confirmó la cancelación.');
      entry.status='CANCELLED';persistInteraction(entry);
    }
    const outbox=readCloseOutbox();
    if(outbox[entry.interactionId]){delete outbox[entry.interactionId];saveCloseOutbox(outbox)}
    markCommunicationCloseConfirmed(entry.interactionId);
    recordActivity(entry,'communication_closed');
    return response.data;
  }
  const chatSendInFlight=new Set();
  async function sendCustomerChatText(entry,text,idempotencyKey){
    if(!entry||!UUID.test(entry.interactionId)||!UUID.test(entry.idempotencyKey)||
       !UUID.test(idempotencyKey)||idempotencyKey===entry.idempotencyKey||
       typeof text!=='string'||!text.trim()||text.length>8000||
       /[\x00-\x09\x0b-\x1f]/.test(text))
      throw Error('Mensaje de chat inválido.');
    if(chatSendInFlight.has(entry.interactionId))throw Error('Espera a que termine el envío anterior.');
    // For delivery, immediate pickup and scheduled pickup alike, a local
    // UI snapshot cannot authorize sending. Check the CURRENT locally
    // persisted, server-verified commercial decision for the exact order.
    const live=readInteraction();
    const latest=live?.interactionId===entry.interactionId?
      live:readOrderInteraction(entry.interactionId);
    if(!latest||latest.idempotencyKey!==entry.idempotencyKey||
       latest.body?.storeId!==entry.body?.storeId||
       !hasOrderApproval(latest)||
       ['CLOSED','RESOLVED'].includes(latest.operationalConversationStatus)||
       isCommunicationCloseConfirmed(entry.interactionId))
      throw Error('El chat solo permite enviar mensajes después de la aceptación y mientras la conversación esté abierta.');
    chatSendInFlight.add(entry.interactionId);
    try{
      const result=await nativeRequest({operation:'INTERACTION_CHAT_TEXT',
        interactionId:entry.interactionId,accessKey:entry.idempotencyKey,idempotencyKey,
        body:{appId:entry.body.appId,storeId:entry.body.storeId,type:'TEXT',text:text.trim()}});
      if(![200,201].includes(Number(result.status))||
         result.data?.interactionId!==entry.interactionId||
         result.data?.delivered!==true||result.data?.type!=='TEXT'||
         !UUID.test(result.data?.messageId||''))
        throw responseError(result,'No se confirmó la entrega del mensaje');
      return result.data;
    }finally{chatSendInFlight.delete(entry.interactionId)}
  }
  async function sendCustomerChatImage(entry,imageBase64,idempotencyKey){
    if(!entry||!UUID.test(entry.interactionId)||!UUID.test(entry.idempotencyKey)||
       !UUID.test(idempotencyKey)||idempotencyKey===entry.idempotencyKey||
       typeof imageBase64!=='string'||imageBase64.length>6990508||!imageBase64.length)
      throw Error('Imagen de chat inválida.');
    const live=readInteraction(),latest=live?.interactionId===entry.interactionId?live:readOrderInteraction(entry.interactionId);
    if(!latest||latest.idempotencyKey!==entry.idempotencyKey||latest.body?.storeId!==entry.body?.storeId||
       !hasOrderApproval(latest)||['CLOSED','RESOLVED'].includes(latest.operationalConversationStatus)||
       isCommunicationCloseConfirmed(entry.interactionId)||chatSendInFlight.has(entry.interactionId))
      throw Error('La conversación no permite enviar imágenes.');
    chatSendInFlight.add(entry.interactionId);
    try{
      const result=await nativeRequest({operation:'INTERACTION_CHAT_IMAGE',interactionId:entry.interactionId,
        appId:entry.body.appId,storeId:entry.body.storeId,accessKey:entry.idempotencyKey,idempotencyKey,imageBase64});
      if(Number(result.status)!==200||result.data?.interactionId!==entry.interactionId||
         result.data?.delivered!==true||result.data?.type!=='IMAGE'||!UUID.test(result.data?.messageId||'')||
         !UUID.test(result.data?.imageId||''))throw responseError(result,'No se confirmó el envío de la imagen');
      return result.data;
    }finally{chatSendInFlight.delete(entry.interactionId)}
  }
  async function cancelInteraction(entry,{reason='MODIFY'}={}){
    if(!entry||!UUID.test(entry.idempotencyKey))throw Error('No hay solicitud que cancelar.');
    // Every server-confirmed customer cancellation persists its own independent
    // communication-close request BEFORE the caller navigates or clears state.
    // Never send a close request for an order that was never created remotely.
    const preserveClose=()=>{
      if(!UUID.test(entry.interactionId||''))return;
      try{
        queueCommunicationClose(entry,'CLIENT_CANCELLED');
        void flushCommunicationCloses();
      }catch(error){
        console.warn('[B3 order] Cancellation close queue unavailable',error?.code||'QUEUE_FAILED');
      }
    };
    if(entry.status==='CANCELLED'){
      preserveClose();
      return {status:'CANCELLED'};
    }
    if(!UUID.test(entry.interactionId)){
      entry.status='CANCELLED';persistInteraction(entry);
      recordActivity(entry,'cancelled_before_send');
      return {status:'CANCELLED'};
    }
    const response=await nativeRequest({operation:'INTERACTION_CANCEL',interactionId:entry.interactionId,
      accessKey:entry.idempotencyKey,appId:entry.body.appId,storeId:entry.body.storeId,reason});
    if(Number(response.status)!==200||response.data?.status!=='CANCELLED')
      throw responseError(response,'No se pudo notificar la cancelación de la solicitud');
    entry.status='CANCELLED';persistInteraction(entry);
    recordActivity(entry,'cancelled');
    preserveClose();
    return response.data;
  }
  async function submitOrderSurvey({interactionId,storeId,idempotencyKey,rating,tags,comment}){
    const entry=readOrderInteraction(interactionId);
    const accepted=entry?.paymentConfirmation?.status==='ACCEPTED';
    if(!accepted||entry.interactionId!==interactionId||entry.body.storeId!==storeId||
       !UUID.test(entry.idempotencyKey)||!UUID.test(idempotencyKey)||
       entry.idempotencyKey===idempotencyKey)
      throw Error('No hay un pedido confirmado autorizado para esta encuesta.');
    const permitted=new Set(['Sabor','Temperatura','Tiempo','Presentación','Atención']);
    if(!Number.isInteger(rating)||rating<1||rating>5||
       !Array.isArray(tags)||tags.length>5||new Set(tags).size!==tags.length||
       tags.some(t=>!permitted.has(t))||typeof comment!=='string'||comment.length>500)
      throw Error('Revisa los datos de la encuesta.');
    const response=await nativeRequest({operation:'ORDER_SURVEY',
      interactionId,accessKey:entry.idempotencyKey,idempotencyKey,
      body:{appId:entry.body.appId,storeId,rating,tags,comment}});
    if(![200,201].includes(Number(response.status))||
       response.data?.stored!==true||response.data?.interactionId!==interactionId||
       !UUID.test(response.data?.surveyId||''))
      throw responseError(response,'No se pudo confirmar el registro de la encuesta');
    return response.data;
  }
  function eraseLocalIdentity() {
    clear();
    root.localStorage.removeItem(CUSTOMER_KEY);
    root.localStorage.removeItem(INTERACTION_KEY);
    root.localStorage.removeItem(SERIES_KEY);
    root.localStorage.removeItem(PAID_ARCHIVE_KEY);
    root.localStorage.removeItem(CLOSE_OUTBOX_KEY);
    root.localStorage.removeItem(CLOSE_CONFIRMED_KEY);
  }
  root.b3OrderAvailabilityNativeResponse = onNativeReply;
  root.B3OrderAvailability = Object.freeze({prepare,execute,clear,read,checkConnection,
    expirePaymentConfirmation,paymentCheckoutAllowed,expireOrderAcceptance,hasOrderApproval,applyOrderAcceptancePolicy,checkAgentAvailability,quoteDelivery,prepareInteraction,createInteraction,sendInteractionMessage,readInteraction,readOrderInteraction,archiveConfirmedInteraction,
    pollInteraction,newChatMessageKey:uuid,sendCustomerChatText,sendCustomerChatImage,cancelInteraction,closeCommunication,queueCommunicationClose,flushCommunicationCloses,isCommunicationCloseConfirmed,requestCancelWhenRecovered,registerPersonalDevice,setChatPriorityActive,startLocalPaymentWindow,beginPaymentWait,readPaymentWait,
    submitOrderSurvey,readTrackingMessages,uploadPaymentReceipt,preparePaymentConfirmation,sendPaymentConfirmation,pollPaymentConfirmation,
    rejectedStores,markRejectedStore,dismissRejectedInteraction,eraseLocalIdentity});
})(window);
