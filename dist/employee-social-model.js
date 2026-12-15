/* Internal Social input contract. Server validation and authorization are authoritative. */
(function(global) {
  'use strict';
  const fields=Object.freeze({post:['title','body'],task:['title','description','assignee_id','due_date','status','progress_percent'],event:['title','description','starts_at','ends_at','location'],leave:['user_id','starts_on','ends_on','reason','status'],schedule:['user_id','work_date','starts_at','ends_at','note'],payroll:['user_id','period','base_amount','additions','deductions','status']});
  const uuid=value=>{if(typeof value!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value))throw new Error('Ажилтан эсвэл бүртгэлийн дугаар буруу.');return value;};
  const date=value=>{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(value)||!Number.isFinite(Date.parse(value+'T00:00:00Z'))||new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value)throw new Error('Огноо буруу байна.');return value;};
  function cents(value) {
    const text=String(value??'');
    if(!/^(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/u.test(text))throw new Error('Мөнгөн дүнг 0-ээс багагүй, хоёр хүртэл бутархай оронтой оруулна уу.');
    const [whole,fraction='']=text.split('.');const result=Number(whole)*100+Number(fraction.padEnd(2,'0'));
    if(!Number.isSafeInteger(result)||result>100000000000000)throw new Error('Мөнгөн дүн зөвшөөрөгдөх хязгаараас хэтэрсэн.');return result;
  }
  function calculatePayroll(value) {
    const base=cents(value.base_amount),adds=cents(value.additions??0),deducts=cents(value.deductions??0),net=base+adds-deducts;
    if(net<0||net>100000000000000)throw new Error('Гарт олгох цалингийн дүн буруу.');
    return {base_amount:base/100,additions:adds/100,deductions:deducts/100,net_amount:net/100};
  }
  function validate(kind,raw) {
    if(!Object.hasOwn(fields,kind)||!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Бүртгэлийн төрөл буруу.');
    const value={};
    for(const [key,item]of Object.entries(raw)) {
      if(!fields[kind].includes(key)&&!['id','version'].includes(key))throw new Error('Дэмжигдээгүй талбар байна.');
      if(key==='id'){value.id=uuid(item);continue;}
      if(key==='version'){if(!Number.isSafeInteger(item)||item<1)throw new Error('Хувилбар буруу. Жагсаалтаа шинэчилнэ үү.');value.version=item;continue;}
      if(['assignee_id','user_id'].includes(key)){value[key]=uuid(item);continue;}
      if(key==='progress_percent'){if(item===''||item===undefined)continue;const n=typeof item==='number'?item:typeof item==='string'&&/^\d{1,3}$/u.test(item)?Number(item):NaN;if(!Number.isSafeInteger(n)||n<0||n>100)throw new Error('Гүйцэтгэлийн хувь 0–100 хооронд бүхэл тоо байна.');value[key]=n;continue;}
      if(['base_amount','additions','deductions'].includes(key)){value[key]=cents(item)/100;continue;}
      if(key==='due_date'&&(item===''||item===null)){value[key]=null;continue;}
      if(['due_date','starts_on','ends_on','work_date'].includes(key)){value[key]=date(item);continue;}
      if(['starts_at','ends_at'].includes(key)){
        if(typeof item!=='string'||!/(?:Z|[+-]\d{2}:\d{2})$/u.test(item)||!Number.isFinite(Date.parse(item)))throw new Error('Цагийг цагийн бүстэй оруулна уу.');value[key]=new Date(item).toISOString();continue;
      }
      if(typeof item!=='string')throw new Error('Текст талбар буруу.');
      const max=key==='title'?200:key==='period'?7:12000;
      if(item.length>max)throw new Error(`Текст ${max} тэмдэгтээс хэтэрсэн.`);
      value[key]=item.trim();
    }
    if(value.id&&!value.version||!value.id&&value.version)throw new Error('Засах бүртгэлийн хувилбар шаардлагатай.');
    if(!value.id){
      const required=({post:['title','body'],task:['title'],event:['title','starts_at','ends_at'],leave:['starts_on','ends_on','reason'],schedule:['user_id','work_date','starts_at','ends_at'],payroll:['user_id','period','base_amount']})[kind];
      if(required.some(key=>value[key]===undefined||value[key]===''))throw new Error('Шаардлагатай талбаруудыг бөглөнө үү.');
    }
    if(value.title!==undefined&&!value.title)throw new Error('Гарчиг оруулна уу.');
    const states={task:['planned','in_progress','review','done'],leave:['pending','approved','rejected','cancelled'],payroll:['draft','published']};
    if(value.status!==undefined&&!states[kind]?.includes(value.status))throw new Error('Төлөв буруу.');
    if(value.period!==undefined&&!/^20\d{2}-(?:0[1-9]|1[0-2])$/u.test(value.period))throw new Error('Цалингийн сар буруу.');
    if(value.starts_on&&value.ends_on&&value.starts_on>value.ends_on||value.starts_at&&value.ends_at&&value.starts_at>=value.ends_at)throw new Error('Хугацааны эхлэл, төгсгөлийг зөв оруулна уу.');
    if(kind==='payroll'&&value.base_amount!==undefined&&value.additions!==undefined&&value.deductions!==undefined)calculatePayroll(value);
    return value;
  }
  function objectFields(raw,allowed,required) {
    if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!allowed.includes(key))||required.some(key=>!Object.hasOwn(raw,key)))throw new Error('Цагийн бүртгэлийн талбарууд буруу байна.');
  }
  function validateClockRequest(action,raw) {
    const keys=action==='in'?['request_id']:action==='out'?['request_id','session_id']:null;
    if(!keys)throw new Error('Цагийн бүртгэлийн үйлдэл буруу.');
    objectFields(raw,keys,keys);
    const value={request_id:uuid(raw.request_id)};
    if(action==='out')value.session_id=uuid(raw.session_id);
    return value;
  }
  function attendanceTimestamp(value) {
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)||!Number.isFinite(Date.parse(value)))throw new Error('Серверийн цагийн мэдээлэл буруу байна.');
    date(value.slice(0,10));
    // Preserve PostgreSQL microseconds: rounding a pagination cursor to JS
    // milliseconds could skip or repeat sessions that share a millisecond.
    return value;
  }
  function validateAttendanceCursor(raw) {
    if(raw===null||raw===undefined)return null;
    objectFields(raw,['started_at','id'],['started_at','id']);
    return {started_at:attendanceTimestamp(raw.started_at),id:uuid(raw.id)};
  }
  function validateAttendanceOptions(raw) {
    objectFields(raw,['from_date','to_date','cursor','page_size'],['from_date','to_date']);
    const from=date(raw.from_date),to=date(raw.to_date),days=(Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000;
    if(days<0||days>30)throw new Error('Ирсэн өдрөөр 31 хүртэл хоногийн хүрээ сонгоно уу.');
    const pageSize=raw.page_size??25;
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>200)throw new Error('Жагсаалтын хэмжээ буруу байна.');
    return {from_date:from,to_date:to,cursor:validateAttendanceCursor(raw.cursor),page_size:pageSize};
  }
  function taskProgress(row) {if(row?.status==='done')return 100;return Number.isSafeInteger(row?.progress_percent)&&row.progress_percent>=0&&row.progress_percent<=100?row.progress_percent:row?.status==='planned'?0:null;}
  function taskWeekRange(value) {const first=date(value);const stamp=new Date(first+'T12:00:00Z');if(stamp.getUTCDay()!==1)throw new Error('Долоо хоногийн Даваа гарагийг сонгоно уу.');stamp.setUTCDate(stamp.getUTCDate()+6);return {week_start:first,week_end:stamp.toISOString().slice(0,10)};}
  function taskState(row,today) {date(today);return row?.status!=='done'&&typeof row?.due_date==='string'&&row.due_date<today?'overdue':row?.status??'planned';}
  global.MomoEmployeeSocialModel=Object.freeze({fields,uuid,validate,calculatePayroll,taskProgress,taskWeekRange,taskState,validateClockRequest,attendanceTimestamp,validateAttendanceCursor,validateAttendanceOptions});
})(window);
