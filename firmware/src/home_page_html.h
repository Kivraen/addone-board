#pragma once

// The board's web app on the home network (home_page.h). One file, nothing
// from the internet. Checked by tests/board-page.test.mjs.

namespace HomePage {

constexpr char kHtml[] = R"HTML(<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black">
<title>AddOne</title><link rel="icon" href="data:,">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#07080a;color:#f2f2ee;font:17px/1.5 system-ui,sans-serif}
main{max-width:560px;margin:0 auto;padding:28px 20px 64px}
h1{font-size:30px;line-height:1.15;margin:0 0 4px;overflow-wrap:anywhere}
p{margin:0 0 16px;color:#b9bec6}form p{margin:12px 0 0}
label,legend{display:block;font-weight:600;margin:20px 0 6px;padding:0}
fieldset{border:0;margin:0;padding:0}
input,select,button{font:inherit;width:100%;min-height:50px;border-radius:12px;padding:10px 14px}
input,select{background:#12151a;color:inherit;border:1px solid #39404a}
input[type=range]{padding:0;border:0;background:none;accent-color:#e9e9e3}
button{border:0;background:#e9e9e3;color:#07080a;font-weight:600}
form button{margin-top:24px}
button.quiet{background:#1a1e24;color:#f2f2ee}
button:disabled{opacity:.4}
:focus-visible{outline:3px solid #a5f6ce;outline-offset:2px}
#lights{display:grid;grid-template-columns:repeat(21,1fr);gap:3px;background:#0d0f12;border:1px solid #22262c;border-radius:14px;padding:12px;margin:20px 0 32px}
#lights i{aspect-ratio:1;border-radius:22%;background:#191c21}
.week{display:flex;align-items:center;gap:8px;margin-bottom:12px}
.week b{flex:1;text-align:center;font-weight:600}
.week button{width:50px;padding:0;font-size:22px}
#days{display:grid;grid-template-columns:repeat(7,1fr);gap:6px}
#days button{padding:10px 0;background:#14171c;color:#b9bec6;line-height:1.2;font-weight:500}
#days button small{display:block;font-size:13px}
#days button[aria-pressed=true]{background:#f2f2ee;color:#07080a}
#days button.today{box-shadow:0 0 0 2px #a5f6ce}
details{border-top:1px solid #22262c;padding:4px 0}
#days+p{margin:12px 0 36px;font-size:15px;text-align:center}
summary{cursor:pointer;font-weight:600;padding:14px 0;list-style-position:outside;margin-left:20px}
details>*:last-child{margin-bottom:20px}
.colors{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.colors label{margin:0;font-weight:500;text-align:center;font-size:15px;border:1px solid #39404a;border-radius:12px;padding:12px 4px;cursor:pointer}
.colors input{position:absolute;opacity:0;width:1px;height:1px;min-height:0}
.colors label:has(:checked){border-color:#f2f2ee;background:#1a1e24}
.colors label:has(:focus-visible){outline:3px solid #a5f6ce;outline-offset:2px}
.colors span{display:block;height:14px;margin-bottom:6px}
.colors span i{display:inline-block;width:14px;height:14px;border-radius:4px;margin:0 2px;border:1px solid #39404a}
.check{display:flex;align-items:center;gap:12px}
.check input{width:24px;min-height:24px;margin:0;accent-color:#e9e9e3}
#code{font-size:34px;letter-spacing:.3em;text-align:center;font-weight:700}
#say{position:sticky;bottom:12px;margin:16px 0 0;padding:12px 16px;border-radius:12px;background:#12241b;color:#a5f6ce}
#say.bad{background:#2a1a12;color:#ffb48a}#say:empty{display:none}
[hidden]{display:none!important}
</style></head><body><main>
<section id="connect" hidden>
<h1>Your AddOne</h1>
<div id="ask"><p>The board shows a code on its lights. Type it here to connect this browser.</p>
<button id="show">Show the code</button></div>
<form id="enter" hidden><label for="code">Code on the board</label>
<input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{5}" maxlength="5" required>
<button>Connect</button></form>
</section>
<section id="board" hidden>
<h1 id="name"></h1><p id="goalText"></p>
<div id="lights" role="img"></div>
<div id="calendar">
<div class="week"><button class="quiet" id="back" aria-label="Earlier">&lsaquo;</button><b id="range"></b><button class="quiet" id="next" aria-label="Later">&rsaquo;</button></div>
<div id="days"></div><p>Tap a day to change it.</p>
</div>
<p id="noTime"></p>
<details><summary>Habit</summary><form id="habit">
<label for="habitName">Name</label><input id="habitName" maxlength="40" autocomplete="off" required>
<label for="goal">Goal</label><select id="goal"><option value="">No goal, one light a day</option></select>
<label for="reset">A new day starts at</label><input id="reset" type="time" required>
<p id="zone"></p><button>Save</button></form></details>
<details><summary>Lights</summary><form id="look">
<label class="check" id="autoRow"><input type="checkbox" id="auto">Follow the light in the room (needs the light sensor)</label>
<label for="brightness">Brightness</label><input type="range" id="brightness" min="1" max="100">
<fieldset><legend>Colors</legend><div class="colors" id="colors"></div></fieldset>
<button>Save</button></form></details>
<details><summary>This board</summary>
<p>For another phone on this Wi-Fi, open <b id="address"></b> there and type the code the board shows.</p>
<p>Firmware <span id="version"></span>. To update it or change the Wi-Fi, hold the board's button for 5 seconds and join its own Wi-Fi.</p>
<p id="browsers"></p><button class="quiet" id="forget">Disconnect the other browsers</button></details>
</section>
<p id="say" role="status"></p>
</main>
<script>
"use strict";
const $=id=>document.getElementById(id);
const LOST="The board does not answer. Check that it has power and is on this Wi-Fi.";
const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC";
const PALETTES={classic:["Classic","#fff","#4dff00","#ff2d00"],amber:["Sky","#3fbcff","#fff","#000"],ice:["Ice","#eaf9ff","#38d6ff","#8201d1"],rose:["Geek","#7dff00","#7dff00","#f00"]};
const DAY=864e5,EDITABLE=168;
let key=null,spare=null,b=null,weeksBack=0,sure=false,busy=false,timer=0;
try{key=localStorage.getItem("addone-key")}catch(e){}
// The key also stays in the address, so a bookmark or a home screen icon opens connected.
const linked=/^#k=([0-9a-f]{32})$/.exec(location.hash);
if(linked&&linked[1]!==key){spare=key;key=linked[1]}
const say=(text,bad)=>{$("say").textContent=text;$("say").className=bad?"bad":""};
const el=(tag,props,...inside)=>{const e=Object.assign(document.createElement(tag),props);e.append(...inside);return e};
const keep=value=>{key=value;try{value?localStorage.setItem("addone-key",value):localStorage.removeItem("addone-key")}catch(e){}
  history.replaceState(null,"",value?"#k="+value:location.pathname)};

async function call(path,body){
  const abort=new AbortController(),t=setTimeout(()=>abort.abort(),8000);
  try{
    const headers=key?{"X-AddOne-Key":key}:{};
    if(body)headers["Content-Type"]="application/json";
    const r=await fetch(path,{method:body?"POST":"GET",headers,body:body&&JSON.stringify(body),cache:"no-store",signal:abort.signal});
    const a=await r.json();
    if(r.status===401){
      if(spare){key=spare;spare=null;return call(path,body)}
      keep(null);showConnect();
    }
    return r.ok?a:Object.assign(a,{error:a.error||"failed",message:a.message||LOST});
  }catch(e){return{error:"lost",message:LOST}}
  finally{clearTimeout(t)}
}
// One change at a time; the buttons wait for the board's answer.
async function change(path,body,done){
  if(busy)return null;
  busy=true;
  const slow=setTimeout(()=>say("One moment."),500);
  const a=await call(path,body);
  busy=false;clearTimeout(slow);
  if(a.error)say(a.message,true);else{say(done||"");if(a.days||a.today===null)show(a)}
  return a;
}

function showConnect(){$("board").hidden=true;$("connect").hidden=false;$("ask").hidden=false;$("enter").hidden=true}
$("show").onclick=async()=>{
  const a=await change("/api/v1/home/connect",{});
  if(!a||a.error)return;
  $("ask").hidden=true;$("enter").hidden=false;$("code").value="";$("code").focus();
};
$("enter").onsubmit=async e=>{
  e.preventDefault();
  const a=await change("/api/v1/home/code",{code:$("code").value});
  if(!a)return;
  if(a.error==="no_code"){$("ask").hidden=false;$("enter").hidden=true}
  if(a.error){$("code").value="";$("code").focus();return}
  keep(a.key);await load();$("name").focus();
};

const at=date=>Date.parse(date+"T00:00:00Z");
const iso=time=>new Date(time).toISOString().slice(0,10);
const text=(time,options)=>new Intl.DateTimeFormat(undefined,Object.assign({timeZone:"UTC"},options)).format(time);
const isDone=ago=>ago>=0&&ago<EDITABLE&&!!(parseInt(b.days.substr((ago>>3)*2,2),16)>>(ago&7)&1);

function show(a){
  b=a;
  $("connect").hidden=true;$("board").hidden=false;
  $("name").textContent=document.title=b.habit_name;
  $("goalText").textContent=b.weekly_target?b.weekly_target+(b.weekly_target>1?" days":" day")+" a week":"One light a day";
  $("calendar").hidden=$("lights").hidden=!b.today;$("noTime").hidden=!!b.today;
  $("noTime").textContent=b.clock_from_network?"The date does not match the days saved on the board. Check the date of this phone, then save the habit below.":"The board does not know the time yet. It asks the internet for it, or you can save the habit below to set it from here.";
  $("version").textContent=b.firmware_version;$("address").textContent=b.name+" or "+b.address;
  $("browsers").textContent=b.browsers>1?b.browsers+" browsers are connected to this board.":"";
  $("forget").hidden=b.browsers<2;
  if(!b.today)return;
  const colors=PALETTES[b.palette]||PALETTES.classic;
  const lights=$("lights");
  while(lights.children.length<168)lights.append(document.createElement("i"));
  [...b.lights].forEach((c,i)=>{lights.children[i].style.background=+c?colors[c]:""});
  const today=at(b.today),start=at(b.start);
  let count=0;for(let i=0;i<EDITABLE;i++)count+=isDone(i);
  lights.setAttribute("aria-label","The board: "+count+(count===1?" day":" days")+" done");
  const monday=today-(new Date(today).getUTCDay()+6)%7*DAY-weeksBack*7*DAY;
  $("range").textContent=weeksBack?text(monday,{day:"numeric",month:"short"})+" to "+text(monday+6*DAY,{day:"numeric",month:"short"}):"This week";
  $("next").disabled=!weeksBack;
  $("back").disabled=monday<=start||(today-monday)/DAY+7>=EDITABLE;
  const focused=document.activeElement&&document.activeElement.dataset.date;
  $("days").replaceChildren(...[0,1,2,3,4,5,6].map(i=>{
    const time=monday+i*DAY,ago=(today-time)/DAY,done=isDone(ago);
    const button=el("button",{type:"button",className:ago?"":"today",disabled:time<start||ago<0||ago>=EDITABLE},el("small",{},text(time,{weekday:"short"})),text(time,{day:"numeric"}));
    button.dataset.date=iso(time);
    button.setAttribute("aria-pressed",done);
    button.setAttribute("aria-label",text(time,{weekday:"long",day:"numeric",month:"long"})+(ago?"":", today"));
    button.onclick=()=>change("/api/v1/home/day",{date:iso(time),done:!done});
    return button;
  }));
  if(focused)for(const button of $("days").children)if(button.dataset.date===focused)button.focus();
}
// The forms, only when the page opens or after a save: never under someone's fingers.
function fill(){
  if(!b)return;
  $("habitName").value=b.habit_name;$("goal").value=b.weekly_target||"";$("reset").value=b.day_reset;
  $("zone").textContent="Time zone: "+b.timezone+(b.timezone===zone?"":". Saving changes it to "+zone);
  $("auto").checked=b.ambient_auto;$("autoRow").hidden=!b.ambient_auto;$("brightness").value=b.brightness;
  for(const input of document.getElementsByName("palette"))input.checked=input.value===b.palette;
}
$("back").onclick=()=>{weeksBack++;show(b)};
$("next").onclick=()=>{weeksBack--;show(b)};
for(let n=1;n<8;n++)$("goal").add(new Option(n+(n>1?" days":" day")+" a week",n));
for(const id in PALETTES){
  const[name,...colors]=PALETTES[id];
  const dots=el("span",{ariaHidden:"true"});
  for(const color of colors){const dot=el("i",{});dot.style.background=color;dots.append(dot)}
  $("colors").append(el("label",{},el("input",{type:"radio",name:"palette",value:id}),dots,name));
}
$("habit").onsubmit=async e=>{
  e.preventDefault();
  const name=$("habitName").value.trim().replace(/\s+/g," "),goal=$("goal").value;
  if(!name)return say("Give the habit a name.",true);
  if(new TextEncoder().encode(name).length>63)return say("The board cannot hold a name this long. Shorten it.",true);
  const body={schema_version:1,utc:Math.floor(Date.now()/1000),habit_name:name,timezone:zone,day_reset:$("reset").value.slice(0,5),recipe:goal?"weekly_goal":"simple"};
  if(goal)body.weekly_target=+goal;
  if(sure)body.confirm_date=true;
  const a=await change("/api/v1/home/setup",body,"Saved.");
  if(!a)return;
  sure=a.error==="date_check";
  if(!a.error)fill();
};
$("look").onsubmit=async e=>{
  e.preventDefault();
  const picked=[...document.getElementsByName("palette")].find(input=>input.checked);
  const a=await change("/api/v1/home/look",{brightness:+$("brightness").value,ambient_auto:$("auto").checked,palette:picked?picked.value:b.palette},"Saved.");
  if(a&&!a.error)fill();
};
$("forget").onclick=async()=>{
  const a=await change("/api/v1/home/forget-others",{},"Only this browser is connected now.");
  if(a&&!a.error)load();
};
async function load(){
  const a=await call("/api/v1/home/board");
  if(a.error){if(a.error!=="not_connected"&&a.error!=="busy")say(a.message,true);return}
  if($("say").textContent===LOST)say("");
  const first=!b;
  if(first||JSON.stringify(a)!==JSON.stringify(b))show(a);
  if(first){fill();keep(key);byName()}
}
// The name stays when the router gives the board another number. Not every
// phone finds it: then this page stays where it is.
function byName(){
  if(location.hostname===b.name)return;
  fetch("//"+b.name+"/api/v1/home/info",{mode:"no-cors",cache:"no-store"}).then(()=>{if(!busy)location.replace("//"+b.name+"/#k="+key)}).catch(()=>{});
}
// A press on the board shows up here within a few seconds.
async function follow(){
  clearTimeout(timer);
  if(!document.hidden&&key&&!busy)await load();
  timer=setTimeout(follow,b?4000:2000);
}
document.addEventListener("visibilitychange",()=>{if(!document.hidden)follow()});
$("name").tabIndex=-1;
if(!key)showConnect();
follow();
</script></body></html>
)HTML";

} // namespace HomePage
