import test from 'node:test';import assert from 'node:assert/strict';import {readFile,mkdir,writeFile,unlink} from 'node:fs/promises';import {transpileModule,ModuleKind} from 'typescript';import {seed,migrate,balances} from '../lib/core.mjs';
const fixture=()=>{const s=seed({bom:[],purchase:[]},[]);s.materials=[{code:'M',name:'용기'}];s.opening={M:{total:30,error:20}};s.historical=Array.from({length:86},(_,i)=>({id:'h'+i,code:i===85?'':'M',name:'용기',quantity:'100',vendor:'업체',status:i<64?'입고완료':'대기'}));s.receipts=[{id:'existing',date:'2026-10-15',code:'M',warehouse:'김포창고',paid:2,free:1}];return migrate(s);};
let stored,fail=false,hold=false,arrivals=[];
const db={prepare(sql){let args=[];return {bind(...v){args=v;return this},async first(){return structuredClone(stored)},async run(){if(sql.startsWith('INSERT'))throw Error('atomic orderEdit must not seed/migrate');if(fail)throw Error('mock DB write failure');if(hold)await new Promise(resolve=>{arrivals.push(resolve);if(arrivals.length===2){hold=false;arrivals.splice(0).forEach(r=>r())}});if(args[2]!==stored.version)return {meta:{changes:0}};stored={version:stored.version+1,payload:args[0]};return {meta:{changes:1}};}};}};
globalThis.__orderCompletionEnv={DB:db};const f=new URL('../work/order-completion-api.mjs',import.meta.url);await mkdir(new URL('../work/',import.meta.url),{recursive:true});let source=await readFile(new URL('../app/api/state/route.ts',import.meta.url),'utf8');source=source.replace("import { env } from 'cloudflare:workers';","const env=globalThis.__orderCompletionEnv;").replaceAll('../../../','../').replace("from '../data/raw.json';","from '../data/raw.json' with {type:'json'};").replace("from '../data/inventory-review.json';","from '../data/inventory-review.json' with {type:'json'};");await writeFile(f,transpileModule(source,{compilerOptions:{module:ModuleKind.ESNext,target:99}}).outputText);const {POST}=await import(f.href);await unlink(f);
const reset=()=>{stored={version:146,payload:JSON.stringify(fixture())};fail=false;hold=false;arrivals=[];};
const payload=(id='h64')=>({id,code:id==='h85'?'':'M',name:'용기',vendor:'업체',qty:100,status:'입고완료',date:'',expected:'',note:'테스트',autoReceipt:{receiptDate:'2026-10-16',warehouse:'오류창고',quantity:100,extraQuantity:3}});
const post=(p=payload(),requestId='complete',version=146,type='orderEdit')=>POST(new Request('https://mock.invalid/api/state',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type,expectedVersion:version,requestId,payload:p})}));
test('실제 POST/CAS: historical 86(완료64/대기22) 모의 상태에서 한 건만 전환, 64건 소급 없음·version/log 1회',async()=>{reset();const old=JSON.parse(stored.payload);assert.equal((await post()).status,200);const s=JSON.parse(stored.payload);assert.equal(stored.version,147);assert.equal(s.receipts.length,2);assert.equal(balances(s,'M')['오류창고'],123);assert.deepEqual(s.historical.slice(0,64),old.historical.slice(0,64));assert.equal(s.orders.length,0);assert.equal(s.audit.length,old.audit.length+1);const once=structuredClone(stored);assert.equal((await post()).status,200);assert.deepEqual(stored,once);assert.equal((await post(payload(),'complete-again',147)).status,200);assert.equal(JSON.parse(stored.payload).receipts.length,2);assert.equal((await post({...payload('h0'),autoReceipt:undefined},'old-complete',148)).status,200);assert.equal(JSON.parse(stored.payload).receipts.length,2);});
test('version 충돌·유효성 오류·DB 저장 오류는 발주/입고/재고/버전/로그 전체 불변',async()=>{reset();const before=structuredClone(stored);assert.equal((await post(payload(),'stale',145)).status,409);assert.deepEqual(stored,before);for(const a of [{quantity:101},{warehouse:'X'},{receiptDate:'2026-02-30'},{extraQuantity:-1}]){const p=payload();p.autoReceipt={...p.autoReceipt,...a};assert.equal((await post(p,'invalid')).status,400);assert.deepEqual(stored,before);}fail=true;assert.equal((await post()).status,400);assert.deepEqual(stored,before);fail=false;assert.equal((await post()).status,200);assert.equal(stored.version,147);});
test('동시 완료 요청 CAS: 하나만 성공, 동일 requestId 재시도 중복 생성 없음',async()=>{reset();hold=true;const results=await Promise.all([post(payload(),'same'),post(payload(),'same')]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);assert.equal(stored.version,147);assert.equal(JSON.parse(stored.payload).receipts.length,2);const once=structuredClone(stored);assert.equal((await post(payload(),'same')).status,200);assert.deepEqual(stored,once);});
test('실제 POST: 코드 없는 legacy 목록만 생성·삭제, 완료 역전 차단, 삭제 후 재완료 재고 불변',async()=>{reset();const baseline=balances(JSON.parse(stored.payload),'M');assert.equal((await post(payload('h85'))).status,200);let s=JSON.parse(stored.payload);assert.equal(s.receipts.at(-1).inventoryApplied,false);assert.deepEqual(balances(s,'M'),baseline);const before=structuredClone(stored);assert.equal((await post({...payload('h85'),status:'대기'},'lower',147)).status,400);assert.deepEqual(stored,before);assert.equal((await post({id:s.receipts.at(-1).id},'delete',147,'deleteReceipt')).status,200);s=JSON.parse(stored.payload);assert.equal(s.historical[85].status,'대기');assert.deepEqual(balances(s,'M'),baseline);assert.equal((await post(payload('h85'),'again',148)).status,200);s=JSON.parse(stored.payload);assert.equal(s.receipts.filter(r=>!r.deleted&&r.sourceOrderId==='h85').length,1);assert.deepEqual(balances(s,'M'),baseline);});
test('자동 입고 실제 POST 수정: 날짜·창고·수량 변경, historical 상태·별칭·출처 보존 및 재시도',async()=>{reset();await post();let s=JSON.parse(stored.payload),r=s.receipts.at(-1);const auditCount=s.audit.length;const edit={...r,date:'2026-10-01',warehouse:'김포창고',paid:40,free:4,note:'수정\n비고'};assert.equal((await post(edit,'edit-auto',147,'receiptEdit')).status,200);s=JSON.parse(stored.payload);r=s.receipts.at(-1);assert.equal(s.receipts.length,2);assert.equal(s.historical[64].status,'부분입고');assert.equal(r.source,'order_completion');assert.equal(r.autoGenerated,true);assert.equal(r.sourceOrderId,'h64');assert.equal(r.quantity,40);assert.equal(r.extraQuantity,4);assert.equal(r.receiptDate,'2026-10-01');assert.equal(balances(s,'M')['김포창고'],57);assert.equal(balances(s,'M')['오류창고'],20);assert.equal(s.audit.length,auditCount+1);const once=structuredClone(stored);assert.equal((await post(edit,'edit-auto',147,'receiptEdit')).status,200);assert.deepEqual(stored,once);assert.equal((await post({id:r.id},'delete-edited',148,'deleteReceipt')).status,200);s=JSON.parse(stored.payload);assert.equal(s.historical[64].status,'대기');assert.equal(balances(s,'M')['김포창고'],13);assert.equal((await post(payload(),'complete-again',149)).status,200);assert.equal(JSON.parse(stored.payload).receipts.filter(r=>!r.deleted&&r.sourceOrderId==='h64').length,1);});
test('자동 입고 수정: 재고 미반영 legacy 유지, 신규 발주 부분입고 재계산',async()=>{reset();await post(payload('h85'));let r=JSON.parse(stored.payload).receipts.at(-1),baseline=balances(JSON.parse(stored.payload),'M');assert.equal((await post({...r,date:'2026-10-01',paid:30,free:5},'edit-unmapped',147,'receiptEdit')).status,200);let s=JSON.parse(stored.payload);assert.equal(s.receipts.at(-1).inventoryApplied,false);assert.deepEqual(balances(s,'M'),baseline);assert.equal(s.historical[85].status,'부분입고');reset();s=JSON.parse(stored.payload);s.orders=[{id:'new',code:'M',name:'용기',vendor:'업체',qty:100,status:'대기'}];s.receipts.push({id:'partial',orderId:'new',code:'M',date:'2026-10-15',warehouse:'김포창고',paid:30,free:0});stored.payload=JSON.stringify(s);const p=payload('new');p.autoReceipt.quantity=70;await post(p);r=JSON.parse(stored.payload).receipts.at(-1);assert.equal((await post({...r,paid:50},'edit-new',147,'receiptEdit')).status,200);assert.equal(JSON.parse(stored.payload).orders[0].status,'부분입고');});
test('자동 입고 수정 실패: 충돌·날짜·창고·수량·연결변경·마감잠금·DB 실패 원자성',async()=>{reset();await post();const r=JSON.parse(stored.payload).receipts.at(-1),before=structuredClone(stored);assert.equal((await post(r,'edit',146,'receiptEdit')).status,409);for(const change of [{date:'2026-02-30'},{warehouse:'X'},{paid:-1},{free:-1},{code:'OTHER'},{orderNumber:'OTHER'},{paid:0,free:0}]){assert.equal((await post({...r,...change},'bad-edit',147,'receiptEdit')).status,400);assert.deepEqual(stored,before);}fail=true;assert.equal((await post({...r,paid:20},'write-fail',147,'receiptEdit')).status,400);assert.deepEqual(stored,before);fail=false;for(const month of ['2026-10','2026-09']){const s=JSON.parse(before.payload);s.closes[month]={};stored.payload=JSON.stringify(s);const locked=structuredClone(stored);assert.equal((await post({...r,date:'2026-09-30'},'closed',147,'receiptEdit')).status,400);assert.deepEqual(stored,locked);}});

test('입고완료 API는 새 정확 코드의 공식 품명을 발주와 입고 양쪽에 저장하고 재시도에도 한 건만 유지',async()=>{
 reset();
 const initial=JSON.parse(stored.payload);
 initial.materials.push({code:'M2',name:'공식 품명 2'});
 stored.payload=JSON.stringify(initial);
 const p={...payload(),code:'M2',name:'오래된 발주 품명',autoReceipt:{...payload().autoReceipt,name:'클라이언트 품명',itemName:'클라이언트 품명'}};
 const response=await post(p,'canonical-complete',146);
 assert.equal(response.status,200);
 const first=JSON.parse(stored.payload),receipt=first.receipts.at(-1);
 assert.deepEqual([first.historical[64].code,first.historical[64].name],['M2','공식 품명 2']);
 assert.deepEqual([receipt.code,receipt.name,receipt.itemName],['M2','공식 품명 2','공식 품명 2']);
 const visible=(await response.json()).state.receipts.at(-1);
 assert.equal(visible.name,'공식 품명 2');
 assert.equal(visible.itemName,'공식 품명 2');
 assert.equal(balances(first,'M2').total,103);
 const once=structuredClone(stored);
 assert.equal((await post(p,'canonical-complete',146)).status,200);
 assert.deepEqual(stored,once);
 assert.equal((await post({...p,note:'완료 재저장'},'save-again',147)).status,200);
 const saved=JSON.parse(stored.payload);
 assert.equal(saved.receipts.length,first.receipts.length);
 assert.equal(balances(saved,'M2').total,103);
});

test('기존 자동 입고의 품명 보정 및 코드 변경은 행 ID를 유지하고 마감·수동 입고 보호를 유지',async()=>{
 reset();
 await post();
 let s=JSON.parse(stored.payload);
 const receiptId=s.receipts.at(-1).id;
 s.materials.push({code:'M2',name:'다른 공식 품명'});
 Object.assign(s.receipts.at(-1),{name:'',itemName:''});
 stored.payload=JSON.stringify(s);
 assert.equal((await post({...payload(),name:''},'repair',147)).status,200);
 s=JSON.parse(stored.payload);
 assert.deepEqual([s.receipts.at(-1).id,s.receipts.at(-1).name,s.receipts.at(-1).itemName],[receiptId,'용기','용기']);
 const fix={...payload(),code:'M2',name:'용기'};
 assert.equal((await post(fix,'recode',148)).status,200);
 s=JSON.parse(stored.payload);
 assert.deepEqual([s.receipts.at(-1).id,s.receipts.at(-1).code,s.receipts.at(-1).name,s.receipts.at(-1).itemName],[receiptId,'M2','다른 공식 품명','다른 공식 품명']);
 assert.equal(s.receipts.length,2);
 assert.equal(balances(s,'M').total,33);
 assert.equal(balances(s,'M2').total,103);
 for(const blocked of ['closed','manual']){
  const blockedState=structuredClone(s);
  if(blocked==='closed')blockedState.closes['2026-10']={};
  else delete blockedState.receipts.at(-1).source;
  stored.payload=JSON.stringify(blockedState);
  const before=structuredClone(stored);
  assert.equal((await post(payload(),'blocked-'+blocked,149)).status,400);
  assert.deepEqual(stored,before);
 }
});

test('미등록 코드는 동일한 품명이 있어도 매칭하지 않고 legacy 입력값을 보존',async()=>{
 reset();
 const response=await post({...payload(),code:'NOT-M',name:'용기'},'no-name-match',146);
 assert.equal(response.status,200);
 const s=JSON.parse(stored.payload),r=s.receipts.at(-1);
 assert.deepEqual([r.code,r.name,r.itemName,r.inventoryApplied],['NOT-M','용기','용기',false]);
 assert.equal(balances(s,'M').total,33);
});

test('5,000개 중 4,729개 입고완료: 미입고 제외, 실제 수량과 단가로 마감, 중복 저장 및 수정 원복 검증',async()=>{
 const {closingReport}=await import('../server/closing-report.mjs');
 const {beforeOrderStatus}=await import('../lib/order-completion.mjs');
 for(const free of [0,12]){
  reset();
  const original=JSON.parse(stored.payload),order=original.historical[64];
  Object.assign(order,{qty:5000,quantity:'5000'});
  stored.payload=JSON.stringify(original);
  const pre=balances(original,'M')['오류창고'];
  const p={...payload(),qty:5000,autoReceipt:{...payload().autoReceipt,quantity:4729,extraQuantity:free}};
  for(const quantity of [0,5001]){
   const before=structuredClone(stored);
   assert.equal((await post({...p,autoReceipt:{...p.autoReceipt,quantity}},'invalid-'+quantity)).status,400);
   assert.deepEqual(stored,before);
  }
  assert.equal((await post(p,'short')).status,200);
  let s=JSON.parse(stored.payload);
  const r=s.receipts.at(-1);
  assert.deepEqual([r.paid,r.free,s.historical[64].qty,s.audit[0].payload.shortfall],[4729,free,5000,271]);
  assert.equal(balances(s,'M')['오류창고'],pre+4729+free);
  assert.equal(beforeOrderStatus(s,s.historical[64]),'입고완료');
  assert.ok(!s.historical.filter(o=>beforeOrderStatus(s,o)!=='입고완료').some(o=>o.id===order.id));
  const report=state=>closingReport(state,'2026-10',{[r.id]:{code:'M',price:200}}).rows.filter(row=>row.orderId===order.id);
  assert.deepEqual(report(s).map(row=>[row.paid,row.free,row.supply]),[[4729,free,4729*200]]);
  const once=structuredClone(stored);
  assert.equal((await post(p,'short')).status,200);
  assert.deepEqual(stored,once);
  assert.equal((await post({...p,autoReceipt:undefined},'reopen-modal',147)).status,200);
  s=JSON.parse(stored.payload);
  assert.equal(s.receipts.length,2);
  assert.equal(report(s).length,1);
  assert.equal(balances(s,'M')['오류창고'],pre+4729+free);
  assert.equal((await post({...r,paid:4700},'edit-short',148,'receiptEdit')).status,200);
  s=JSON.parse(stored.payload);
  assert.equal(beforeOrderStatus(s,s.historical[64]),'입고완료');
  assert.equal(balances(s,'M')['오류창고'],pre+4700+free);
  assert.deepEqual(report(s).map(row=>[row.paid,row.supply]),[[4700,4700*200]]);
  assert.equal((await post({id:r.id},'delete-short',149,'deleteReceipt')).status,200);
  s=JSON.parse(stored.payload);
  assert.equal(beforeOrderStatus(s,s.historical[64]),'대기');
  assert.equal(balances(s,'M')['오류창고'],pre);
  assert.deepEqual(report(s),[]);
 }
});
