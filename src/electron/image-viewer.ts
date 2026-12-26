import { getAppLanguage, t } from "../shared/i18n";

// Only generated image documents include these controls. No preload or IPC.
export function imageViewer(media: string): string {
  const en = getAppLanguage() === "en";
  const modifier = process.platform === "darwin" ? "⌘" : "Ctrl";
  return `<!doctype html><html lang="${en ? "en" : "ja"}"><meta charset="utf-8">
<style>
*{box-sizing:border-box}
html{background:#11151b;color:#e7edf6;color-scheme:dark;overflow-anchor:none}
body{margin:0;font:13px system-ui,sans-serif}
main{display:flex;min-height:100vh;width:max-content;min-width:100%;padding:50px 8px 8px}
img{margin:auto;display:block;flex:none}
#fit{position:fixed;top:0;left:0;right:0;height:42px;display:flex;align-items:center;justify-content:center;gap:4px;background:#191e26;border-bottom:1px solid #303843}
button{background:transparent;color:inherit;font:inherit;border:1px solid transparent;border-radius:5px;height:30px;min-width:30px;cursor:pointer}
button:hover,button[aria-pressed=true]{background:#243951;border-color:#53789c}
button:focus-visible{outline:2px solid #ffbf63}
output{width:56px;text-align:center;font-variant-numeric:tabular-nums}
span{margin-left:12px;color:#a8bad0;font-size:12px}
@media(max-width:480px){span{display:none}}
</style>
<main><img id="image" src="${media}" alt=""></main>
<div id="fit">
<button id="out" aria-label="${t("縮小")}">−</button><output id="percent"></output>
<button id="in" aria-label="${t("拡大")}">＋</button>
<button id="actual">100%</button><button id="contain">${t("全体表示")}</button>
<span>${modifier} + ${t("ホイールで拡大・縮小")}</span></div>
<script>
const img=document.getElementById('image'), byId=id=>document.getElementById(id);
function render(scale){
  if(!img.naturalWidth)return;
  const fit=Math.min(1,Math.max(1,innerWidth-16)/img.naturalWidth,Math.max(1,innerHeight-58)/img.naturalHeight);
  const value=scale?Math.max(Math.min(fit,.05),Math.min(8,scale)):fit;
  img.dataset.zoom=scale?String(value):'0';
  img.style.width=img.naturalWidth*value+'px';
  byId('percent').textContent=Number((value*100).toFixed(value<.1?1:0))+'%';
  byId('contain').setAttribute('aria-pressed',String(!scale));
  byId('actual').setAttribute('aria-pressed',String(!!scale&&value===1));
}
function zoom(factor,x=innerWidth/2,y=innerHeight/2+21){
  const before=img.getBoundingClientRect();
  if(!before.width||!img.naturalWidth)return;
  const u=Math.max(0,Math.min(1,(x-before.left)/before.width));
  const v=Math.max(0,Math.min(1,(y-before.top)/before.height));
  render(factor===0?1:before.width/img.naturalWidth*factor);
  const after=img.getBoundingClientRect();
  scrollBy(after.left+after.width*u-x,after.top+after.height*v-y);
}
byId('out').onclick=()=>zoom(1/1.2);
byId('in').onclick=()=>zoom(1.2);
byId('actual').onclick=()=>zoom(0);
byId('contain').onclick=()=>{render(0);scrollTo(0,0)};
addEventListener('wheel',event=>{
  if(!(event.ctrlKey||event.metaKey)||!event.deltaY)return;
  event.preventDefault();
  const delta=event.deltaMode?Math.sign(event.deltaY)*100:event.deltaY;
  zoom(Math.pow(1.2,-Math.max(-100,Math.min(100,delta))/100),event.clientX,event.clientY);
},{passive:false});
addEventListener('resize',()=>{if(!Number(img.dataset.zoom))render(0)});
img.addEventListener('load',()=>render(0),{once:true});
if(img.complete)render(0);
</script></html>`;
}
