// Local management UI, optionally framed by an approved getbased origin. Never exports installation secrets.
import { randomUUID } from 'node:crypto';

export interface CompanionManagementOptions {
  status(): unknown;
  control(request: Request): Promise<Response>;
  now?: () => number;
  authorizePairing?: (code: string, endpoint: string) => boolean;
  allowParentOrigin?: (origin: string) => boolean;
}

export function createCompanionManagement(options: CompanionManagementOptions) {
  const now = options.now || Date.now;
  const sessions = new Map<string, { origin: string; expires: number }>();
  return async function handle(request: Request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/manage')) return null;
    const headers = {
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    const deny = () => new Response('Open Companion management directly on this computer.', { status: 403, headers });
    // The Node server preserves Host even though it constructs its Request URL
    // from the listening address. Check both to prevent DNS-rebinding aliases.
    if (url.hostname !== '127.0.0.1' || request.headers.get('Host') !== url.host) return deny();
    for (const [key, session] of sessions) if (session.expires <= now()) sessions.delete(key);
    const embedded = url.pathname === '/manage/embed';
    const parentOrigin = url.searchParams.get('parentOrigin') || '';
    if ((url.pathname === '/manage' || embedded) && request.method === 'GET') {
      if (embedded) {
        let normalized;
        try { normalized = new URL(parentOrigin).origin; } catch { return deny(); }
        if (normalized !== parentOrigin || !options.allowParentOrigin?.(parentOrigin)) return deny();
      }
      if (request.headers.get('Sec-Fetch-Mode') !== 'navigate'
        || request.headers.get('Sec-Fetch-Dest') !== (embedded ? 'iframe' : 'document')) return deny();
      const nonce = randomUUID();
      const pageHeaders: Record<string, string> = { ...headers };
      if (embedded) {
        delete pageHeaders['X-Frame-Options'];
        pageHeaders['Cross-Origin-Resource-Policy'] = 'cross-origin';
        pageHeaders['Cross-Origin-Embedder-Policy'] = 'credentialless';
      }
      const effectiveParentOrigin = embedded ? parentOrigin : '';
      const installed = (options.status() as { runtimeMode?: string } | null)?.runtimeMode === 'installed';
      return new Response(managementHTML(nonce, embedded, url.searchParams.get('theme') === 'light', effectiveParentOrigin, installed), { headers: {
        ...pageHeaders, 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors ${embedded ? parentOrigin : "'none'"}; base-uri 'none'; form-action 'none'`,
      } });
    }
    const bearerToken = (header: string | null) => (header && header.startsWith('Bearer ') ? header.slice(7) : '');
    if (url.pathname === '/manage/pair' && request.method === 'POST') {
      const code = bearerToken(request.headers.get('Authorization'));
      if (!code || request.headers.get('Origin') !== url.origin || request.headers.get('Sec-Fetch-Site') !== 'same-origin' || !options.authorizePairing?.(code, url.origin)) return deny();
      while (sessions.size >= 8) sessions.delete(sessions.keys().next().value!);
      const key = randomUUID();
      sessions.set(key, { origin: url.origin, expires: now() + 15 * 60_000 });
      return Response.json({token: key}, {headers});
    }
    const session = sessions.get(bearerToken(request.headers.get('Authorization')));
    if (!session || session.origin !== url.origin
      || request.headers.get('Sec-Fetch-Site') !== 'same-origin'
      || (request.method !== 'GET' && request.headers.get('Origin') !== url.origin)) return deny();
    if (url.pathname === '/manage/status' && request.method === 'GET') {
      return Response.json(options.status(), { headers });
    }
    if (url.pathname === '/manage/control' && request.method === 'POST') {
      const mediaType = (request.headers.get('Content-Type') || '').split(';', 1)[0]!.trim().toLowerCase();
      if (mediaType !== 'application/json') return deny();
      const result = await options.control(request);
      // No CORS headers, even for an allowlisted hosted application.
      return new Response(result.body, { status: result.status, headers: { ...headers, 'Content-Type': 'application/json' } });
    }
    return new Response('Not found', { status: 404, headers });
  };
}

function safeInlineScriptJson(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function managementHTML(nonce: string, embedded: boolean, light: boolean, parentOrigin: string, installed: boolean) {
  const pairingGuide = installed
    ? '<p>Lifecycle controls use a separate one-time local code. Run this in a terminal and paste the code below:</p><div class="pair-cmd"><code id="manage-cmd">getbased-companion pair --manage</code><button id="copy-manage" type="button">Copy</button></div>'
    : '<p>Lifecycle controls use a separate one-time local code. Run your Companion bootstrap command with <code>pair --manage</code> in a second terminal and paste the code below:</p>';
  return `<!doctype html><html lang="en" data-theme="${light ? 'light' : 'dark'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>getbased Companion</title><style nonce="${nonce}">
*{box-sizing:border-box}
body{font:11px system-ui,sans-serif;background:var(--bg);color:var(--text);margin:0;--bg:#232737;--text:#edf0f5;--muted:#a8b0be;--border:#363d49;--button:#252c38;--accent:#9fc5ff;color-scheme:dark}
html[data-theme="light"] body{--bg:#f7f8fa;--text:#252b36;--muted:#606b7c;--border:#d7dce4;--button:#fff;--accent:#225ab0;color-scheme:light}
main{max-width:680px;margin:${embedded ? '0' : '5vh auto'};padding:${embedded ? '10px 12px' : '24px'}}
h1{font-size:20px;margin:0 0 8px}p{line-height:1.5;color:var(--muted);margin:0 0 8px}
button,input{border:1px solid var(--border);border-radius:6px;background:var(--button);color:var(--text)}
button{font:inherit;font-weight:600;padding:5px 10px;cursor:pointer;white-space:nowrap}
button:hover,button.primary{border-color:var(--accent)}button:disabled{opacity:.5;cursor:wait}button:focus-visible,summary:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
input{font:11px ui-monospace,monospace;padding:5px 8px;min-width:0;flex:1 1 150px;max-width:100%}
code{font:10.5px ui-monospace,monospace;color:var(--text);overflow-wrap:anywhere}
.pair-cmd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;background:var(--button);margin-bottom:8px}
.pair-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px}.pair-row label{font-weight:600;color:var(--text);white-space:nowrap}
[hidden]{display:none!important}.overview{display:flex;align-items:center;justify-content:space-between;gap:12px}.overview strong{font-size:11px}.overview small{display:block;color:var(--muted);font-size:10px;line-height:1.5;margin-top:3px}
.actions,.advanced-actions{display:flex;gap:6px;flex-wrap:wrap}.advanced-actions,details,#confirmation{margin-top:10px}summary{color:var(--muted);cursor:pointer;font-size:10px;width:fit-content}details p{font-size:10px;margin:8px 0 0}
#message:empty{display:none}#message{margin:8px 0 0;font-size:10px}#confirmation{padding:10px;border:1px solid var(--border);border-radius:6px}#confirmation p{margin:0 0 8px}
.danger{color:#ed7d85}html[data-theme="light"] .danger{color:#b32738}
@media(max-width:380px){.overview{align-items:flex-start;flex-wrap:wrap}}
</style><main>${embedded ? '' : '<h1>getbased Companion</h1>'}
<div id="pairing">${pairingGuide}<div class="pair-row"><label for="pair-code">Management code</label><input id="pair-code" type="password" placeholder="Paste code from terminal" autocomplete="off" spellcheck="false"><button id="pair-button" class="primary" type="button">Unlock controls</button></div></div>
<div class="overview" id="overview" hidden><div><strong id="status" role="status">Checking connection…</strong><small id="startup-description"></small></div>
<div class="actions"><button data-action="install" hidden>Start automatically</button><button data-action="update" hidden>Check for update</button><button data-action="resume" id="resume" hidden>Resume</button><button data-action="restart-companion" id="finish-update" hidden>Restart to finish update</button></div></div>
<details id="advanced" hidden><summary>Advanced</summary><div class="advanced-actions">
<button data-action="pause">Pause</button><button data-action="restart">Reconnect CLIs</button><button data-action="restart-companion">Restart Companion</button><button class="danger" data-action="uninstall">Uninstall…</button>
</div><p>Use these if an agent stops responding or you want to remove Companion.</p></details>
<section id="confirmation" hidden aria-label="Confirm uninstall"><p>Remove Companion and automatic startup? Your CLI agents and health data will stay in place.</p><div class="actions"><button id="confirm-uninstall" class="danger">Uninstall Companion</button><button id="cancel-action">Cancel</button></div></section>
<p id="message" role="status" aria-live="polite"></p>${embedded ? '' : '<button id="reconnect" hidden>Try again</button>'}</main>
<script nonce="${nonce}">
const $=id=>document.getElementById(id),embedded=${safeInlineScriptJson(embedded)};
const parentOrigin=${safeInlineScriptJson(parentOrigin)};
const status=$('status'),message=$('message'),confirmation=$('confirmation'),buttons=[...document.querySelectorAll('[data-action]')];
let credential='',busy=false,restartRequired=false;
buttons.forEach(b=>b.disabled=true);
const recoveryText=()=>embedded?'Select Check connection above to reconnect.':'Select Try again to reconnect.';
async function request(path,action){
const r=await fetch('/manage/'+path,{cache:'no-store',headers:{Authorization:'Bearer '+credential,...(action?{'Content-Type':'application/json'}:{})},...(action?{method:'POST',body:JSON.stringify({action})}:{})});
if(r.status===403)throw Error('Session expired. '+recoveryText());
const v=await r.json();
if(!r.ok)throw Error(v.error==='finish_the_active_response_first'?'Finish or stop the current AI response first.':v.error||'The operation failed.');
return v;
}
function render(v){
const installed=v.runtimeMode==='installed';
restartRequired=Boolean(v.restartRequired);
status.textContent=v.paused?'Paused':'Connected';
$('startup-description').textContent=(installed?'Starts automatically at login':v.processMode==='service'?'Automatic startup removed · service still running':'Connected for this terminal session')+(v.companionVersion?' · v'+v.companionVersion:'');
for(const b of buttons){
const a=b.dataset.action;
b.hidden=b.id==='finish-update'?!restartRequired:a==='install'?installed:a==='resume'?!v.paused:a==='pause'?v.paused:['restart-companion','update','uninstall'].includes(a)&&!installed;
b.disabled=busy;
}
}
function showError(e){
message.textContent=e instanceof TypeError?'Companion is unavailable. '+recoveryText():e.message;
const r=$('reconnect');if(r)r.hidden=false;
}
async function refresh(){try{render(await request('status'));}catch(e){showError(e);}}
async function waitForRestart(){
status.textContent='Reconnecting…';$('finish-update').hidden=true;
const deadline=Date.now()+30000;
while(Date.now()<deadline){
await new Promise(r=>setTimeout(r,600));
try{
const r=await fetch('/manage/status',{cache:'no-store',headers:{Authorization:'Bearer '+credential},signal:AbortSignal.timeout(1500)});
if(r.ok){const v=await r.json();if(v.restartStatus==='failed'){render(v);message.textContent='Restart failed. Your previous connection is still available.';return;}}
if(r.status===403){const h=await fetch('/health',{cache:'no-store',signal:AbortSignal.timeout(1500)});if(h.ok&&(await h.json()).service==='getbased-agent-host'){location.reload();return;}}
}catch{}
}
status.textContent='Connection interrupted';
throw Error('Companion has not reconnected yet. '+recoveryText());
}
async function execute(a){
if(busy)return;busy=true;confirmation.hidden=true;buttons.forEach(b=>b.disabled=true);
message.textContent=a==='update'?'Checking for updates…':'Working…';
try{
const v=await request('control',a);
message.textContent=v.restarting?'Restarting Companion…':v.restartRequired?(v.updated?'Update installed. Restart when you’re ready.':'Update ready. Restart when you’re ready.'):a==='update'?'Companion is up to date.':a==='install'?'Automatic startup enabled.':a==='uninstall'?'Companion removed. This connection stays available until stopped.':a==='restart'?'CLI connections refreshed.':'';
if(a==='install'&&v.processMode==='terminal'){v.restartRequired=true;message.textContent='Automatic startup enabled. Restart to switch to the background service.';}
render(v);if(v.restarting)await waitForRestart();
}catch(e){showError(e);}finally{busy=false;buttons.forEach(b=>b.disabled=false);}
}
for(const b of buttons)b.addEventListener('click',()=>{
if(busy)return;confirmation.hidden=true;
if(b.dataset.action==='uninstall'){confirmation.hidden=false;$('confirm-uninstall').focus();}else void execute(b.dataset.action);
});
$('confirm-uninstall').addEventListener('click',()=>{if(!confirmation.hidden)void execute('uninstall');});
$('cancel-action').addEventListener('click',()=>{confirmation.hidden=true;});
$('reconnect')?.addEventListener('click',()=>location.reload());
$('copy-manage')?.addEventListener('click',async e=>{
try{await navigator.clipboard.writeText($('manage-cmd').textContent);e.target.textContent='Copied';setTimeout(()=>{e.target.textContent='Copy';},1800);}
catch{message.textContent='Copy the command above into your terminal.';}
});
if(embedded){
window.addEventListener('message',e=>{
if(e.source!==parent||e.origin!==parentOrigin||e.data?.type!=='getbased-companion-panel-theme')return;
for(const k of ['bg','text','muted','border','button','accent']){const v=e.data.colors?.[k];if(typeof v==='string'&&CSS.supports('color',v))document.body.style.setProperty('--'+k,v);}
});
new ResizeObserver(()=>parent.postMessage({type:'getbased-companion-panel-size',height:Math.ceil(document.querySelector('main').getBoundingClientRect().height)+2},parentOrigin)).observe(document.querySelector('main'));
}
async function pair(){
const i=$('pair-code'),c=i.value.trim();i.value='';
try{
const r=await fetch('/manage/pair',{method:'POST',cache:'no-store',redirect:'error',headers:{Authorization:'Bearer '+c}});
if(!r.ok)throw Error('Enter a current management code for this Companion.');
credential=(await r.json()).token;
$('pairing').hidden=true;$('overview').hidden=false;$('advanced').hidden=false;
message.textContent='';await refresh();
}catch(e){showError(e);}
}
$('pair-button').addEventListener('click',pair);
$('pair-code').addEventListener('keydown',e=>{if(e.key==='Enter')void pair();});
</script></html>`;
}
