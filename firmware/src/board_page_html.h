#pragma once

// The board's own page (board_page.h). One file, no outside links: a phone on
// the board's Wi-Fi has no internet. Sent from flash in pieces. Checked by
// tests/board-page.test.mjs.

namespace BoardPage {

constexpr char kHtml[] = R"HTML(<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Your AddOne</title><link rel="icon" href="data:,">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#07080a;color:#f2f2ee;font:17px/1.5 system-ui,sans-serif}
main{max-width:460px;margin:0 auto;padding:28px 20px 48px}
h1{font-size:30px;line-height:1.15;margin:0 0 8px}
h2{font-size:21px;margin:44px 0 8px;padding-top:28px;border-top:1px solid #22262c}
p{margin:0 0 16px;color:#b9bec6}
label{display:block;font-weight:600;margin:18px 0 6px}
input,select,button{font:inherit;width:100%;min-height:50px;border-radius:12px;padding:10px 14px}
input,select{background:#12151a;color:inherit;border:1px solid #39404a}
button{margin-top:24px;border:0;background:#e9e9e3;color:#07080a;font-weight:600}
button:disabled{opacity:.5}button.quiet{background:#1a1e24;color:#f2f2ee}b{color:#f2f2ee}
:focus-visible{outline:3px solid #a5f6ce;outline-offset:2px}
.say{margin:16px 0 0;color:#a5f6ce}.bad{color:#ffb48a}
.code{font-size:44px;font-weight:700;letter-spacing:.14em;color:#a5f6ce;margin:8px 0}
[hidden]{display:none}
</style></head><body><main>
<h1 id="title" tabindex="-1">Your AddOne</h1>
<p id="intro">Reading the board.</p>
<form id="form" hidden>
<label for="name">Habit</label><input id="name" maxlength="40" autocomplete="off" required>
<label for="goal">Goal</label><select id="goal"><option value="">No goal, one light a day</option></select>
<label for="reset">A new day starts at</label><input id="reset" type="time" required>
<p class="say" id="zone"></p>
<button id="save">Save to the board</button>
</form>
<section id="wifi" hidden>
<h2>Home Wi-Fi</h2>
<div id="joined" hidden><p>The board uses <b id="network"></b>. On that Wi-Fi, open <b id="address"></b>. To use another Wi-Fi, choose it here.</p>
<button id="leave" class="quiet">Forget this Wi-Fi</button></div>
<form id="join">
<p id="where">Not needed, but then every phone at home can open the board, and it sets its own clock. Write this address down, because this page closes when the board joins: <b id="homeName"></b></p>
<label for="ssid">Wi-Fi name</label><input id="ssid" list="networks" maxlength="32" autocomplete="off" autocapitalize="off" required><datalist id="networks"></datalist>
<label for="password">Wi-Fi password</label><input id="password" type="password" maxlength="63" autocomplete="off">
<button>Join</button></form>
<div id="compare" hidden><p>Does the board show this code?</p><p class="code" id="pairCode"></p>
<button id="same">Yes, the same</button><button id="other" class="quiet">No</button></div>
</section>
<section id="update" hidden>
<h2>Update the firmware</h2>
<p>The board runs <span id="version"></span>. Get the new firmware.bin before you join the board's Wi-Fi, then choose it here. If nothing opens, type 192.168.4.1 in Safari or Chrome and send it from there.</p>
<label for="file">Firmware file</label><input id="file" type="file" accept=".bin,application/octet-stream">
<button id="send">Send to the board</button>
</section>
<p class="say" id="say" role="status"></p>
<button id="again" hidden>Back to the settings</button>
</main>
<script>
"use strict";
const $=id=>document.getElementById(id);
const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC";
const LOST="The board did not answer. Stay on its Wi-Fi and try again. If its Wi-Fi is gone, hold the button for 5 seconds.";
const say=(text,bad)=>{$("say").textContent=text;$("say").className=bad?"say bad":"say"};
let sure=false;
const busy=on=>{$("save").disabled=$("send").disabled=$("leave").disabled=on};
for(let n=1;n<8;n++)$("goal").add(new Option(n+(n>1?" days":" day")+" a week",n));
function finish(title,text){$("form").hidden=$("update").hidden=$("wifi").hidden=true;say("");$("title").textContent=title;$("intro").textContent=text;$("title").focus()}
async function load(){
  $("again").disabled=true;
  try{
    const late=new Promise((_,no)=>setTimeout(no,8000));
    const b=await(await Promise.race([fetch("/api/v1/local/info"),late])).json();
    $("again").hidden=true;$("title").textContent="Your AddOne";
    if(b.has_account)return finish("This board is in an account","Change it in the AddOne app.");
    $("intro").textContent=b.standalone?"Change the habit or set the clock. The days on the board stay.":"Name your habit. The board then works on its own.";
    $("name").value=b.habit_name||"Main habit";$("goal").value=b.standalone?b.weekly_target||"":3;$("reset").value=b.day_reset||"00:00";
    $("zone").textContent="The clock is set from this phone or computer: "+zone+".";
    $("version").textContent=b.firmware_version;$("form").hidden=false;$("update").hidden=!b.standalone;
    if(b.home)showHome(b.home);
  }catch(e){$("intro").textContent=LOST;$("again").hidden=false}
  $("again").disabled=false;
}
$("again").onclick=()=>{$("intro").textContent="Looking for the board.";load()};
$("form").onsubmit=async e=>{
  e.preventDefault();
  const name=$("name").value.trim().replace(/\s+/g," "),goal=$("goal").value;
  if(!name)return say("Give the habit a name.",true);
  if(new TextEncoder().encode(name).length>63)return say("The board cannot hold a name this long. Shorten it.",true);
  busy(true);say("Saving.");
  const body={schema_version:1,utc:Math.floor(Date.now()/1000),habit_name:name,timezone:zone,day_reset:$("reset").value.slice(0,5),recipe:goal?"weekly_goal":"simple"};
  if(goal)body.weekly_target=+goal;
  if(sure)body.confirm_date=true;
  try{
    const r=await fetch("/api/v1/local/setup",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),a=await r.json();
    sure=a.error==="date_check";
    if(!r.ok)say(a.message||LOST,true);
    else{
      finish("Saved","The board shows your habit now. Its Wi-Fi is off, so your phone goes back to your own. To change something, hold the button for 5 seconds until the light turns blue, then join the board's Wi-Fi again."+(a.keeps_time?"":" It found no clock chip, so set the clock here again after a power cut."));
      $("again").hidden=false;
    }
  }catch(e){say(LOST,true)}
  busy(false);
};
// The home network: only when the board's firmware has that part.
function showHome(home){
  $("wifi").hidden=false;$("joined").hidden=!home.network;$("where").hidden=!!home.network;$("homeName").textContent="http://"+home.name;
  $("network").textContent=home.network;$("address").textContent="http://"+home.name+(home.address?" or http://"+home.address:"");
  fetch("/api/v1/provisioning/info").then(r=>r.json()).then(a=>{if(a.last_failure_reason)say(a.last_failure_reason,true)}).catch(()=>{});
  fetch("/api/v1/provisioning/networks").then(r=>r.json()).then(a=>{for(const n of a.networks||[])$("networks").append(new Option(n.ssid))}).catch(()=>{});
}
const script=()=>window.joinWifi?Promise.resolve():new Promise((done,fail)=>{
  const s=document.createElement("script");s.src="/wifi.js";s.onload=done;s.onerror=()=>{s.remove();fail(new Error(LOST))};document.head.append(s);
});
$("join").onsubmit=async e=>{
  e.preventDefault();
  busy(true);$("join").hidden=true;$("form").hidden=$("update").hidden=true;say("One moment.");
  const address=$("homeName").textContent;
  try{
    await script();
    await joinWifi({ssid:$("ssid").value,password:$("password").value,
      confirmCode:code=>new Promise(answer=>{
        say("");$("pairCode").textContent=code;$("compare").hidden=false;$("same").focus();
        const reply=yes=>{$("compare").hidden=true;answer(yes)};
        $("same").onclick=()=>reply(true);$("other").onclick=()=>reply(false);
      }),
      progress:step=>{if($("compare").hidden)say(step==="joining"?"The board is joining your Wi-Fi.":step==="press"?"Now press the board's button once.":"Wait. Don't press the button yet.")}});
    finish("Now go back to your Wi-Fi","Open "+address+" there. If the board does not answer, join its own Wi-Fi again and reload this page: it says what went wrong.");
  }catch(e){
    say(e.message&&e.name==="Error"?e.message:LOST,true);
    $("compare").hidden=true;$("join").hidden=$("form").hidden=$("update").hidden=false;
  }
  busy(false);
};
$("leave").onclick=async()=>{
  busy(true);
  try{
    const r=await fetch("/api/v1/local/forget-wifi",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}),a=await r.json();
    if(r.ok){$("joined").hidden=true;$("where").hidden=false;say("The board has forgotten this Wi-Fi.")}else say(a.message||LOST,true);
  }catch(e){say(LOST,true)}
  busy(false);
};
$("send").onclick=()=>{
  const file=$("file").files[0];
  if(!file)return say("Choose the firmware file first.",true);
  busy(true);say("Sending. Stay near the board.");
  const x=new XMLHttpRequest();
  x.open("POST","/api/v1/local/update");x.setRequestHeader("Content-Type","application/octet-stream");
  let shown=0;
  x.upload.onprogress=e=>{const p=Math.floor(e.loaded/e.total*10)*10;if(p>shown)say("Sending: "+(shown=p)+"%")};
  x.onerror=()=>{busy(false);say(LOST,true)};
  x.onload=()=>{
    busy(false);
    let a={};try{a=JSON.parse(x.responseText)}catch(e){}
    if(x.status!==200||!a.code)return say(a.message||LOST,true);
    finish("Do the codes match?","Look at the lights on the board. If they show this code, press the button once. If not, do nothing: the board drops the file after 3 minutes.");
    const code=document.createElement("p");code.className="code";code.textContent=a.code;
    const after=document.createElement("p");after.textContent="Then leave the power on for a minute. The board restarts with "+a.version+" and keeps your days. If the new version does not run, the old one comes back.";
    $("intro").after(code,after);
  };
  x.send(file);
};
// Under another name (a phone looking for the internet) the board refuses the calls above.
if(location.host==="192.168.4.1")load();else location.replace("//192.168.4.1/");
</script></body></html>
)HTML";

} // namespace BoardPage
