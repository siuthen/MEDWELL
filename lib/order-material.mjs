export const materialForOrderCode=(materials,code)=>code?materials.find(m=>!m.deleted&&m.code===code):undefined;
export const normalizeOrderCode=value=>String(value??'').trim().toUpperCase();
export function orderMaterialSelection(materials,value){const input=normalizeOrderCode(value),material=materialForOrderCode(materials,input);return {input,code:material?.code||'',name:material?.name||'',valid:!!material,error:input&&!material?'등록된 부자재 품목코드가 아닙니다.':''};}
export function updateOrderMaterial(form,materials,value){const selection=orderMaterialSelection(materials,value);return {...form,_materialInput:selection.input,code:selection.code,name:selection.name};}
export function prepareOrderPayload(form,materials){const selection=orderMaterialSelection(materials,form._materialInput??form.code);if(!selection.valid)throw Error(selection.error||'부자재를 선택하세요.');const {_materialInput,...payload}=form;return {...payload,code:selection.code,name:selection.name};}
// Editing keeps the user's name until an exact active code resolves.
export function updateEditedOrderMaterial(form,materials,value=form.code,{initial=false}={}){
 const selection=orderMaterialSelection(materials,value);
 return {...form,code:selection.code||(initial?value:selection.input),name:selection.name||form.name};
}
