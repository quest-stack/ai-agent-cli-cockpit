import { t } from "../shared/i18n";

// The offline guest gets data only, never HTML supplied by a document.
export function officeViewer(raw:string):string {
  const data=JSON.stringify(JSON.parse(raw)).replaceAll("<","\\u003c");
  const labels={
    saved:t("保存しました"),edit:t("手直し"),apply:t("変更を反映"),cancel:t("キャンセル"),undo:t("元に戻す"),dirty:t("未保存"),
    hint:t("ダブルクリックで手直し"),slideHint:t("編集する文字をダブルクリック。スライドは下の文字を選んでください。"),save:t("編集したコピーを保存"),blocked:t("数式・日付は原本で編集してください。"),
    check:t("保存後に再計算・レイアウトを確認してください。閉じると未保存の変更は消えます。"),bad:t("この入力は保存できません。文字や数値を入力してください。"),
    partial:t("一部のみ表示しています。全体は原本で確認してください。"),
    word:t("本文と表を表示しています。画像やページ配置は印刷表示で確認できます。"),
    grid:t("セルを選んで値と数式を確認できます。書式は簡易表示です。"),
    copy:t("選択セルをコピー"), copied:t("コピーしました"), previous:t("前へ"), next:t("次へ"),
    failed:t("この表示では読み取れません。印刷表示をお試しください。")
  };
  return `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;color:#21354b;background:#e5eaf0;font:14px/1.6 system-ui,sans-serif}
header{background:#1c2531;color:#eff6ff;padding:7px 10px}
nav,section{display:flex;align-items:center;gap:5px;overflow:auto}nav:empty,section:empty{display:none}
section{margin-top:6px}header small{display:block;margin-top:4px;color:#c4d4e5}
button,input{font:inherit;color:inherit;background:#273648;border:1px solid #465770;border-radius:5px;padding:3px 9px;white-space:nowrap}
button{cursor:pointer}button:hover,button[aria-pressed=true]{background:#205284;border-color:#80bfff}button:disabled{opacity:.5}
input{min-width:65px;flex:1}output{min-width:42px}body{height:100vh;display:flex;flex-direction:column}main{overflow:auto;flex:1}
article{background:white;max-width:820px;margin:12px auto;padding:5%;line-height:1.9;overflow-wrap:anywhere}
table{border-collapse:separate;border-spacing:0;background:white}
td,th{border-right:1px solid #dae1e7;border-bottom:1px solid #dae1e7;padding:3px 7px;white-space:pre-wrap;overflow-wrap:anywhere}
th{background:#eaf1f6;position:sticky;top:0;font-weight:500;min-width:38px;z-index:1}
tbody th{left:0;top:auto}thead th:first-child{left:0;z-index:2}
td.active{outline:2px solid #007ac8;outline-offset:-2px}
article table{width:100%;border:1px solid #bbc9d2}article td{padding:8px}
img{display:block;margin:auto;width:100%;height:auto}pre{white-space:pre-wrap;background:white;padding:16px;margin:12px}
[data-edit]:hover{outline:1px dashed #007ac8;cursor:text}
.changed{box-shadow:inset 0 -3px #e3a12c;background-color:#fff2c9!important;color:#283346!important}
footer{background:#1c2531;color:#ffe1a4;padding:5px 10px;font-size:12px}
dialog{border:1px solid #53789c;border-radius:9px;background:#192538;color:white;width:min(440px,90%);padding:16px}
dialog::backdrop{background:#0006}dialog input{display:block;width:100%;margin:12px 0;padding:9px}
dialog button{margin-right:6px}dialog button:first-of-type{background:#ffbf63;color:#172334}dialog small{display:block;margin-top:8px}
pre div{padding:4px;border-bottom:1px solid #dae1e7}
</style><header><nav></nav><section></section><small></small></header><main></main><footer></footer><dialog><b></b><input maxlength="4096"><small></small></dialog>
<script>
const data=${data}, labels=${JSON.stringify(labels)};
const main=document.querySelector('main'),nav=document.querySelector('nav'),bar=document.querySelector('section'),hint=document.querySelector('small');
const el=(parent,tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;parent.append(n);return n};
const btn=(p,s,f)=>{const b=el(p,'button',s);b.onclick=f;return b};
const xml=s=>{if(s.includes('<!DOCTYPE'))throw Error();const d=new DOMParser().parseFromString(s,'application/xml');if(d.querySelector('parsererror'))throw Error();return d};
const all=(n,k)=>Array.from(n.getElementsByTagNameNS('*',k));
const attr=(n,k)=>n?.getAttribute('ss:'+k)||'';
let scale=1;
function zoom(f){scale=Math.min(3,Math.max(.5,scale*f));main.firstElementChild.style.zoom=scale}
main.addEventListener('wheel',e=>{if(e.ctrlKey||e.metaKey){e.preventDefault();zoom(e.deltaY<0?1.15:1/1.15)}},{passive:false});
function notice(partial,text){hint.textContent=(partial||data.partial?labels.partial+' ':'')+text}
const changes=new Map(),foot=document.querySelector('footer'),dialog=document.querySelector('dialog'),field=dialog.querySelector('input');
let submit;
const apply=btn(dialog,labels.apply,()=>submit(false)),undo=btn(dialog,labels.undo,()=>submit(true));
btn(dialog,labels.cancel,()=>dialog.close());
field.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)submit(false)};
function status(){document.title=changes.size?'editing':'reader';foot.textContent=changes.size?labels.dirty+' ('+changes.size+') · '+labels.save+' · '+labels.check:(data.kind==='slides'?labels.slideHint:labels.hint)}
status();
function bind(node,ref,original,caption,onChange){
 const key=JSON.stringify(ref);
 const initial=node.textContent;
 const refresh=()=>{
  const change=changes.get(key);
  node.textContent=change?change.value:initial;
  node.classList.toggle('changed',!!change);
 };
 refresh();
 node.dataset.edit='true';node.title=labels.hint;
 node.ondblclick=()=>{
  dialog.querySelector('b').textContent=caption;
  field.value=changes.get(key)?.value??original;
  undo.disabled=!changes.has(key);
  const note=dialog.querySelector('small');note.textContent=labels.check;
  submit=revert=>{
   const v=field.value;
   if(!revert&&ref.kind==='excel'&&(/^\\s*[=+@]/.test(v)||(/^\\s*-/.test(v)&&!/^-[0-9]+(\\.[0-9]+)?$/.test(v)))){note.textContent=labels.bad;return}
   if(revert||v===original)changes.delete(key);
   else if(changes.has(key)||changes.size<100)changes.set(key,{...ref,value:v});
   else {note.textContent=labels.dirty+' 100 / 100';return}
   refresh();status();dialog.close();if(onChange)onChange();
  };
  document.title='editing';dialog.showModal();field.select();
 };
}
dialog.onclose=()=>{document.title=changes.size?'editing':'reader'};
window.officeSaved=()=>{foot.textContent=labels.saved};
window.getOfficeChanges=()=>dialog.open?null:Array.from(changes.values());
function word(){
 const body=all(xml(data.xml),'body')[0],out=el(main,'article');
 notice(false,labels.word);
 const indices=new Map(all(body,'t').map((n,i)=>[n,i]));
 function words(container,r){
  for(const n of all(r,'t')){
   const text=n.textContent,span=el(container,'span',text);
   if(text.trim()&&text.length<=4096&&n.parentNode.localName==='r')bind(span,{kind:'word',index:indices.get(n),before:text},text,labels.edit);
  }
 }
 for(const node of body.children){
  if(node.localName==='p'){
   const style=all(node,'pStyle')[0]?.getAttribute('w:val')||'';
   const p=el(out,/^Heading[1-6]$/i.test(style)?'h'+style.slice(-1):'p');
   for(const r of all(node,'r')){
    if(all(r,'vanish').length||r.closest('del'))continue;
    const span=el(p,'span');words(span,r);
    if(all(r,'b').length)span.style.fontWeight='bold';
    if(all(r,'br').length)el(p,'br');
   }
  }else if(node.localName==='tbl'){
   const table=el(out,'table');
   for(const row of all(node,'tr')){
    const tr=el(table,'tr');
    for(const c of row.children)if(c.localName==='tc'){
     const cell=el(tr,'td');for(const para of all(c,'p'))words(el(cell,'div'),para);
     cell.colSpan=Math.min(100,Number(all(c,'gridSpan')[0]?.getAttribute('w:val'))||1);
    }
   }
  }
 }
 if(!out.textContent.trim())notice(false,labels.failed);
}
function slides(){
 let i=0;
 const prev=btn(nav,'‹ '+labels.previous,()=>show(i-1)),count=el(nav,'output'),next=btn(nav,labels.next+' ›',()=>show(i+1));
 const img=el(main,'img'),text=el(main,'pre');
 function show(index){
  i=Math.max(0,Math.min(data.pages.length-1,index));
  const page=data.pages[i];img.src='data:image/png;base64,'+page.image;text.replaceChildren();
  for(const shape of page.shapes){
   const line=el(text,'div',shape.text);
   if(shape.text.length<=4096&&!/[\\r\\n\\t]/.test(shape.text))bind(line,{kind:'slides',slide:i+1,shape:shape.shape,before:shape.text},shape.text,labels.edit+' · '+(i+1));
  }
  count.textContent=(i+1)+' / '+data.total;prev.disabled=!i;next.disabled=i===data.pages.length-1;
  main.scrollTop=0;notice(false,'');
 }
 addEventListener('keydown',e=>{if(dialog.open)return;if(e.key==='ArrowRight')show(i+1);if(e.key==='ArrowLeft')show(i-1)});
 show(0);
}
const letters=n=>n?letters(Math.floor((n-1)/26))+String.fromCharCode(65+(n-1)%26):'';
function excel(){
 const address=el(bar,'output'),value=el(bar,'input');value.readOnly=true;value.setAttribute('aria-label','fx');
 let active;
 document.addEventListener('copy',event=>{
  if(!active||!event.clipboardData||document.activeElement===value||!getSelection()?.isCollapsed)return;
  event.clipboardData.setData('text/plain',active.textContent);
  event.preventDefault();
 });
 const copy=btn(bar,labels.copy,()=>{
  if(!active)return;
  const tmp=el(bar,'textarea');tmp.value=active.textContent;tmp.select();
  if(document.execCommand('copy'))copy.textContent=labels.copied;
  tmp.remove();
 });
 const tabs=data.pages.map((page,i)=>btn(nav,page.name,()=>show(i)));
 function show(index){
  const page=data.pages[index],d=xml(page.xml);
  notice(page.partial,labels.grid);
  tabs.forEach((b,i)=>b.setAttribute('aria-pressed',String(index===i)));
  main.replaceChildren();active=null;value.value='';address.textContent='';copy.textContent=labels.copy;
  const table=el(main,'table');table.style.zoom=scale;table.style.tableLayout='fixed';
  const top=el(el(table,'thead'),'tr'),body=el(table,'tbody');el(top,'th');
  const styles=new Map(all(d,'Style').map(s=>[attr(s,'ID'),s]));
  const widths=Array(page.cols).fill(96);let col=1;
  for(const c of all(d,'Column')){
   col=Number(attr(c,'Index'))||col;
   const end=Math.min(page.cols+1,col+1+Number(attr(c,'Span')));
   for(;col<end;col++)widths[col-1]=attr(c,'Hidden')==='1'?0:Math.max(30,Math.min(650,Number(attr(c,'Width'))*4/3||96));
  }
  let w=46;for(let c=1;c<=page.cols;c++)if(widths[c-1]){el(top,'th',letters(c)).style.width=widths[c-1]+'px';w+=widths[c-1]}
  table.style.width=w+'px';
  // Excel omits the first used row index in a SpreadsheetML range export.
  let row=page.first||1;
  const rows=new Map();for(const r of all(d,'Row')){row=Number(attr(r,'Index'))||row;rows.set(row++,r)}
  const covered=new Set();
  for(let r=1;r<=page.rows;r++){
   const src=rows.get(r);if(attr(src,'Hidden')==='1')continue;
   const tr=el(body,'tr');el(tr,'th',r);
   const cells=new Map();let j=1;
   if(src)for(const cell of all(src,'Cell')){j=Number(attr(cell,'Index'))||j;cells.set(j,cell);j+=1+Number(attr(cell,'MergeAcross'))}
   for(let c=1;c<=page.cols;c++){
    const key=r+','+c;if(covered.has(key)||!widths[c-1])continue;
    const cell=cells.get(c),v=cell&&all(cell,'Data')[0],td=el(tr,'td',v?.textContent||'');
    td.dataset.ref=letters(c)+r;
    td.dataset.fx=attr(cell,'Formula')?(page.fx[key]||attr(cell,'Formula')):'';
    td.colSpan=Math.min(page.cols-c+1,1+Number(attr(cell,'MergeAcross')));
    td.rowSpan=Math.min(page.rows-r+1,1+Number(attr(cell,'MergeDown')));
    if(td.colSpan>1||td.rowSpan>1)for(let a=0;a<td.rowSpan;a++)for(let b=0;b<td.colSpan;b++)covered.add((r+a)+','+(c+b));
    if(attr(v,'Type')==='Number')td.style.textAlign='right';
    if(td.dataset.fx||!['','Number','String'].includes(attr(v,'Type'))||(v?.textContent.length||0)>4096){
     td.ondblclick=()=>{foot.textContent=labels.blocked};
    } else {
     const old=v?.textContent||'';
     bind(td,{kind:'excel',sheet:page.name,cell:td.dataset.ref},old,page.name+' · '+td.dataset.ref,()=>td.click());
    }
    const st=styles.get(attr(cell,'StyleID')||attr(src,'StyleID'));
    if(!st)continue;
    const font=all(st,'Font')[0],bg=attr(all(st,'Interior')[0],'Color');
    if(bg)td.style.backgroundColor=bg;
    if(font){td.style.color=attr(font,'Color');if(attr(font,'Bold')==='1')td.style.fontWeight='bold'}
    for(const line of all(st,'Border')){
     const edge=attr(line,'Position');if(['Top','Left','Right','Bottom'].includes(edge))td.style['border'+edge]='1px solid '+(attr(line,'Color')||'#64748b');
    }
    const fmt=attr(all(st,'NumberFormat')[0],'Format');
    if(td.classList.contains('changed'))continue;
    if(attr(v,'Type')==='Number'&&/^[0#.,]+%$/.test(fmt))td.textContent=(Number(v.textContent)*100).toLocaleString()+'%';
    else if(attr(v,'Type')==='Number'&&fmt.includes('#,##'))td.textContent=Number(v.textContent).toLocaleString(undefined,{maximumFractionDigits:12});
   }
  }
  table.onclick=e=>{
   const td=e.target.closest('td');if(!td)return;
   active?.classList.remove('active');active=td;td.classList.add('active');
   address.textContent=td.dataset.ref;value.value=td.dataset.fx||td.textContent;copy.textContent=labels.copy;
  };
  main.scrollTo(0,0);
 }
 show(0);
}
try{
 if(data.kind==='word')word();else if(data.kind==='slides')slides();else excel();
 btn(bar,'−',()=>zoom(1/1.15));btn(bar,'100%',()=>zoom(1/scale));btn(bar,'＋',()=>zoom(1.15));
}catch{hint.textContent=labels.failed}
</script>`;
}
