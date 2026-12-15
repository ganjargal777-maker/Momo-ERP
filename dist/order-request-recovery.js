/* Recover only an explicitly retried atomic order request. Never stores PII,
   sends automatically, invents status transitions or discards an uncertain key. */
(function(global){'use strict';
 const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
 const HASH=/^[0-9a-f]{64}$/u;
 const freshRollbackCodes=new Set(['22023','22P02','22003','23503','23514','42501','P0002']);
 function fail(code,message){throw Object.assign(new Error(message),{code});}
 function canonical(value){
  if(value===null||typeof value==='boolean'||typeof value==='string')return JSON.stringify(value);
  if(typeof value==='number'&&Number.isFinite(value))return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object'&&Object.prototype.toString.call(value)==='[object Object]'){
   return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
  }
  fail('order_recovery_payload','Захиалгын хүсэлтийн бүтэц буруу байна.');
 }
 class OrderRequestRecovery{
  constructor({actorId,organizationId,isCurrent,storage,crypto,locks,now=Date.now}={}){
   if(!UUID.test(actorId??'')||!UUID.test(organizationId??'')||typeof isCurrent!=='function')fail('order_recovery_scope','Захиалгын ажилтан, байгууллагын мэдээлэл дутуу байна.');
   this.actorId=actorId;this.organizationId=organizationId;this.isCurrent=isCurrent;this.now=now;
   try{this.storage=storage??global.localStorage;this.crypto=crypto??global.crypto;this.locks=locks??global.navigator?.locks;}
   catch{fail('order_recovery_storage','Хүсэлтийн дугаарыг аюулгүй хадгалж чадсангүй.');}
   this.key='momo-order-request-v1:'+organizationId+':'+actorId;
  }
  ensure(){if(this.isCurrent()!==true)fail('42501','Нэвтрэх ажилтан эсвэл байгууллага өөрчлөгдсөн байна.');}
  read(){
   let raw;try{raw=this.storage?.getItem(this.key);}catch{fail('order_recovery_storage','Хүлээгдэж буй хүсэлтийн дугаарыг уншиж чадсангүй.');}
   if(raw===null)return null;
   let value;try{value=JSON.parse(raw);}catch{fail('order_recovery_corrupt','Өмнөх хүсэлтийн бүртгэлийг уншиж чадсангүй. Шинэ дугаар үүсгэлгүй ажилтнаар шалгуулна уу.');}
   if(!value||Array.isArray(value)||Object.keys(value).sort().join(',')!=='createdAt,fingerprint,requestId,schema'||value.schema!==1||
     !UUID.test(value.requestId??'')||!HASH.test(value.fingerprint??'')||!Number.isSafeInteger(value.createdAt)||value.createdAt<1){
    fail('order_recovery_corrupt','Өмнөх хүсэлтийн бүртгэл буруу байна. Шинэ дугаар үүсгэлгүй ажилтнаар шалгуулна уу.');
   }
   return value;
  }
  write(value){
   try{this.storage.setItem(this.key,JSON.stringify(value));if(this.storage.getItem(this.key)!==JSON.stringify(value))throw new Error();}
   catch{fail('order_recovery_storage','Хүсэлтийн дугаарыг хадгалж чадсангүй. Захиалга илгээгдээгүй.');}
  }
  clear(requestId){
   const value=this.read();if(value?.requestId!==requestId)return false;
   try{this.storage.removeItem(this.key);return this.storage.getItem(this.key)===null;}catch{return false;}
  }
  pending(){this.ensure();const value=this.read();return value?{requestId:value.requestId,createdAt:value.createdAt}:null;}
  async run(normalizedPayload,send){
   this.ensure();
   if(!normalizedPayload||typeof normalizedPayload!=='object'||Array.isArray(normalizedPayload)||typeof send!=='function')fail('order_recovery_payload','Захиалгын хүсэлт шаардлагатай.');
   if(!this.crypto?.subtle||typeof this.crypto.randomUUID!=='function'||typeof this.locks?.request!=='function')fail('order_recovery_unavailable','Энэ браузерт хүсэлтийг давхардуулахгүй сэргээх боломжгүй байна. Шинэ цонх нээлгүй хадгалсан захиалгаа шалгана уу.');
   const payload=Object.fromEntries(Object.entries(normalizedPayload).filter(([key])=>key!=='request_id'));
   const serialized=canonical(payload);if(serialized.length>100000)fail('order_recovery_payload','Захиалгын хүсэлт хэт том байна.');
   return this.locks.request(this.key,{mode:'exclusive'},async()=>{
    this.ensure();let record=this.read();const recovered=record!==null;
    const requestId=record?.requestId??this.crypto.randomUUID();
    const digest=await this.crypto.subtle.digest('SHA-256',new TextEncoder().encode(requestId+'\n'+serialized));
    this.ensure();const fingerprint=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
    if(record&&record.fingerprint!==fingerprint)fail('order_recovery_pending','Өмнөх захиалгын илгээлт тодорхойгүй байна. Ижил мэдээллээр дахин илгээх эсвэл хадгалсан захиалгыг ажилтнаар шалгуулна уу.');
    if(!record){record={schema:1,requestId,fingerprint,createdAt:this.now()};this.write(record);}
    this.ensure();
    let result;
    try{result=await send({...payload,request_id:requestId});}
    catch(error){
     // A newly dispatched atomic SQL transaction that explicitly aborted may be
     // corrected. A recovered/unknown request must retain its key on ANY error,
     // including permission changes. 23505 never proves that no order exists.
     if(!recovered&&freshRollbackCodes.has(error?.code)&&this.isCurrent()===true)this.clear(requestId);
     throw error;
    }
    this.ensure();
    if(!result||!UUID.test(result.id??''))fail('order_recovery_unconfirmed','Захиалгын хадгалалт баталгаажаагүй байна. Өмнөх хүсэлтийн дугаарыг хадгаллаа.');
    const cleared=this.clear(requestId);
    return {result,requestId,recovered,recoveryPending:!cleared};
   });
  }
 }
 global.MomoOrderRequestRecovery=OrderRequestRecovery;
})(window);
