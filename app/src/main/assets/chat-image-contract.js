/* Signed TU VERSO image capabilities for verified agent chat messages.
 * No arbitrary URLs, JavaScript schemes, file paths or client-generated media.
 */
(function(root){
 const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
 const HEX=/^[a-f0-9]{64}$/i;
 function safeImageUrl(value){
  if(typeof value!=='string'||value.length>520)return null;
  try{
   const url=new URL(value),parts=url.pathname.split('/');
   if(url.origin!=='https://api.tuverso.integra-b2g.com'||url.username||url.password||url.hash||
      parts.length!==6||parts[1]!=='api'||parts[2]!=='v1'||
      parts[3]!=='mobile-agent-images'||!UUID.test(parts[4])||!UUID.test(parts[5])||
      url.searchParams.size!==1||!HEX.test(url.searchParams.get('s')||''))return null;
   return url.href;
  }catch{return null;}
 }
 function projectAgentMessage(message){
  const image=message?.type==='IMAGE'?safeImageUrl(message.imageUrl):null;
  if((message?.type==='IMAGE'||message?.text==='📷 Imagen')&&!image)console.info('[B3 chat image] signed image URL missing or invalid');
  return {id:message.id,text:message.text,createdAt:message.createdAt,
   ...(image?{type:'IMAGE',imageUrl:image}:{})};
 }
 const contract=Object.freeze({safeImageUrl,projectAgentMessage});
 root.B3ChatImageContract=contract;
 if(typeof module!=='undefined'&&module.exports)module.exports=contract;
})(typeof window!=='undefined'?window:globalThis);
