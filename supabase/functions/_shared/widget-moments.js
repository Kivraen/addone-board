// Made by tools/build-widget-content.mjs from lib/widget-moments.ts. Do not edit.
const e=[],t=[(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),e.widgetMoments=function(e,t,n){const{devices:s}=(0,a.mapOwnedDevices)({cache:(0,a.createDeviceMappingCache)(),
claimedSessions:e.sessions,currentUserName:"",memberships:e.memberships,metrics:e.metrics,snapshots:e.snapshots}),l=t.flatMap(e=>s.find(t=>t.id===e)??[]);return 0===l.length?[]:(0,
r.widgetTimeline)(l,{friends:{cheers:e.cheers.map(o),nudges:e.nudges.map(o)},link:"",now:n,timezone:i(e.timezone)}).map(({content:e,date:t})=>({boards:e.boards,timestamp:t.getTime()}))}
;const n=t(1),r=t(2),a=t(14),o=e=>({boardId:e.board_id,color:(0,n.readFriendColor)(e.color,e.tint),day:e.day,name:e.name,userId:e.user_id});function i(e){try{return new Intl.DateTimeFormat("en-US",{
timeZone:e}),e}catch{return"UTC"}}},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),e.friendColorName=e.FRIEND_COLORS=void 0,e.readFriendColor=function(t,n){
if("string"==typeof n&&/^[0-9a-f]{6}$/i.test(n))return`#${n.toUpperCase()}`;const r="number"==typeof t&&t>=0&&t<=3?Math.floor(t):0;return e.FRIEND_COLORS[r].color},e.friendColor=function(e,t){
const{brightness:o,hue:i,saturation:s}=function(e){const[t,n,r]=[1,3,5].map(t=>Number.parseInt(e.slice(t,t+2),16)/255),a=Math.max(t,n,r),o=a-Math.min(t,n,r);return{brightness:a,
hue:(60*(0===o?0:a===t?(n-r)/o%6:a===n?(r-t)/o+2:(t-n)/o+4)+360)%360,saturation:0===a?0:o/a}
}(e),l=void 0===t?i:(t%360+360)%360,d=l>180?l-360:l,u=a.find(([e,t])=>d>e&&d<t),c=u?d-u[0]<u[1]-d?u[0]:u[1]:d;return!u&&s>=n&&o>=r?e.toUpperCase():function(e,t,n){return`#${[5,3,1].map(r=>(r=>{
const a=(r+e/60)%6;return Math.round(255*n*(1-t*Math.max(0,Math.min(a,4-a,1))))})(r).toString(16).padStart(2,"0")).join("")}`.toUpperCase()}((c+360)%360,Math.max(s,n),Math.max(o,r))},
e.FRIEND_COLORS=[{color:"#FF3296",name:"Pink"},{color:"#FF9632",name:"Orange"},{color:"#C8FF32",name:"Lime"},{color:"#32FFC8",name:"Mint"},{color:"#3296FF",name:"Blue"},{color:"#9632FF",name:"Violet"
}],e.friendColorName=t=>null===t?"Automatic":e.FRIEND_COLORS.find(e=>e.color===t)?.name??"Your own";const n=.6,r=.9,a=[[-15,25],[80,145]]},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),
e.WIDGET_DAYS_AHEAD=e.WIDGET_FRESH_MS=void 0,e.widgetBoard=g,e.widgetsNext=function(e){const{hasLoaded:t,keptOwner:n,mode:r,owner:a,status:o}=e
;return"cloud"===r&&"signedOut"===o?"empty":t?"boards":"signedIn"===o&&void 0!==n&&n!==a?"empty":"leave"},e.widgetTimeline=function(t,n){
const{friends:r,link:a,now:o,sample:i=!1,server:s,timezone:l}=n,d=s?{link:a,server:s}:{link:a};if(i)return[{content:{boards:t.map(e=>g(e,o,null)),...d},date:o}];const u=t.map(t=>{
const{at:n}=f(t,o),a=n?n.getTime()+e.WIDGET_FRESH_MS:0;return[o.getTime(),...a>o.getTime()?[a]:[],...p(t,o)].sort((e,t)=>e-t).map(e=>({board:g(t,o,new Date(e),{friends:r,timezone:l}),time:e}))
}),c=e=>({boards:u.map(t=>t.filter(t=>t.time<=e)).map(e=>e[e.length-1].board),...d}),m=[{content:c(o.getTime()),date:o}],y=new Set(u.flat().map(({time:e})=>e))
;for(const e of[...y].sort((e,t)=>e-t).slice(1)){const t=c(e);JSON.stringify(t)!==JSON.stringify(m[m.length-1].content)&&m.push({content:t,date:new Date(e)})}return m}
;const n=t(3),r=t(4),a=t(6),o=t(8),i=t(9),s=t(10),l=t(13),d=t(7),u={cheers:[],nudges:[]};e.WIDGET_FRESH_MS=36e5,e.WIDGET_DAYS_AHEAD=7;const c=["S","M","T","W","T","F","S"];function m(e){
return new Date(`${e}T00:00:00.000Z`).getUTCDay()}function f(e,t){if(e.isProjectedBeyondSnapshot){const t=e.lastSnapshotAt?new Date(e.lastSnapshotAt):null,n=(0,
a.addLocalDays)(e.logicalToday,-1),r=t?(0,d.getLogicalToday)(e.timezone,e.resetTime,t):n;return{at:t,day:r<n?r:n}}const n=(0,i.latestConnectionActivityAt)(e);return{
at:null===n?null:new Date(Math.min(n,t.getTime())),day:e.logicalToday}}function g(t,i,g=i,p={}){const y=f(t,i),h=g?function(e,t){if((0,
d.getLogicalToday)(e.timezone,e.resetTime,t)===e.logicalToday||!e.dateGrid)return e;const{dateGrid:n,days:a,logicalToday:o,today:i,weekTargets:s}=(0,d.buildRuntimeBoardProjection)({
fallbackWeeklyTarget:(0,r.resolveCurrentWeekTarget)(e),now:t,resetTime:e.resetTime,snapshot:{boardDays:e.days,currentWeekStart:e.dateGrid[e.today.weekIndex][0],todayRow:e.today.dayIndex,
weekTargets:e.weekTargets},timezone:e.timezone,weekStart:e.weekStart});return{...e,dateGrid:n,days:a,logicalToday:o,today:i,weekTargets:s}}(t,g):t,_=(0,r.getMergedPalette)(t.paletteId,(0,
s.sanitizeCustomPalette)(t.customPalette)),b=function(e,t,n){const a=(0,r.isSimpleBoard)(e),o=(t,n)=>(a?(0,r.simpleCellDate)(e,t,n):e.dateGrid?.[n]?.[t])??null,i=n=>null!==n&&n>t&&n<=e.logicalToday
;return(0,r.buildBoardCells)(e).map((t,r)=>t.map((t,s)=>((t,r,s)=>{if("done"===t)return"d";if("weekSuccess"===t)return"g";if("weekFail"===t)return Array.from({length:7
},(e,t)=>o(t,s)).some(i)||n?"o":"m";if("future"===t)return".";if(!a&&7===r)return"o";const l=o(r,s);return l===e.logicalToday?"t":i(l)?"u":"o"})(t,r,s)).join(""))}(h,y.day,function(e){
const t=parseInt(e.replace("#",""),16);return Number.isNaN(t)||Math.max(t>>16,t>>8&255,255&t)<24}(_.weekFail)),T=function(e,t,n){if(!(0,r.isSimpleBoard)(e)){
const n=e.today.weekIndex,r=e.dateGrid?.[n]??[];return{labels:[...Array.from({length:7},(e,t)=>c[r[t]?m(r[t]):(t+1)%7]),"Goal"],lights:t.map(e=>e[n]).join(""),today:e.today.dayIndex}}const o=(0,
r.buildDayLookup)(e),i=(0,r.resolveSimpleAnchor)(e),s=Array.from({length:8},(t,n)=>(0,a.addLocalDays)(e.logicalToday,n-7));return{labels:s.map(e=>c[m(e)]),
lights:s.map(t=>t<i?".":o(t)?"d":t===e.logicalToday?"t":t>n?"u":"o").join(""),today:7}}(h,b,y.day),S="d"===T.lights[T.today],w=(0,
o.boardStatsForMode)(h),A=y.day<h.logicalToday?y.day:h.logicalToday,E=g?function(t){const{at:n,day:r,doneToday:o,now:i,timezone:s,today:l}=t;if(!n)return{long:"Open AddOne to update",
short:"Not updated"};const d=(0,a.daysBetween)(r,l);if(d<=0){if(o||i.getTime()-n.getTime()<e.WIDGET_FRESH_MS)return;const t=n.toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit",timeZone:s})
;return{long:`Updated ${t}`,short:t}}if(1===d)return{long:"Updated yesterday",short:"Yesterday"};const u=new Date(`${r}T00:00:00.000Z`),c=e=>u.toLocaleDateString("en-US",{timeZone:"UTC",...e})
;return d<e.WIDGET_DAYS_AHEAD?{long:`Updated ${c({weekday:"long"})}`,short:c({weekday:"short"})}:{long:`Updated ${c({day:"numeric",month:"short"})}`,short:c({day:"numeric",month:"short"})}}({at:y.at,
day:y.day,doneToday:S,now:g,timezone:p.timezone,today:h.logicalToday}):void 0,I=function(e,t,n){
const a=(t?n.cheers:n.nudges).filter(({boardId:t,day:n})=>n===e.logicalToday&&(null===t||t===e.boardId)),o=a.filter(({userId:e},t)=>a.findIndex(t=>t.userId===e)===t);if(0===o.length)return
;const{col:i,row:s}=(0,r.getTodayHighlight)(e),[d,u]=t?["cheer","cheered"]:["nudge","nudged"];return{at:{col:i,row:s},colors:o.slice(0,3).map(({color:e})=>e),kind:d,
text:o.length>1?`${o.length} friends ${u}`:`${(0,l.firstName)(o[0].name)} ${u} you`}}(h,S,p.friends??u);return{...E?{asOf:E}:{},accent:(0,n.accentOf)(_),...t.caseColor?{caseColor:t.caseColor}:{},
colors:[_.dayOn,_.weekSuccess,_.weekFail],count:"goal"===w.mode?w.thisWeek:(0,o.simpleBoardStats)({...h,logicalToday:A}).streak,doneToday:S,...I?{friends:I}:{},..."goal"===w.mode?{
goal:w.thisWeekTarget}:{},id:t.id,name:t.name,rows:b,week:T}}function p(t,n){const r=e=>(0,d.getLogicalToday)(t.timezone,t.resetTime,new Date(6e4*e)),o=(e,t,n)=>{for(;n-t>1;){
const a=Math.floor((t+n)/2);r(a)<e?t=a:n=a}return n},i=Math.floor(n.getTime()/6e4),s=r(i),l=[];for(let t=1;t<=e.WIDGET_DAYS_AHEAD;t+=1){const e=(0,a.addLocalDays)(s,t),n=l[l.length-1],d=n+1440
;void 0===n?l.push(o(e,i,i+1560)):r(d)===e&&r(d-1)<e?l.push(d):l.push(o(e,d-120,d+120))}return l.map(e=>6e4*e)}},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),e.NEUTRAL_ACCENT=void 0,
e.contrast=d,e.accentOf=function(t){const r=t?o(t.dayOn):null;if(!r||Math.min(...r)>249||Math.max(...r)<24)return e.NEUTRAL_ACCENT;for(let e=0;e<1;e+=.05){const t=i(s(r,[255,255,255],e))
;if(d(t,i(n))>=a)return t}return e.NEUTRAL_ACCENT},e.onAccent=function(e){return d(e,r)>=d(e,"#FFFFFF")?r:"#FFFFFF"},e.accentTint=function(e,t,r="#17181B"){return i(s(o(r)??n,o(e)??n,t))},
e.NEUTRAL_ACCENT="#F9F9F9";const n=[28,29,32],r="#0A0B0D",a=4.5;function o(e){const t=/^#?([0-9a-f]{6})$/i.exec(e);if(!t)return null;const n=parseInt(t[1],16);return[n>>16,n>>8&255,255&n]}
const i=e=>`#${e.map(e=>Math.round(e).toString(16).padStart(2,"0")).join("").toUpperCase()}`,s=(e,t,n)=>e.map((e,r)=>e+(t[r]-e)*n);function l(e){const[t,n,r]=e.map(e=>{const t=e/255
;return t<=.04045?t/12.92:((t+.055)/1.055)**2.4});return.2126*t+.7152*n+.0722*r}function d(e,t){const[r,a]=[l(o(e)??n),l(o(t)??n)].sort((e,t)=>t-e);return(r+.05)/(a+.05)}},(e,t)=>{
Object.defineProperty(e,"__esModule",{value:!0}),e.SIMPLE_HISTORY_MAX_DAYS_BACK=void 0,e.getMergedPalette=function(e,t){return{...n.paletteById[e],...t}},e.judgesStartWeekFromStartDate=l,
e.resolveHabitStartLocalDate=u,e.resolveCurrentWeekTarget=c,e.resolveBoardMode=m,e.isSimpleBoard=f,e.resolveSimpleAnchor=g,e.buildDayLookup=p,e.isDayDoneOn=y,e.setDayDoneOn=h,e.simpleCellDate=_,
e.todayCell=function(e){if(!f(e))return{col:e.today.weekIndex,row:e.today.dayIndex};const t=g(e);for(let n=0;n<i;n+=1)for(let a=0;a<o;a+=1)if((0,r.simpleDateForCell)({anchor:t,col:n,row:a,
today:e.logicalToday})===e.logicalToday)return{col:n,row:a};return null},e.isCellBeforeHabitStart=b,e.buildBoardCells=function(e){if(f(e))return function(e){const t=s(),n=g(e),a=p(e)
;for(let s=0;s<i;s+=1)for(let i=0;i<o;i+=1){const o=(0,r.simpleDateForCell)({anchor:n,col:s,row:i,today:e.logicalToday});!o||o>e.logicalToday||(t[i][s]=a(o)?"done":"socket")}return t}(e)
;const t=s(),{today:n,weeklyTarget:a,days:c,weekTargets:m}=e,y=u(e),h=l(e);for(let r=0;r<i;r+=1){const o=r>n.weekIndex,i=r===n.weekIndex,s=o?7:i?n.dayIndex+1:0;let l=0,u=0;const f=Array.from({length:7
},()=>!1);for(let n=0;n<7;n+=1){if(n>=s)continue;t[n][r]=c[r][n]?"done":"socket";const a=e.dateGrid?.[r]?.[n];y&&a&&a<y||(u+=1,c[r][n]&&(l+=1,f[n]=!0))}if(u>0){const e=m?.[r]??a
;0===e?t[7][r]="socket":l>=e?t[7][r]="weekSuccess":o&&!d({fromStartDate:h,inEraDone:f,isPastWeek:o,resolvedWeeklyTarget:e,visibleInEraDays:u})?t[7][r]="weekFail":t[7][r]="socket"}}return t},
e.getTodayHighlight=function(e){return f(e)?(0,r.simpleCellForDate)({anchor:g(e),date:e.logicalToday,today:e.logicalToday})??{row:0,col:0}:{row:e.today.dayIndex,col:e.today.weekIndex}},
e.canToggleSimpleDay=T,e.toggleHistoryCell=function(e,t,n){if(f(e)){const r=_(e,t,n);return T(e,r)?h(e,r,!y(e,r)):e}if(t>6||n<e.today.weekIndex)return e
;if(n===e.today.weekIndex&&t>e.today.dayIndex)return e;if(b(e,t,n))return e;const r=e.days.map(e=>[...e]);return r[n][t]=!r[n][t],{...e,days:r}},e.toggleToday=function(e){
const{dayIndex:t,weekIndex:n}=e.today,r=e.days.map(e=>[...e]);return r[n][t]=!r[n][t],{...e,days:r}},e.targetStatusLabel=function(e){const t=e.days[e.today.weekIndex],n=u(e)
;return`${t.slice(0,e.today.dayIndex+1).filter((t,r)=>{if(!t)return!1;const a=e.dateGrid?.[e.today.weekIndex]?.[r];return!n||!a||a>=n}).length}/${c(e)} this week`};const n=t(5),r=t(6),a=t(7),o=8,i=21
;function s(){return Array.from({length:o},()=>Array.from({length:i},()=>"future"))}function l(e){return(e.recipeCaps??0)>=1}function d(e){
const{fromStartDate:t,inEraDone:n,isPastWeek:r,resolvedWeeklyTarget:a,visibleInEraDays:i}=e;if(!r||i>=7)return!1;if(t)return i<a;const s=o-1-a,l=n.findIndex(Boolean);return l<0||l>s}function u(e){
return"habitStartedOnLocal"in e&&e.habitStartedOnLocal?e.habitStartedOnLocal:"historyEraStartedAt"in e&&e.historyEraStartedAt?(0,
a.getLogicalToday)(e.timezone,e.resetTime,new Date(e.historyEraStartedAt)):null}function c(e){return e.weekTargets?.[e.today.weekIndex]||e.weeklyTarget}function m(e){
return"simple"===e.boardMode?"simple":"goal"}function f(e){return"simple"===m(e)}function g(e){return e.anchorDate||u(e)||e.logicalToday}function p(e){const t=new Map
;e.dateGrid?.forEach((n,r)=>n.forEach((n,a)=>{n&&t.set(n,Boolean(e.days[r]?.[a]))}));const n=e.dayLog??null;return e=>t.get(e)??n?.[e]??!1}function y(e,t){return p(e)(t)}function h(e,t,n){
for(let r=0;r<(e.dateGrid?.length??0);r+=1){const a=e.dateGrid?.[r]?.indexOf(t)??-1;if(a>=0){const t=e.days.map(e=>[...e]);return t[r][a]=n,{...e,days:t}}}return{...e,dayLog:{...e.dayLog??{},[t]:n}}}
function _(e,t,n){return(0,r.simpleDateForCell)({anchor:g(e),col:n,row:t,today:e.logicalToday})}function b(e,t,n){if(t>6||f(e))return!1;const r=u(e),a=e.dateGrid?.[n]?.[t];return Boolean(r&&a&&a<r)}
function T(t,n){return!(!n||n>t.logicalToday||n<g(t))&&(0,r.daysBetween)(n,t.logicalToday)<=e.SIMPLE_HISTORY_MAX_DAYS_BACK}e.SIMPLE_HISTORY_MAX_DAYS_BACK=167},(e,t)=>{
Object.defineProperty(e,"__esModule",{value:!0}),e.paletteById=e.boardPalettes=void 0,e.boardPalettes=[{id:"classic",name:"Classic",dayOn:"#FFFFFF",weekSuccess:"#4DFF00",weekFail:"#FF2D00",
socket:"#090909",socketEdge:"#121212",rewardPrimary:"#C7904A",rewardSecondary:"#F5F1E8"},{id:"amber",name:"Sky",dayOn:"#3FBCFF",weekSuccess:"#FFFFFF",weekFail:"#000000",socket:"#090C0F",
socketEdge:"#14191E",rewardPrimary:"#3FBCFF",rewardSecondary:"#EAF7FF"},{id:"ice",name:"Ice",dayOn:"#EAF9FF",weekSuccess:"#38D6FF",weekFail:"#8201D1",socket:"#090C0F",socketEdge:"#14191E",
rewardPrimary:"#A7D9E8",rewardSecondary:"#E8F7FD"},{id:"rose",name:"Geek",dayOn:"#7DFF00",weekSuccess:"#7DFF00",weekFail:"#FF0000",socket:"#080C08",socketEdge:"#111711",rewardPrimary:"#6AF05A",
rewardSecondary:"#D8FFC8"}],e.paletteById=Object.assign(Object.create(null),Object.fromEntries(e.boardPalettes.map(e=>[e.id,e])))},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),
e.GOAL_DAYS_PER_COLUMN=e.SIMPLE_BLOCK=e.BOARD_ROWS=e.BOARD_COLUMNS=void 0,e.isLocalDate=function(e){if("string"!=typeof e||!r.test(e))return!1;const t=a(e)
;return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===e},e.daysBetween=o,e.addLocalDays=i,e.simpleCellForDate=s,e.simpleDateForCell=function(t){const{col:n,row:r}=t
;if(!Number.isInteger(n)||!Number.isInteger(r)||n<0||n>=e.BOARD_COLUMNS||r<0||r>=e.SIMPLE_BLOCK)return null;const a=o(t.anchor,t.today);if(a<0)return null;const s=Math.floor(a/e.SIMPLE_BLOCK)-n
;return s<0?null:i(t.anchor,s*e.SIMPLE_BLOCK+r)},e.goalCellForDate=l,e.goalDateForCell=function(t){const{col:n,row:r}=t
;return!Number.isInteger(n)||!Number.isInteger(r)||n<0||n>=e.BOARD_COLUMNS||r<0||r>=e.GOAL_DAYS_PER_COLUMN?null:i(t.currentWeekStart,-n*e.GOAL_DAYS_PER_COLUMN+r)},e.simpleOldestDrawnDate=function(t){
const n=o(t.anchor,t.today);if(n<0)return null;const r=Math.max(0,Math.floor(n/e.SIMPLE_BLOCK)-(e.BOARD_COLUMNS-1));return i(t.anchor,r*e.SIMPLE_BLOCK)},e.weekStartOf=d,e.cellForDay=function(e){
return"simple"===e.mode?o(e.anchor,e.day)<0?null:s({anchor:e.anchor,date:e.day,today:e.today}):l({currentWeekStart:d(e.today,e.weekStart),date:e.day})},e.BOARD_COLUMNS=21,e.BOARD_ROWS=8,
e.SIMPLE_BLOCK=8,e.GOAL_DAYS_PER_COLUMN=7;const n=864e5,r=/^\d{4}-\d{2}-\d{2}$/;function a(e){return Date.UTC(Number(e.slice(0,4)),Number(e.slice(5,7))-1,Number(e.slice(8,10)))}function o(e,t){
return Math.round((a(t)-a(e))/n)}function i(e,t){return new Date(a(e)+t*n).toISOString().slice(0,10)}function s(t){const n=o(t.anchor,t.today),r=o(t.anchor,t.date);if(n<0||r<0)return null
;const a=Math.floor(n/e.SIMPLE_BLOCK)-Math.floor(r/e.SIMPLE_BLOCK);return a<0||a>=e.BOARD_COLUMNS?null:{col:a,row:r%e.SIMPLE_BLOCK}}function l(t){
const n=o(t.currentWeekStart,t.date),r=0-Math.floor(n/e.GOAL_DAYS_PER_COLUMN)||0,a=n-Math.floor(n/e.GOAL_DAYS_PER_COLUMN)*e.GOAL_DAYS_PER_COLUMN;return r<0||r>=e.BOARD_COLUMNS?null:{col:r,row:a}}
function d(e,t="monday"){return i(e,-(new Date(a(e)).getUTCDay()-("sunday"===t?0:1)+7)%7)}},(e,t)=>{function n(e){return new Date(`${e}T00:00:00.000Z`)}function r(e){return e.toISOString().slice(0,10)
}function a(e,t){const a=n(e);return a.setUTCDate(a.getUTCDate()+t),r(a)}Object.defineProperty(e,"__esModule",{value:!0}),e.normalizeWeekStart=i,e.getLogicalToday=s,e.startOfWeek=l,
e.buildRuntimeBoardProjection=function(e){const t=s(e.timezone,e.resetTime,e.now),r=l(t,i(e.weekStart)),a=(_=r,b=t,Math.round((n(b).getTime()-n(_).getTime())/864e5)),o=d(r),c=function(e){
if(!e||"number"!=typeof e.todayRow||e.todayRow<0||e.todayRow>6)return new Map;const t=function(e){if(!Array.isArray(e)||21!==e.length)return null
;const t=e.map(e=>Array.isArray(e)&&7===e.length?e.map(e=>Boolean(e)):null);return t.every(Boolean)?t:null}(e.boardDays);if(!t)return new Map;const n=d(e.currentWeekStart),r=new Map
;for(let e=0;e<n.length;e+=1)for(let a=0;a<n[e].length;a+=1){const o=n[e][a];r.set(o,t[e][a])}return r}(e.snapshot),m=function(e,t){const n=u(t);if(!n)return null;const r=d(e),a=new Map
;for(let e=0;e<r.length;e+=1){const t=r[e]?.[0];t&&a.set(t,n[e])}return a}(r,e.visibleWeekTargets),f=function(e){const t=e?u(e.weekTargets):null;if(!t||!e)return null
;const n=d(e.currentWeekStart),r=new Map;for(let e=0;e<n.length;e+=1){const a=n[e]?.[0];a&&r.set(a,t[e])}return r
}(e.snapshot),g=Math.max(1,Math.min(7,Math.round(e.fallbackWeeklyTarget))),p=o.map(e=>e.map(e=>c.get(e)??!1)),y=m?o.map((e,t)=>t>0&&0===f?.get(e[0]??"")?0:m.get(e[0]??"")??g):f?o.map((e,t)=>0===t?g:f.get(e[0]??"")??g):null,h=Boolean(e.snapshot)&&(e.snapshot.currentWeekStart!==r||e.snapshot.todayRow!==a)
;var _,b;return{currentWeekStart:r,dateGrid:o,days:p,isProjectedBeyondSnapshot:h,logicalToday:t,needsSnapshotRefresh:h,today:{dayIndex:a,weekIndex:0},weekTargets:y}},
e.formatWeekdayFromLocalDate=function(e,t="en-US"){return n(e).toLocaleDateString(t,{timeZone:"UTC",weekday:"long"})};const o=new Map;function i(e){return"sunday"===e?"sunday":"monday"}
function s(e,t,n=new Date){const r=function(e,t=new Date){const n=function(e){const t=e.match(/^UTC([+-])(\d{2}):(\d{2})$/);if(!t)return null;const[,n,r,a]=t,o=Number(r),i=Number(a)
;if(!Number.isFinite(o)||!Number.isFinite(i)||i%15!=0)return null;const s=60*o+i;if(s>840)return null;const l="+"===n?s:-1*s;return l<-720||l>840?null:l}(e);if(null!==n){
const e=new Date(t.getTime()+6e4*n);return{day:e.getUTCDate(),hour:e.getUTCHours(),minute:e.getUTCMinutes(),month:e.getUTCMonth()+1,year:e.getUTCFullYear()}}const r=function(e){const t=o.get(e)
;if(t)return t;const n=e=>new Intl.DateTimeFormat("en-CA",{...e?{timeZone:e}:{},year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});let r;try{r=n(e)}catch{
r=n()}return o.set(e,r),r}(e),a=Object.fromEntries(r.formatToParts(t).filter(e=>"literal"!==e.type).map(e=>[e.type,e.value]));return{day:Number(a.day),hour:Number(a.hour),minute:Number(a.minute),
month:Number(a.month),year:Number(a.year)}}(e,n);let i=`${r.year}-${String(r.month).padStart(2,"0")}-${String(r.day).padStart(2,"0")}`;const[s,l]=function(e,t="00:00"){return e?e.slice(0,5):t
}(t).split(":"),d=Number(s),u=Number(l);return(r.hour<d||r.hour===d&&r.minute<u)&&(i=a(i,-1)),i}function l(e,t){const a=n(e),o=a.getUTCDay(),s=function(e){return"monday"===i(e)?1:0}(t),l=(o-s+7)%7
;return a.setUTCDate(a.getUTCDate()-l),r(a)}function d(e){return Array.from({length:21},(t,n)=>{const r=a(e,-7*n);return Array.from({length:7},(e,t)=>a(r,t))})}function u(e){
if(!Array.isArray(e)||21!==e.length)return null;const t=e.map(e=>function(e){return null===e||0===e||"0"===e?0:function(e){const t="number"==typeof e?e:"string"==typeof e?Number(e):NaN
;return Number.isFinite(t)?Math.max(1,Math.min(7,Math.round(t))):null}(e)}(e));return t.every(e=>null!==e)?t:null}},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),
e.SIMPLE_RECENT_WINDOW_DAYS=void 0,e.simpleBoardStats=o,e.boardStatsForMode=function(e){return(0,r.isSimpleBoard)(e)?{mode:"simple",...o(e)}:{daysLogged:e.recordedDaysTotal,mode:"goal",thisWeek:i(e),
thisWeekTarget:(0,r.resolveCurrentWeekTarget)(e),weeksAtGoal:e.successfulWeeksTotal}};const n=t(6),r=t(4);e.SIMPLE_RECENT_WINDOW_DAYS=30;const a=256;function o(t){const o=(0,
r.buildDayLookup)(t),i=t.logicalToday,s=(0,r.resolveSimpleAnchor)(t),l=e=>e>=s&&e<=i;let d=0,u=o(i)?i:(0,n.addLocalDays)(i,-1);for(;d<a&&l(u)&&o(u);)d+=1,u=(0,n.addLocalDays)(u,-1)
;const c=Array.from({length:e.SIMPLE_RECENT_WINDOW_DAYS},(t,r)=>{const a=(0,n.addLocalDays)(i,r-(e.SIMPLE_RECENT_WINDOW_DAYS-1));return l(a)&&o(a)});let m=0;for(let e=0;e<a;e+=1){const t=(0,
n.addLocalDays)(i,-e);if(!l(t))break;o(t)&&(m+=1)}return{daysLogged:Math.max(m,t.recordedDaysTotal??0),last30:c.filter(Boolean).length,last30Days:c,streak:d}}function i(e){const t=(0,
r.resolveHabitStartLocalDate)(e),n=e.today.weekIndex;return(e.days[n]??[]).slice(0,e.today.dayIndex+1).filter((r,a)=>{const o=e.dateGrid?.[n]?.[a];return r&&(!t||!o||o>=t)}).length}},(e,t)=>{
function n(e){const t=[e.lastSeenAt,e.lastSyncAt,e.lastSnapshotAt].map(e=>e?new Date(e).getTime():0).filter(e=>Number.isFinite(e)&&e>0);return t.length>0?Math.max(...t):null}
Object.defineProperty(e,"__esModule",{value:!0}),e.DEVICE_OFFLINE_CONFIRMATION_MS=e.DEVICE_ONLINE_STALE_MS=e.DEVICE_CONNECTION_JITTER_MS=e.DEVICE_HEARTBEAT_INTERVAL_MS=void 0,
e.newestActivityTimestamp=function(...e){let t=null,n=0;for(const r of e){if(!r)continue;const e=new Date(r).getTime();!Number.isFinite(e)||e<=n||(n=e,t=r)}return t},e.latestConnectionActivityAt=n,
e.connectionGraceState=function(t,r){if("active"!==(t.accountRemovalState??"active"))return"offline";if(t.inApp)return"online";const a=n(t);if(!a)return"offline"
;const o=r?.onlineStaleMs??e.DEVICE_ONLINE_STALE_MS,i=r?.offlineConfirmationMs??e.DEVICE_OFFLINE_CONFIRMATION_MS,s=Date.now()-a;return s<o?"online":s<i?"checking":"offline"},
e.DEVICE_HEARTBEAT_INTERVAL_MS=6e4,e.DEVICE_CONNECTION_JITTER_MS=15e3,e.DEVICE_ONLINE_STALE_MS=e.DEVICE_HEARTBEAT_INTERVAL_MS+1e4,
e.DEVICE_OFFLINE_CONFIRMATION_MS=e.DEVICE_HEARTBEAT_INTERVAL_MS+e.DEVICE_CONNECTION_JITTER_MS},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),e.getPaletteLabel=s,e.hexToRgb=function(e){
const t=d(e);return t||{blue:0,green:0,red:0}},e.normalizeHexColor=u,e.deriveBoardSocketColor=c,e.sanitizeCustomPalette=m,e.createSettingsDraftFromDevice=function(e,t=e.dailyMinimum){return{
autoBrightness:e.autoBrightness,boardMode:(0,r.resolveBoardMode)(e),brightness:e.brightness,customPalette:m(e.customPalette),habitName:e.name,minimumGoal:t,
paletteId:n.paletteById[e.paletteId]?e.paletteId:"classic",resetTime:e.resetTime,timezone:e.timezone,weeklyTarget:(0,r.resolveCurrentWeekTarget)(e)}},e.normalizeDraft=f,
e.validateSettingsDraft=function(e){const t={};if(e.habitName.trim()||(t.habitName="Enter a habit name."),
e.minimumGoal.length>o.MINIMUM_GOAL_MAX_LENGTH&&(t.minimumGoal=`Use up to ${o.MINIMUM_GOAL_MAX_LENGTH} characters for the daily minimum.`),"unknown"===(0,
a.getDeviceTimezoneStatus)(e.timezone).kind&&(t.timezone="Choose a supported regional timezone or a fixed UTC offset."),/^\d{2}:\d{2}$/.test(e.resetTime)){const[n,r]=e.resetTime.split(":").map(Number)
;(n<0||n>23||r<0||r>59)&&(t.resetTime="Use 24-hour format like 00:00.")}else t.resetTime="Use 24-hour format like 00:00."
;return(!Number.isFinite(e.brightness)||e.brightness<0||e.brightness>100)&&(t.brightness="Choose a brightness between 0 and 100."),{...t,isValid:0===Object.keys(t).length}},e.areCustomPalettesEqual=g,
e.areSettingsDraftsEqual=function(e,t){return e.autoBrightness===t.autoBrightness&&(e.boardMode??"goal")===(t.boardMode??"goal")&&e.brightness===t.brightness&&e.habitName===t.habitName&&(0,
o.normalizeMinimumGoalForSave)(e.minimumGoal)===(0,
o.normalizeMinimumGoalForSave)(t.minimumGoal)&&e.paletteId===t.paletteId&&e.resetTime===t.resetTime&&e.timezone===t.timezone&&e.weeklyTarget===t.weeklyTarget&&g(e.customPalette,t.customPalette)},
e.buildSettingsPatchFromDraft=p,e.buildSettingsSave=function(e,t){const n=(0,o.normalizeHabitNameForSave)(t.habitName),r=(0,
o.normalizeMinimumGoalForSave)(t.minimumGoal),a=p(e,t),i=(e.boardMode??"goal")!==(t.boardMode??"goal"),s=e.weeklyTarget!==t.weeklyTarget&&("simple"!==t.boardMode||i),l=(0,
o.normalizeMinimumGoalForSave)(e.minimumGoal)!==r,d=!!a||i||s||(0,o.normalizeHabitNameForSave)(e.habitName)!==n;return d||l?{needsBoard:d,values:{boardMode:t.boardMode,dailyMinimum:r,habitName:n,
settingsPatch:a,weeklyTarget:t.weeklyTarget}}:null},e.buildDraftSummary=function(e,t){const n=(0,r.getMergedPalette)(e.paletteId,e.customPalette),i=e.habitName.trim()||"Untitled",l=(0,
o.normalizeMinimumGoalForSave)(e.minimumGoal),d="simple"===e.boardMode?"No goal":1===e.weeklyTarget?"1 day each week":`${e.weeklyTarget} days each week`,u=(0,a.getDeviceTimezoneStatus)(e.timezone)
;return{appearance:{brightness:e.autoBrightness?"Auto brightness":`Brightness ${e.brightness}%`,colors:[n.dayOn,n.weekSuccess,n.weekFail],paletteLabel:s(e.paletteId,t)},
habit:l?`${i} · ${l}`:"simple"===e.boardMode?i:`${i} · ${e.weeklyTarget} days`,routine:[i,d,l].filter(Boolean).join(" · "),time:`${u.label} · ${e.resetTime}`}},e.getDraftPalette=y,
e.buildResolvedPaletteCustom=h,e.getEditablePaletteRoleColor=_,e.setEditablePaletteRoleColor=b,e.resetEditablePaletteRoleToPreset=function(e,t){return b(e,t,_({...e,customPalette:{}},t))},
e.resetPaletteToPreset=function(e){return{...f(e),customPalette:h(e.paletteId)}},e.rgbToHex=T,e.hexToHsv=function(e){const t=d(e);if(!t)return{h:0,s:0,v:1}
;const n=t.red/255,r=t.green/255,a=t.blue/255,o=Math.max(n,r,a),i=o-Math.min(n,r,a);let s=0;return 0!==i&&(s=o===n?(r-a)/i%6*60:o===r?60*((a-n)/i+2):60*((n-r)/i+4)),s<0&&(s+=360),{h:s,s:0===o?0:i/o,
v:o}},e.hsvToHex=function(e,t,n){const r=n*t,a=(e%360+360)%360/60,o=r*(1-Math.abs(a%2-1));let i=0,s=0,l=0;a>=0&&a<1?(i=r,s=o):a<2?(i=o,s=r):a<3?(s=r,l=o):a<4?(s=o,l=r):a<5?(i=o,l=r):(i=r,l=o)
;const d=n-r;return T(255*(i+d),255*(s+d),255*(l+d))};const n=t(5),r=t(4),a=t(11),o=t(12),i=["dayOn","socket","socketEdge","weekFail","weekSuccess"];function s(e,t){
const r=t?.replace(/\s+/g," ").trim();return r||(n.paletteById[e]?.name??"Classic")}function l(e){return function(e){return Math.max(0,Math.min(255,Math.round(e)))
}(e).toString(16).padStart(2,"0").toUpperCase()}function d(e){const t=e.replace("#","").trim();return/^[0-9A-Fa-f]{6}$/.test(t)?{blue:Number.parseInt(t.slice(4,6),16),
green:Number.parseInt(t.slice(2,4),16),red:Number.parseInt(t.slice(0,2),16)}:null}function u(e){const t=d(e);return t?`#${l(t.red)}${l(t.green)}${l(t.blue)}`:null}function c(e){const t=d(e)
;return t?`#${l(.62*t.red)}${l(.62*t.green)}${l(.62*t.blue)}`:"#090909"}function m(e){const t={};if(!e)return t;for(const n of i){const r=e[n];if("string"!=typeof r)continue;const a=u(r);a&&(t[n]=a)}
return t}function f(e){return{...e,boardMode:"simple"===e.boardMode?"simple":"goal",brightness:Math.max(0,Math.min(100,Math.round(e.brightness))),customPalette:m(e.customPalette),
habitName:e.habitName,minimumGoal:e.minimumGoal,paletteId:n.paletteById[e.paletteId]?e.paletteId:"classic",resetTime:e.resetTime,timezone:e.timezone,
weeklyTarget:Math.max(1,Math.min(7,Math.round(e.weeklyTarget)))}}function g(e,t){const n=m(e),r=m(t);return i.every(e=>n[e]===r[e])}function p(e,t){const n={}
;return t.timezone.trim()!==e.timezone.trim()&&(n.timezone=t.timezone.trim()),t.resetTime!==e.resetTime&&(n.day_reset_time=`${t.resetTime}:00`),
t.paletteId!==e.paletteId&&(n.palette_preset=t.paletteId),t.paletteId===e.paletteId&&g(e.customPalette,t.customPalette)||(n.palette_custom=h(t.paletteId,t.customPalette),
void 0===n.palette_preset&&(n.palette_preset=t.paletteId)),t.autoBrightness!==e.autoBrightness&&(n.ambient_auto=t.autoBrightness),t.brightness!==e.brightness&&(n.brightness=t.brightness),
Object.keys(n).length>0?n:null}function y(e){return(0,r.getMergedPalette)(e.paletteId,e.customPalette)}function h(e,t){const n=(0,r.getMergedPalette)(e,t);return m({dayOn:n.dayOn,socket:n.socket,
socketEdge:n.socketEdge,weekFail:n.weekFail,weekSuccess:n.weekSuccess})}function _(e,t){const n=y(e);switch(t){case"off":return n.socketEdge;case"on":return n.dayOn;case"weekSuccess":
return n.weekSuccess;case"weekFail":return n.weekFail}}function b(e,t,r){const a=u(r);if(!a)return e;const o=f(e),i=n.paletteById[o.paletteId]??n.paletteById.classic,s=m(o.customPalette)
;if("off"===t){const e=c(a);a===i.socketEdge?delete s.socketEdge:s.socketEdge=a,e===i.socket?delete s.socket:s.socket=e}return"on"===t&&(a===i.dayOn?delete s.dayOn:s.dayOn=a),
"weekSuccess"===t&&(a===i.weekSuccess?delete s.weekSuccess:s.weekSuccess=a),"weekFail"===t&&(a===i.weekFail?delete s.weekFail:s.weekFail=a),{...o,customPalette:s}}function T(e,t,n){
return`#${l(e)}${l(t)}${l(n)}`}},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),e.readCurrentPhoneTimezone=function(e="UTC"){try{return Intl.DateTimeFormat().resolvedOptions().timeZone||e
}catch{return e}},e.formatUtcOffset=u,e.formatFixedOffsetTimezone=c,e.parseFixedOffsetTimezone=m,e.isSupportedRegionalDeviceTimezone=function(e){return i.has(l(e))},e.isValidIanaTimezone=f,
e.getSupportedRegionalTimezones=function(){return o},e.getSupportedFixedOffsetTimezones=function(){return s},e.getCurrentUtcOffsetMinutesForIana=g,e.getDeviceTimezoneDateParts=p,
e.deviceClock=function(e){let t={at:Number.NaN,hour:0,minute:0};return n=>{const r=Math.floor(n/6e4);return t.at!==r&&(t={at:r,...y(e,new Date(n))}),{hour:t.hour,minute:t.minute}}},e.placeOfZone=h,
e.getDeviceTimezoneStatus=function(e,{date:t=new Date,knows:n}={}){const r=l(e);if(!r)return{code:"",kind:"unknown",label:"Timezone needed",supportedInBeta:!1,value:r,
warning:"Choose a supported regional timezone or a fixed UTC offset."};const a=i.get(r);if(a)return{code:a.code,kind:"regional",label:a.label,supportedInBeta:!0,value:r,warning:null};const o=m(r)
;return o?{code:o.canonicalValue,kind:"fixed-offset",label:o.label,supportedInBeta:!0,value:o.canonicalValue,
warning:"Fixed UTC offsets stay on the same offset year-round and do not auto-adjust for daylight saving time."}:"Etc/UTC"===r?{code:"UTC",kind:"regional",label:"UTC",supportedInBeta:!0,value:"UTC",
warning:null}:n?.(r)?{code:r,kind:"regional",label:h(r),supportedInBeta:!0,value:r,warning:null}:f(r)?{code:r,kind:"unsupported-iana",label:r,supportedInBeta:!1,value:r,
warning:`The board can't follow ${r} yet. Choose a listed zone, or ${u(g(r,t))} for today's time difference without daylight saving.`}:{code:r,kind:"unknown",label:r,supportedInBeta:!1,value:r,
warning:"This timezone value is not recognized. Choose a supported regional timezone or a fixed UTC offset."}},e.resolvePhoneTimezoneForDevice=function(e,t=new Date,n){
const r=l(e),a="Europe/Kiev"===r?"Europe/Kyiv":r,o=i.get(a);if(o)return{kind:"regional",label:o.label,note:`Phone default: ${o.label} · ${o.code}`,phoneTimezone:a,resolvedValue:o.value,usesFallback:!1
};if("Etc/UTC"===a)return{kind:"regional",label:"UTC",note:"Phone default: UTC",phoneTimezone:a,resolvedValue:"UTC",usesFallback:!1};if(n?.(a))return{kind:"regional",label:h(a),
note:`Phone default: ${h(a)}`,phoneTimezone:a,resolvedValue:a,usesFallback:!1};if(f(a)){const e=g(a,t),n=u(e);return{kind:"fixed-offset",label:n,
note:`Phone default: ${n}. ${a} isn't in the list yet.`,phoneTimezone:a,resolvedValue:c(e),usesFallback:!0}}return{kind:"regional",label:"UTC",note:"Phone timezone unavailable. Starting in UTC.",
phoneTimezone:a,resolvedValue:"UTC",usesFallback:!0}};const n=840,r=-720,a=15,o=[{code:"UTC",group:"UTC",kind:"regional",label:"UTC",searchLabel:"utc coordinated universal time etc utc",usesDst:!1,
value:"UTC"},{code:"America/Los_Angeles",group:"United States",kind:"regional",label:"Pacific Time",searchLabel:"pacific los angeles west coast pst pdt america/los_angeles",usesDst:!0,
value:"America/Los_Angeles"},{code:"America/Denver",group:"United States",kind:"regional",label:"Mountain Time",searchLabel:"mountain denver mst mdt america/denver",usesDst:!0,value:"America/Denver"
},{code:"America/Phoenix",group:"United States",kind:"regional",label:"Arizona",searchLabel:"arizona phoenix mst america/phoenix",usesDst:!1,value:"America/Phoenix"},{code:"America/Chicago",
group:"United States",kind:"regional",label:"Central Time",searchLabel:"central chicago cst cdt america/chicago",usesDst:!0,value:"America/Chicago"},{code:"America/New_York",group:"United States",
kind:"regional",label:"Eastern Time",searchLabel:"eastern new york est edt america/new_york",usesDst:!0,value:"America/New_York"},{code:"America/Anchorage",group:"United States",kind:"regional",
label:"Alaska Time",searchLabel:"alaska anchorage akst akdt america/anchorage",usesDst:!0,value:"America/Anchorage"},{code:"Pacific/Honolulu",group:"United States",kind:"regional",label:"Hawaii",
searchLabel:"hawaii honolulu hst pacific/honolulu",usesDst:!1,value:"Pacific/Honolulu"},{code:"Europe/Warsaw",group:"Europe",kind:"regional",label:"Warsaw",
searchLabel:"warsaw poland cet cest europe/warsaw",usesDst:!0,value:"Europe/Warsaw"},{code:"Europe/Kyiv",group:"Europe",kind:"regional",label:"Kyiv",searchLabel:"kyiv ukraine eet eest europe/kyiv",
usesDst:!0,value:"Europe/Kyiv"}],i=new Map(o.map(e=>[e.value,e])),s=Array.from({length:(n-r)/a+1},(e,t)=>r+t*a).map(e=>{const t=u(e);return{code:t,kind:"fixed-offset",label:t,
searchLabel:`${t.toLowerCase()} fixed offset utc ${e>=0?"plus":"minus"} ${Math.abs(e)}`,value:c(e)}});function l(e){return e?.trim()??""}function d(e,t){const n=new Intl.DateTimeFormat("en-CA",{
timeZone:e,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"
}),r=Object.fromEntries(n.formatToParts(t).filter(e=>"literal"!==e.type).map(e=>[e.type,e.value]));return{day:Number(r.day),hour:Number(r.hour),minute:Number(r.minute),month:Number(r.month),
second:Number(r.second),year:Number(r.year)}}function u(e){const t=Math.abs(e),n=Math.floor(t/60),r=t%60;return`UTC${e>=0?"+":"-"}${String(n).padStart(2,"0")}:${String(r).padStart(2,"0")}`}
function c(e){return u(e)}function m(e){const t=l(e).match(/^UTC([+-])(\d{2}):(\d{2})$/);if(!t)return null;const[,o,i,s]=t,d=Number(i),m=Number(s)
;if(!Number.isFinite(d)||!Number.isFinite(m)||m%a!==0)return null;const f=60*d+m;if(f>n)return null;const g="+"===o?f:-1*f;return g<r||g>n?null:{canonicalValue:c(g),label:u(g),offsetMinutes:g}}
function f(e){const t=l(e);if(!t||m(t))return!1;try{return new Intl.DateTimeFormat("en-CA",{timeZone:t}).format(new Date),!0}catch{return!1}}function g(e,t=new Date){
const n=d(e,t),r=Date.UTC(n.year,n.month-1,n.day,n.hour,n.minute,n.second);return Math.round((r-t.getTime())/6e4)}function p(e,t=new Date){const n=m(e);if(n){
const e=new Date(t.getTime()+6e4*n.offsetMinutes);return{day:e.getUTCDate(),hour:e.getUTCHours(),minute:e.getUTCMinutes(),month:e.getUTCMonth()+1,year:e.getUTCFullYear()}}const r=d(e,t);return{
day:r.day,hour:r.hour,minute:r.minute,month:r.month,year:r.year}}function y(e,t){try{const{hour:n,minute:r}=p(e,t);return{hour:n,minute:r}}catch{return{hour:t.getHours(),minute:t.getMinutes()}}}
function h(e){return e.slice(e.lastIndexOf("/")+1).replace(/_/g," ")}},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),
e.MINIMUM_GOAL_MAX_LENGTH=e.HABIT_NAME_MAX_LENGTH=e.DEFAULT_WEEKLY_TARGET=e.DEFAULT_HABIT_NAME=void 0,e.resolveHabitNameDraft=a,e.normalizeHabitNameForSave=function(t){
return r(t)||e.DEFAULT_HABIT_NAME},e.normalizeMinimumGoalForSave=o,e.homeHabitNameLabel=function(e){return a(e)},e.homeMinimumGoalLabel=function(e){return o(e)},e.DEFAULT_HABIT_NAME="Main habit",
e.DEFAULT_WEEKLY_TARGET=3,e.HABIT_NAME_MAX_LENGTH=40,e.MINIMUM_GOAL_MAX_LENGTH=64;const n=new Set(["","addone","addone-v1","add1"]);function r(e){return(e??"").replace(/\s+/g," ").trim()}
function a(t){const a=r(t);return!a||n.has(a.toLowerCase())?e.DEFAULT_HABIT_NAME:a}function o(e){return r(e)}},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),
e.isBoardOffline=e.NUDGE_NOTES=e.nudgeLook=e.arrivesBy=e.isOnItsWay=e.sentNudge=e.sentToday=e.openNudge=e.lightsOnBoard=e.isHidden=e.nudgesOnBoard=e.firstName=e.showsNudge=e.readNudgeHistory=e.NO_NUDGES=e.NUDGE_LINES=e.NUDGE_COLOR=e.NUDGE_MAX=void 0,
e.readNudges=function(e){const t="object"==typeof e&&null!==e?e:{};return{allowed:!1!==t.allowed,available:!0===t.available,...Array.isArray(t.blinks)?{blinks:a(t.blinks).map(e=>({
boardId:o(e.board_id)??"",colors:Array.isArray(e.colors)?e.colors.slice(0,4).map((t,r)=>(0,n.readFriendColor)(t,Array.isArray(e.tints)?e.tints[r]:null)):[],
...Number.isFinite(Date.parse(o(e.until)??""))?{until:Date.parse(o(e.until)??"")}:null}))}:null,..."boolean"==typeof t.hides_words?{hidesWords:t.hides_words}:null,..."boolean"==typeof t.mine?{
mine:t.mine}:null,...Array.isArray(t.offline)?{offline:t.offline.filter(e=>"string"==typeof e)}:null,open:a(t.open).map(e=>({...i(e),name:o(e.name)??"Someone"})),received:a(t.received).map(s),
sent:a(t.sent).map(e=>({...i(e),...Number.isFinite(Date.parse(o(e.at)??""))?{at:Date.parse(o(e.at)??"")}:null,state:r.find(t=>t===e.state)??"sent"}))}},e.cleanNudge=l,e.nudgeProblem=function(t){
return[...l(t)].length>e.NUDGE_MAX?`At most ${e.NUDGE_MAX} characters.`:null},e.decidesWeek=d,e.weekLine=function(e,{done:t,goal:n,todayRow:r}){const a=7-r;return n<=0?`${e}: not done today`:d({
done:t,goal:n,isDoneToday:!1,todayRow:r})?`${e}: ${1===a?"today decides the week":`the week needs all ${a} days left`}`:`${e}: ${t} of ${n} days this week`},e.nudgeTold=function(e){
if(!e)return"Do yours first";const t=e.at?new Date(e.at).toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit"}):null;return`Nudged${t?` at ${t}`:""} · Again tomorrow`},e.blinksOnBoard=m,
e.lightOnBoard=function(t,n,r,a,o=Date.now()){if(r)return null;const i=m(t,n,r,o),s=(0,e.sentNudge)(t,n);return void 0!==s?.at&&("sent"===s.state||"waiting"===s.state)&&i.length<=1?{colors:[a],
is:"waits"}:i.length?{colors:i,is:"blinks"}:"seen"===s?.state?{colors:[a],is:"stopped"}:null};const n=t(1);e.NUDGE_MAX=80,e.NUDGE_COLOR="#FF3296",
e.NUDGE_LINES=["I did mine. Your turn!","I believe in you.","Five minutes still count.","Don’t make me come over."],e.NO_NUDGES={allowed:!0,available:!1,open:[],received:[],sent:[]}
;const r=["lit","seen","sent","waiting"],a=e=>Array.isArray(e)?e.filter(e=>"object"==typeof e&&null!==e):[],o=e=>"string"==typeof e?e:null,i=e=>({boardId:o(e.board_id)??"",day:o(e.day)??"",
userId:o(e.user_id)??""}),s=e=>({...i(e),avatarUrl:o(e.avatar_url),color:(0,n.readFriendColor)(e.color,e.tint),dark:!0===e.dark,handle:o(e.handle),id:o(e.id)??"",message:o(e.message)??"",
name:o(e.name)??"Someone",...!0===e.rude?{rude:!0}:null});function l(e){
const t=e.replace(/\s+/g," ").replace(/[\u0001-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0]/g,"").replace(/(^|[\p{L}\p{N}\p{P}\s])\u200D+/gu,"$1").trim()
;return/^[\s\u200D\uFE00-\uFE0F]*$/.test(t)?"":t}function d({done:e,goal:t,isDoneToday:n,todayRow:r}){return t>0&&!n&&r>=2&&e<t&&t-e===7-r}e.readNudgeHistory=e=>a(e).map(e=>({...s(e),at:o(e.at)??""
})),e.showsNudge=(t,n)=>void 0!==(0,e.openNudge)(t,n)||(0,e.sentToday)(t,n),e.firstName=e=>e.trim().split(/\s+/)[0]||e,e.nudgesOnBoard=(e,t)=>t?e.received.filter(e=>e.boardId===t):[],
e.isHidden=(e,t)=>!0===e.hidesWords&&!0===t.rude,e.lightsOnBoard=(t,n)=>(0,e.nudgesOnBoard)(t,n).filter(e=>!e.dark).reverse(),e.openNudge=(e,t)=>e.available?e.open.find(e=>e.boardId===t):void 0,
e.sentToday=(t,n)=>void 0!==(0,e.sentNudge)(t,n),e.sentNudge=(e,t)=>e.available?e.sent.find(e=>e.boardId===t):void 0,
e.isOnItsWay=({at:e,state:t},n=Date.now())=>"sent"===t&&void 0!==e&&Math.abs(n-e)<9e4,e.arrivesBy=(t,n=Date.now())=>void 0!==t.at&&(0,e.isOnItsWay)(t,n)?t.at+9e4:null,
e.nudgeLook=(t,n,r=Date.now())=>t?(0,e.isOnItsWay)(t,r)?"going":t.state:n?"ready":"first",e.NUDGE_NOTES={first:null,going:"Nudge on its way",lit:"Nudge blinking",ready:null,seen:"Nudge seen",
sent:"Nudged",waiting:"Nudge waiting"},e.isBoardOffline=(t,n)=>Boolean(n)&&(!0===t.offline?.includes(n??"")||"waiting"===(0,e.sentNudge)(t,n)?.state);const u=[],c=[e.NUDGE_COLOR]
;function m(t,n,r,a=Date.now()){return t.available&&!r&&n?t.blinks?t.blinks.find(e=>e.boardId===n&&a<(e.until??1/0))?.colors??u:(0,e.sentToday)(t,n)?c:u:u}},(e,t)=>{
Object.defineProperty(e,"__esModule",{value:!0}),e.createDeviceMappingCache=function(){return{ownedHistoryMetricsByBoundaryKey:{},runtimeSnapshotByBoundaryKey:{},sharedHistoryMetricsByBoundaryKey:{}}
},e.rememberHistoryMetrics=function(e,t,n,r){const a=c(t),o=n.reduce((e,t)=>(e[t.id]=t,e),{}),i={...e[a]};for(const e of r){const t=o[e.device_id];t&&(i[p(t,e).cacheKey]=e)}return{...e,[a]:i}},
e.recallHistoryMetrics=function(e,t,n){const r=e[c(t)],a=n.flatMap(e=>{const t=r[p(e).cacheKey];return t?[t]:[]});return{isComplete:a.length===n.length,rows:a}},e.mapOwnedDevices=function(e){
const{cache:t,claimedSessions:n,currentUserName:r,memberships:a,metrics:i,snapshots:s}=e,l={...t.runtimeSnapshotByBoundaryKey},d=new Map
;for(const e of n)"string"==typeof e.device_id&&0!==e.device_id.length&&(d.has(e.device_id)||d.set(e.device_id,e));const u=new Set(Array.from(d.entries()).filter(([,e])=>(0,
o.claimedSessionShouldHideDevice)({finalizedAt:e.finalized_at??null,flowKind:(0,o.normalizeDeviceOnboardingFlowKind)(e.flow_kind)})).map(([e])=>e)),c=i.reduce((e,t)=>(e[t.device_id]=t,
e),{}),m=a.flatMap(e=>{const n=e.device;if(!n)return[];const a=c[e.device_id]??t.ownedHistoryMetricsByBoundaryKey[p(n).cacheKey]??null;return[A({currentUserName:r,device:n,metrics:a,membership:e,
snapshot:I(l,n,s,a)})]});return{cache:{...t,runtimeSnapshotByBoundaryKey:l},devices:m.map(e=>({...e,pendingOnboardingFinalization:u.has(e.id),
pendingOnboardingSessionId:u.has(e.id)?d.get(e.id)?.id??null:null}))}},e.mapSharedBoards=function(e){const{cache:t,memberships:n,metrics:a,owners:o,snapshots:i}=e,s={...t.runtimeSnapshotByBoundaryKey
},l=o.reduce((e,t)=>(e[t.device_id]={avatarUrl:t.owner_avatar_url??null,name:t.owner_display_name??"AddOne User",userId:t.owner_user_id??null},e),{}),d=a.reduce((e,t)=>(e[t.device_id]=t,e),{});return{
boards:n.flatMap(e=>{const a=e.device;if(!a)return[];const o=d[a.id]??t.sharedHistoryMetricsByBoundaryKey[p(a).cacheKey]??null,u=n.find(e=>e.device_id===a.id);return[{...E({
celebrationDwellSeconds:u?.celebration_dwell_seconds??r.DEFAULT_CELEBRATION_DWELL_SECONDS,celebrationEnabled:u?.celebration_enabled??!0,
celebrationTransition:u?.celebration_transition??r.DEFAULT_CELEBRATION_TRANSITION,celebrationTransitionSpeed:u?.celebration_transition_speed??r.DEFAULT_CELEBRATION_TRANSITION_SPEED,device:a,metrics:o,
ownerAvatarUrl:l[a.id]?.avatarUrl??null,ownerName:l[a.id]?.name??"AddOne User",viewerMembershipId:u?.id??a.id,snapshot:I(s,a,i,o)}),ownerUserId:l[a.id]?.userId??null,boardId:a.board_id??null}]}),
cache:{...t,runtimeSnapshotByBoundaryKey:s}}};const n=t(5),r=t(15),a=t(9),o=t(16),i=t(17),s=t(18),l=t(19),d=t(20),u=t(7);function c(e){
return"owned"===e?"ownedHistoryMetricsByBoundaryKey":"sharedHistoryMetricsByBoundaryKey"}function m(e,t="00:00"){return e?e.slice(0,5):t}function f(e){const t=function(e){
const[t,n]=m(e).split(":"),r=Number(t),a=Number(n);if(!Number.isFinite(r)||!Number.isFinite(a))return e;if(0===r&&0===a)return"midnight";const o=r>=12?"PM":"AM"
;return`${r%12||12}:${String(a).padStart(2,"0")} ${o}`}(e);return"midnight"===t?"Resets at midnight":`Resets at ${t}`}function g(e,t){
return t?.history_era_started_at??e.board?.history_era_started_at??null}function p(e,t){return(0,i.resolveDeviceTruthBoundary)({boardId:e.board_id??null,deviceId:e.id,historyEraStartedAt:g(e,t),
lastFactoryResetAt:e.last_factory_reset_at??null})}function y(e){return(0,a.connectionGraceState)({accountRemovalState:b(e.account_removal_state),inApp:e.in_app,lastSeenAt:e.last_seen_at??null,
lastSnapshotAt:e.last_snapshot_at??null,lastSyncAt:e.last_sync_at??null})}function h(e){return"offline"!==y(e)}function _(e){return"needs_recovery"===e||"recovering"===e?e:"ready"}function b(e){
return"pending_device_reset"===e||"removed"===e?e:"active"}function T(e,t){const n=y(t);if("pending_device_reset"===b(e.account_removal_state))return"offline"===n?"offline":"syncing"
;const r=_(e.recovery_state);return"needs_recovery"===r?"offline"===n?"offline":"syncing":"recovering"===r?"syncing":"online"===n?"online":"checking"===n?"syncing":"offline"}function S(e){
return n.paletteById[e.palette_preset]?e.palette_preset:"classic"}function w(e){const{device:t,metrics:n,snapshot:r}=e,o=(0,
u.normalizeWeekStart)(t.week_start),s=Number(n?.current_weekly_target??t.weekly_target),l=function(e,t){return{account_removal_state:e.account_removal_state??null,in_app:!0===e.in_app,
last_seen_at:e.last_seen_at??null,last_snapshot_at:(0,a.newestActivityTimestamp)(e.last_snapshot_at??null,(0,i.runtimeSnapshotActivityAt)({createdAt:t?.created_at??null,
generatedAt:t?.generated_at??null})),last_sync_at:e.last_sync_at??null}}(t,r),c=(0,u.buildRuntimeBoardProjection)({fallbackWeeklyTarget:s,resetTime:t.day_reset_time,snapshot:r?{boardDays:r.board_days,
currentWeekStart:r.current_week_start,todayRow:r.today_row,weekTargets:r.week_targets}:null,visibleWeekTargets:n?.visible_week_targets??null,timezone:t.timezone,weekStart:o}),m=(0,
d.readSnapshotBoardMode)({dayLog:r?.day_log??null,settings:r?.settings??null
}),f=Number(t.recipe_engine??0),g=Boolean(r?.settings&&"object"==typeof r.settings&&!Array.isArray(r.settings)&&null!=r.settings.recipe)?m.mode:(0,d.modeForRecipeId)(t.recipe_id)??m.mode;return{
boardModeFields:{animationCaps:(0,d.readCaps)(r?.settings?.animation_caps),anchorDate:m.anchorDate,boardMode:g,dayLog:m.dayLog,knowsTimeZones:!0===t.in_app||Boolean(r?.settings?.tz_table),
recipeCaps:Math.max(m.recipeCaps,Number.isFinite(f)?Math.floor(f):0)},currentWeekTarget:s,customPalette:(p=t.palette_custom,
!p||"object"!=typeof p||Array.isArray(p)?{}:Object.fromEntries(Object.entries(p).filter(([,e])=>"string"==typeof e&&/^#[0-9a-fA-F]{3,8}$/.test(e)))),habitName:n?.current_habit_name?.trim()||t.name,
habitStartedOnLocal:n?.current_habit_started_on_local??null,lastSnapshotAt:l.last_snapshot_at??null,connectionEvidence:l,normalizedWeekStart:o,paletteId:S(t),projection:c,
recordedDaysTotal:Number(n?.recorded_days_total??0),successfulWeeksTotal:Number(n?.successful_weeks_total??0),syncState:T(t,l)};var p}function A(e){
const{currentUserName:t,device:n,membership:r,metrics:a,snapshot:o}=e,u=Number(n.weekly_target),c=g(n,a),p=w({device:n,metrics:a,snapshot:o}),{projection:y}=p,T=o?.settings;return{
accountRemovalDeadlineAt:n.account_removal_deadline_at??null,accountRemovalMode:n.account_removal_mode??null,accountRemovalRequestedAt:n.account_removal_requested_at??null,
accountRemovalState:b(n.account_removal_state),art:(0,s.readBoardArt)(T?.art),artCaps:(0,d.readCaps)(T?.art_caps),nudgeStopped:!0===T?.nudge_stopped&&"string"==typeof T.nudge_id?T.nudge_id:null,
nudgeBlinks:(0,l.readNudgeBlinks)(T?.nudge,Date.now()),boardId:n.board_id??null,dailyMinimum:a?.current_daily_minimum??"",id:n.id,isLive:h(p.connectionEvidence),lastSnapshotAt:p.lastSnapshotAt,
lastReportAt:o?(0,i.runtimeSnapshotActivityAt)({createdAt:o.created_at,generatedAt:o.generated_at}):null,lastSeenAt:n.last_seen_at,lastSyncAt:n.last_sync_at,habitStartedOnLocal:p.habitStartedOnLocal,
historyEraStartedAt:c,name:p.habitName,ownerName:t,ownedSince:r.approved_at??r.created_at??null,recoveryState:_(n.recovery_state),recordedDaysTotal:p.recordedDaysTotal,
runtimeRevision:Number(o?.revision??n.last_runtime_revision??0),successfulWeeksTotal:p.successfulWeeksTotal,syncState:p.syncState,weeklyTarget:u,weekTargets:y.weekTargets,
weekStart:p.normalizedWeekStart,timezone:n.timezone,resetTime:m(n.day_reset_time),nextResetLabel:f(n.day_reset_time),paletteId:p.paletteId,customPalette:p.customPalette,caseColor:n.case_color,
rewardEnabled:n.reward_enabled,rewardType:n.reward_type,rewardTrigger:n.reward_trigger,brightness:n.brightness,autoBrightness:n.ambient_auto,reminderEnabled:r.reminder_enabled,
reminderTime:m(r.reminder_time,"19:30"),firmwareVersion:n.firmware_version,hardwareUid:n.hardware_uid??null,inApp:!0===n.in_app,days:y.days,dateGrid:y.dateGrid,logicalToday:y.logicalToday,
isProjectedBeyondSnapshot:y.isProjectedBeyondSnapshot,needsSnapshotRefresh:y.needsSnapshotRefresh,today:y.today,...p.boardModeFields}}function E(e){
const{celebrationEnabled:t,celebrationDwellSeconds:n,celebrationTransition:r,celebrationTransitionSpeed:a,device:o,metrics:i,ownerAvatarUrl:s,ownerName:l,snapshot:d,viewerMembershipId:u}=e,c=w({
device:o,metrics:i,snapshot:d}),{projection:m}=c;return{celebrationEnabled:t,celebrationDwellSeconds:n,celebrationTransitionSpeed:a,celebrationTransition:r,customPalette:{...c.customPalette,
...o.case_color?{caseColor:o.case_color}:{}},id:o.id,viewerMembershipId:u,ownerAvatarUrl:s??null,ownerName:l,habitName:c.habitName,habitStartedOnLocal:c.habitStartedOnLocal,
lastSnapshotAt:c.lastSnapshotAt,recordedDaysTotal:c.recordedDaysTotal,successfulWeeksTotal:c.successfulWeeksTotal,syncState:c.syncState,weeklyTarget:c.currentWeekTarget,weekTargets:m.weekTargets,
paletteId:c.paletteId,days:m.days,dateGrid:m.dateGrid,logicalToday:m.logicalToday,today:m.today,...c.boardModeFields}}function I(e,t,n,r){const a=p(t,r),o=n.filter(e=>e.device_id===t.id&&(0,
i.runtimeSnapshotIsWithinTruthBoundary)({createdAt:e.created_at??null,generatedAt:e.generated_at??null},a.validAfter)),s=t=>(t&&(e[a.cacheKey]=t),t);if(0===o.length)return s(e[a.cacheKey]??null)
;if(t.last_snapshot_at){const e=o.find(e=>function(e,t){if(!e||!t)return!1;const n=new Date(e).getTime(),r=new Date(t).getTime();return Number.isFinite(n)&&Number.isFinite(r)&&n===r}((0,
i.runtimeSnapshotActivityAt)({createdAt:e.created_at??null,generatedAt:e.generated_at??null}),t.last_snapshot_at));if(e)return s(e)}if((t.last_runtime_revision??0)>0){
const e=o.find(e=>Number(e.revision)===Number(t.last_runtime_revision));if(e)return s(e)}return s(o[0]??null)}},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),
e.CELEBRATION_DWELL_OPTIONS=e.CELEBRATION_TRANSITION_SPEED_OPTIONS=e.CELEBRATION_TRANSITION_OPTIONS=e.DEFAULT_CELEBRATION_DWELL_SECONDS=e.DEFAULT_CELEBRATION_TRANSITION_SPEED=e.DEFAULT_CELEBRATION_TRANSITION=void 0,
e.getCelebrationTransitionOption=function(t){return e.CELEBRATION_TRANSITION_OPTIONS.find(e=>e.id===t)??e.CELEBRATION_TRANSITION_OPTIONS[0]},e.getCelebrationTransitionSpeedOption=function(t){
return e.CELEBRATION_TRANSITION_SPEED_OPTIONS.find(e=>e.id===t)??e.CELEBRATION_TRANSITION_SPEED_OPTIONS[1]},e.getCelebrationTransitionDurationMs=r,e.getCelebrationPreviewPlaybackMs=function(e,t){
const n=r(e);return n+1e3*t+n},e.playsNewAnimations=a,e.transitionOptionsFor=function(t,r){
return a(t)?e.CELEBRATION_TRANSITION_OPTIONS:e.CELEBRATION_TRANSITION_OPTIONS.filter(e=>e.id===r||!n.includes(e))},e.DEFAULT_CELEBRATION_TRANSITION="column_wipe",
e.DEFAULT_CELEBRATION_TRANSITION_SPEED="balanced",e.DEFAULT_CELEBRATION_DWELL_SECONDS=15;const n=[{id:"rearrange",label:"Rearrange",description:"Every light flies to its new place."},{id:"plus_one",
label:"Plus one",description:"The lights form +1, then the next board."},{id:"fireworks",label:"Fireworks",description:"Three rockets go up. The sparks leave the board behind."},{id:"heartbeat",
label:"Heartbeat",description:"A heart beats twice and opens."},{id:"gravity",label:"Gravity",description:"Your days drop out, theirs fall into place."},{id:"slot_machine",label:"Slot machine",
description:"Every week spins and stops, one after another."},{id:"black_hole",label:"Black hole",description:"It all spirals into the middle and comes back different."},{id:"water_drop",
label:"Water drop",description:"One drop, and the rings bring the new board."},{id:"equalizer",label:"Equalizer",description:"The board dances like music for a moment."},{id:"snake",label:"Snake",
description:"It eats your board and leaves theirs."},{id:"shooting_stars",label:"Shooting stars",description:"Streaks fall across and leave the board behind."},{id:"aurora",label:"Aurora",
description:"Northern lights drift over both boards."}];function r(e){switch(e){case"very_fast":return 500;case"fast":return 1e3;case"even_slower":return 12200;case"slow":return 4600;default:
return 2e3}}function a(e){return(e?.animationCaps??0)>=1}e.CELEBRATION_TRANSITION_OPTIONS=[...n,{id:"column_wipe",label:"Blade sweep",
description:"A clean left-to-right wipe with a sharp blackout edge."},{id:"reverse_wipe",label:"Counter sweep",description:"The same hard wipe, but entering from the opposite side."},{
id:"center_split",label:"Center bloom",description:"The new board opens from the center and pushes outward."},{id:"top_drop",label:"Skyfall",
description:"Rows fall in from the top, then clear upward on return."},{id:"diagonal_wave",label:"Diagonal rush",description:"A fast corner-to-corner sweep across the full board."},{
id:"constellation",label:"Constellation fade",description:"A softer scattered reveal for a less rigid handoff."},{id:"bottom_rise",label:"Ground rise",
description:"The next board climbs up from the floor."},{id:"edge_close",label:"Curtain close",description:"Both outer edges sweep inward to land on the new board."},{id:"reverse_diagonal",
label:"Backslash",description:"A corner sweep on the opposite diagonal."},{id:"matrix_rain",label:"Matrix rain",description:"Columns descend with a staggered digital-rain cadence."},{id:"venetian",
label:"Venetian",description:"Alternating columns reveal in slatted shutters."},{id:"pulse_ring",label:"Pulse ring",description:"The board radiates from the center like a pulse."},{id:"laser_scan",
label:"Laser scan",description:"A bright scanline cuts across the board and burns in the next frame."},{id:"spiral_collapse",label:"Spiral collapse",
description:"The current board folds inward while the next frame spirals back out."},{id:"glitch_overwrite",label:"Glitch overwrite",
description:"Horizontal slices scramble, flicker, and snap into the new board."},{id:"comet_overwrite",label:"Comet overwrite",
description:"A bright moving head with a short tail paints the next board into place."}],e.CELEBRATION_TRANSITION_SPEED_OPTIONS=[{id:"very_fast",label:"Even faster",
description:"The quickest pass with almost no dwell inside the motion itself."},{id:"fast",label:"Fast",description:"A sharper handoff with less time spent in transition."},{id:"balanced",
label:"Balanced",description:"A cleaner cinematic pace without dragging the board."},{id:"slow",label:"Slow",description:"A more deliberate reveal when you want it to breathe."},{id:"even_slower",
label:"Even slower",description:"A long dramatic handoff with a much heavier pause in the motion."}],e.CELEBRATION_DWELL_OPTIONS=[{seconds:3,label:"3s"},{seconds:5,label:"5s"},{seconds:15,label:"15s"
},{seconds:30,label:"30s"},{seconds:60,label:"60s"}]},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),e.normalizeDeviceOnboardingFlowKind=function(e){
return"recovery"===e?"recovery":"onboarding"},e.claimedSessionShouldHideDevice=function(e){return!!e&&("recovery"!==e.flowKind&&!e.finalizedAt)},e.sessionEndsWithin=function(e,t,n=Date.now()){
if(!t||"claimed"===e.status)return!1;const r=new Date(e.expiresAt).getTime()-n;return Number.isFinite(r)&&r<=t},e.claimedBoardStep=function(e){
const{activeDeviceId:t,deviceIds:r,isInFront:a,lastAnswerAt:o,missing:i,session:s}=e;if("claimed"!==s?.status||s.finalizedAt)return{missing:null,step:null}
;if(s.deviceId&&r.includes(s.deviceId))return{missing:null,step:a&&t!==s.deviceId?"select":null};const l=i?.sessionId===s.id?i:{answers:0,lastAnswerAt:o,sessionId:s.id},d=l.lastAnswerAt===o?l:{...l,
answers:l.answers+1,lastAnswerAt:o};return{missing:d,step:a&&d.answers>=n?"gone":"load"}};const n=2},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),e.resolveDeviceTruthBoundaryTimestamp=a,
e.buildDeviceTruthBoundaryKey=o,e.resolveDeviceTruthBoundary=function(e){const t=e.historyEraStartedAt??null,n=e.lastFactoryResetAt??null;return{cacheKey:o({...e,historyEraStartedAt:t,
lastFactoryResetAt:n}),historyEraStartedAt:t,validAfter:a({historyEraStartedAt:t,lastFactoryResetAt:n})}},e.runtimeSnapshotActivityAt=i,e.runtimeSnapshotIsWithinTruthBoundary=function(e,t){
if(!t)return!0;const n=r(i(e)),a=r(t);return null!==n&&null!==a&&n>=a};const n=t(9);function r(e){if(!e)return null;const t=new Date(e).getTime();return Number.isFinite(t)?t:null}function a(e){
return(0,n.newestActivityTimestamp)(e.lastFactoryResetAt??null,e.historyEraStartedAt??null)}function o(e){
return[e.deviceId,e.boardId??"no-board",e.historyEraStartedAt??"no-era",e.lastFactoryResetAt??"no-reset"].join(":")}function i(e){return(0,
n.newestActivityTimestamp)(e.createdAt??null,e.generatedAt??null)}},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),
e.dailyPieceId=e.dailyName=e.sameAnimation=e.DEFAULT_ART_SETTINGS=e.ART_MINUTES=e.UNTIL_NEXT_DAY=e.DAILY_PIECE=e.NO_ANIMATION=e.SURPRISE=void 0,e.readBoardArt=function(t){
if(!t||"object"!=typeof t||Array.isArray(t))return null;const n=t,r=(t,r,a)=>{const o=n[t];return"number"==typeof o&&Number.isInteger(o)&&o>=r&&o<=a?o:e.DEFAULT_ART_SETTINGS[t]};return{
playingSeconds:"number"==typeof n.playing_s&&n.playing_s>=0?n.playing_s:null,settings:{day:r("day",0,255),extra:r("extra",0,255),goal:r("goal",0,255),hour12:!0===n.hour12,minutes:r("minutes",0,60),
piece:"string"==typeof n.piece?n.piece:null,show:"clock"===n.show||"number"===n.show||"piece"===n.show?n.show:"off"}}},e.SURPRISE=0,e.NO_ANIMATION=255,e.DAILY_PIECE="daily",e.UNTIL_NEXT_DAY=0,
e.ART_MINUTES=[e.UNTIL_NEXT_DAY,60,30,15,5],e.DEFAULT_ART_SETTINGS={day:e.SURPRISE,extra:e.SURPRISE,goal:e.SURPRISE,hour12:!1,minutes:e.UNTIL_NEXT_DAY,piece:null,show:"off"},e.sameAnimation=e=>({
day:e,extra:e,goal:e});const n="daily_";e.dailyName=e=>n+e,e.dailyPieceId=e=>e?.startsWith(n)?e.slice(6):null},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0}),
e.stoppedColor=e.stoppedLight=e.nudgeBeatMs=e.NUDGE_RISE=void 0,e.nudgePulse=a,e.nudgeLight=function(t,n){const o=(0,e.nudgeBeatMs)(n.length),i=n.slice(0,r),s=i[Math.floor(t/o)%i.length],l=a(t%o/o)
;return[1,3,5].map(e=>Math.round(Number.parseInt(s.slice(e,e+2),16)*l))},e.readNudgeBlinks=function(e,t){const n=e?.until;return"string"==typeof n&&Date.parse(n)>t};const n=[2800,1500,900,600]
;e.NUDGE_RISE=.4;const r=4;function a(t){return(1-Math.cos(Math.PI*(t<e.NUDGE_RISE?t/e.NUDGE_RISE:(1-t)/(1-e.NUDGE_RISE))))/2}e.nudgeBeatMs=e=>n[Math.min(Math.max(e,1),n.length)-1],
e.stoppedLight=e=>[1,3,5].map(t=>Math.round(.3*Number.parseInt(e.slice(t,t+2),16)+26)),e.stoppedColor=t=>`rgb(${(0,e.stoppedLight)(t).join()})`},(e,t)=>{Object.defineProperty(e,"__esModule",{value:!0
}),e.DAY_LOG_MAX_DAYS=e.WEEKLY_GOAL_RECIPE=e.SIMPLE_RECIPE=void 0,e.recipeIdForMode=function(e){return"simple"===e?"simple":"weekly_goal"},e.recipeForMode=function(t){
return"simple"===t?e.SIMPLE_RECIPE:e.WEEKLY_GOAL_RECIPE},e.modeForRecipeId=function(e){return"simple"===e?"simple":"weekly_goal"===e?"goal":null},e.parseBoardRecipe=i,e.parseDayLog=s,
e.encodeDayLog=function(e){const t=e.n??168,r=new Array(Math.ceil(t/8)).fill(0);for(let a=0;a<t;a+=1)e.days[(0,n.addLocalDays)(e.end,-a)]&&(r[Math.floor(a/8)]|=1<<a%8);return{end:e.end,n:t,
bits:r.map(e=>e.toString(16).padStart(2,"0")).join("")}},e.readCaps=l,e.readSnapshotBoardMode=function(e){
const t=r(e.settings)?e.settings:{},a=(void 0!==t.recipe&&null!==t.recipe?i(t.recipe):null)??"goal",o=(0,n.isLocalDate)(t.anchor_date)?t.anchor_date:null,d=s(e.dayLog??t.day_log??null);return{
anchorDate:o,dayLog:d?.days??null,mode:a,recipeCaps:l(t.recipe_caps),recipeFallback:!0===t.recipe_fallback}},e.boardSupportsModes=function(e){return(e.recipeCaps??0)>=1};const n=t(6);function r(e){
return Boolean(e)&&"object"==typeof e&&!Array.isArray(e)}function a(e,t){if(null===t||"object"!=typeof t)return e===t;if(!r(e))return!1;const n=t,o=Object.keys(n);return function(e,t){
return Object.keys(e).length===t.length&&t.every(t=>Object.prototype.hasOwnProperty.call(e,t))}(e,o)&&o.every(t=>a(e[t],n[t]))}e.SIMPLE_RECIPE={v:1,id:"simple",step:"day",mark:"toggle",layout:{rows:8,
block:8,align:"anchor"},goal:null},e.WEEKLY_GOAL_RECIPE={v:1,id:"weekly_goal",step:"day",mark:"toggle",layout:{rows:7,block:7,align:"monday"},goal:{per:"week"}},e.DAY_LOG_MAX_DAYS=256;const o=256
;function i(t){let n=t;if("string"==typeof n){if(function(e){let t=0;for(const n of e){const e=n.codePointAt(0)??0;t+=e<128?1:e<2048?2:e<65536?3:4}return t}(n)>o)return null;n=function(e){let t=0
;const n=Symbol("fail"),r=()=>{for(;t<e.length&&" \t\n\r".includes(e[t]);)t+=1},a=()=>{r();const i=e[t];if("{"===i){t+=1;const i={};if(r(),"}"===e[t])return t+=1,i;for(;;){r();const s=o()
;if(s===n||Object.prototype.hasOwnProperty.call(i,s))return n;if(r(),":"!==e[t])return n;t+=1;const l=a();if(l===n)return n;if(i[s]=l,r(),","!==e[t])return"}"===e[t]?(t+=1,i):n;t+=1}}
if('"'===i)return o();if(e.startsWith("null",t))return t+=4,null;const s=/^(0|[1-9][0-9]*)(?![0-9.eE+-])/.exec(e.slice(t));return s?(t+=s[0].length,Number(s[0])):n},o=()=>{if('"'!==e[t])return n
;const r=e.indexOf('"',t+1);if(r<0)return n;const a=e.slice(t+1,r);return/[\\\u0000-\u001f]/.test(a)?n:(t=r+1,a)},i=a();return r(),i===n||t!==e.length?void 0:i}(n)}
return a(n,e.SIMPLE_RECIPE)?"simple":a(n,e.WEEKLY_GOAL_RECIPE)?"goal":null}function s(t){let a=t;if("string"==typeof a)try{a=JSON.parse(a)}catch{return null}if(!r(a))return null
;const{bits:o,end:i,n:s}=a;if(!(0,n.isLocalDate)(i)||"number"!=typeof s||!Number.isInteger(s)||s<1||s>e.DAY_LOG_MAX_DAYS)return null
;if("string"!=typeof o||!/^[0-9a-f]*$/.test(o)||o.length!==2*Math.ceil(s/8))return null;const l=Number.parseInt(o.slice(-2),16);if(s%8!=0&&l>>s%8)return null;const d={};for(let e=0;e<s;e+=1){
const t=Number.parseInt(o.slice(2*Math.floor(e/8),2*Math.floor(e/8)+2),16);d[(0,n.addLocalDays)(i,-e)]=!!(t&1<<e%8)}return{days:d,end:i,n:s}}function l(e){
const t="number"==typeof e?e:"string"==typeof e?Number(e):NaN;return Number.isFinite(t)&&t>0?Math.floor(t):0}}],n=r=>(e[r]||(e[r]={},t[r](e[r],n)),e[r]);export const widgetMoments=n(0).widgetMoments;
