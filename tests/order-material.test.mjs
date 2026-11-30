import test from 'node:test';import assert from 'node:assert/strict';import {orderMaterialSelection,updateOrderMaterial,prepareOrderPayload} from '../lib/order-material.mjs';
const materials=[{code:'MHT-AC00-CC',name:'솔루션 용기'},{code:'MHT-AC00-CP',name:'솔루션 캡'},{code:'DELETED',name:'삭제 품목',deleted:true}];
test('정확 코드 및 소문자·앞뒤 공백 정규화 즉시 매칭',()=>{for(const raw of ['MHT-AC00-CC','  mht-ac00-cc \n']){const r=orderMaterialSelection(materials,raw);assert.equal(r.code,'MHT-AC00-CC');assert.equal(r.input,'MHT-AC00-CC');assert.equal(r.name,'솔루션 용기');assert.equal(r.valid,true);}assert.equal(orderMaterialSelection(materials,'MHT-AC00').valid,false);});
test('미등록·삭제된 코드 오류 및 저장 차단, 빈 입력은 미선택',()=>{for(const code of ['UNKNOWN','DELETED']){const f=updateOrderMaterial({code:'MHT-AC00-CC'},materials,code);assert.equal(f.code,'');assert.equal(orderMaterialSelection(materials,code).error,'등록된 부자재 품목코드가 아닙니다.');assert.throws(()=>prepareOrderPayload(f,materials),/등록된 부자재/);}const empty=orderMaterialSelection(materials,'  ');assert.equal(empty.error,'');assert.equal(empty.code,'');assert.equal(empty.valid,false);assert.throws(()=>prepareOrderPayload({code:''},materials),/선택/);});
test('입력·목록 양방향 동기화, 선택 해제 및 수정 초기값과 기존 필드 보존',()=>{const before={id:'existing',code:'MHT-AC00-CC',vendor:'업체',qty:10,date:'2026-10-15',expected:'2026-10-20',status:'대기',note:'비고'};const initial=updateOrderMaterial(before,materials,before.code);assert.equal(initial._materialInput,before.code);assert.equal(initial.code,before.code);const pasted=updateOrderMaterial(initial,materials,' mht-ac00-cp ');assert.equal(pasted.code,'MHT-AC00-CP');assert.equal(pasted._materialInput,pasted.code);const selected=updateOrderMaterial(pasted,materials,'MHT-AC00-CC');assert.equal(selected._materialInput,'MHT-AC00-CC');assert.equal(selected.name,'솔루션 용기');for(const key of ['id','vendor','qty','date','expected','status','note'])assert.equal(selected[key],before[key]);assert.equal(updateOrderMaterial(selected,materials,'').code,'');const payload=prepareOrderPayload(selected,materials);assert.equal('_materialInput' in payload,false);assert.equal(payload.code,before.code);assert.equal(before.name,undefined);});

test('발주 수정은 모달 초기의 빈 품명·과거 품명을 정확히 일치한 공식 품명으로 채움',async()=>{
 const {updateEditedOrderMaterial}=await import('../lib/order-material.mjs');
 for(const name of ['',undefined,'오래된 품명']){
  const form={id:'order',code:'MHT-AC00-CC',name,qty:3};
  assert.deepEqual(updateEditedOrderMaterial(form,materials,form.code,{initial:true}),{...form,name:'솔루션 용기'});
 }
});

test('발주 수정 붙여넣기와 목록 선택은 같은 helper를 사용하고 미매칭·빈 코드에서도 사용자 품명 보존',async()=>{
 const {updateEditedOrderMaterial}=await import('../lib/order-material.mjs');
 const {readFile}=await import('node:fs/promises');
 const form={code:'MHT-AC00-CC',name:'사용자 품명'};
 const pasted=updateEditedOrderMaterial(form,materials,' mht-ac00-cp ');
 assert.equal(pasted.name,'솔루션 캡');
 assert.equal(updateEditedOrderMaterial(pasted,materials,'MHT-AC00-CC').name,'솔루션 용기');
 for(const code of ['','MHT-AC00','솔루션 용기','DELETED'])assert.equal(updateEditedOrderMaterial(form,materials,code).name,form.name);
 const ui=await readFile(new URL('../components/order-edit.tsx',import.meta.url),'utf8');
 assert.match(ui,/useState<any>\(\(\)=>updateEditedOrderMaterial\([^\n]+initial:true/);
 assert.match(ui,/function material\(value:string\)\{Form\(\(f:any\)=>updateEditedOrderMaterial\(f,state.materials,value\)\)/);
 assert.equal((ui.match(/onChange=\{e=>material\(e.target.value\)\}/g)||[]).length,2);
});
