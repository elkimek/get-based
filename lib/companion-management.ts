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
      return new Response(managementHTML(nonce, embedded, url.searchParams.get('theme') === 'light', effectiveParentOrigin), { headers: {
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

function managementHTML(nonce: string, embedded: boolean, light: boolean, parentOrigin: string) {
  return `<!doctype html><html lang="en" data-theme="${light ? 'light' : 'dark'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>getbased Companion</title><style nonce="${nonce}">
*{box-sizing:border-box}
body{font:11px system-ui,sans-serif;background:var(--bg);color:var(--text);margin:0;--bg:#232737;--text:#edf0f5;--muted:#a8b0be;--border:#363d49;--button:#252c38;--accent:#9fc5ff;color-scheme:dark}
html[data-theme="light"] body{--bg:#f7f8fa;--text:#252b36;--muted:#606b7c;--border:#d7dce4;--button:#fff;--accent:#225ab0;color-scheme:light}
main{max-width:680px;margin:${embedded ? '0' : '5vh auto'};padding:${embedded ? '10px 12px' : '24px'}}
h1{font-size:20px;margin:0 0 8px}p{line-height:1.5;color:var(--muted)}
button{font:inherit;font-weight:600;border:1px solid var(--border);border-radius:6px;padding:4px 10px;background:var(--button);color:var(--text);cursor:pointer;white-space:nowrap}
button:hover{border-color:var(--accent)}button:disabled{opacity:.5;cursor:wait}button:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
[hidden]{display:none!important}.overview{display:flex;align-items:center;justify-content:space-between;gap:12px}.overview strong{font-size:11px}.overview small{display:block;color:var(--muted);font-size:10px;line-height:1.5;margin-top:3px}
.actions{display:flex;gap:6px;flex-wrap:wrap}.advanced-actions{margin-top:10px;display:flex;gap:6px;flex-wrap:wrap}details{margin-top:10px}summary{color:var(--muted);cursor:pointer;font-size:10px;width:fit-content}details p{font-size:10px;margin:8px 0 0}
#message:empty{display:none}#message{margin:8px 0 0;font-size:10px}#confirmation{padding:10px;border:1px solid var(--border);border-radius:6px;margin-top:10px}#confirmation p{margin:0 0 8px}
.danger{color:#ed7d85}html[data-theme="light"] .danger{color:#b32738}
@media(max-width:380px){.overview{align-items:flex-start;flex-wrap:wrap}}
</style><main>${embedded ? '' : '<h1>getbased Companion</h1>'}
<div id="pairing"><p>Run your Companion command with <code>pair --manage</code> on this computer.</p><label for="pair-code">Management code</label> <input id="pair-code" type="password" autocomplete="off" spellcheck="false"> <button id="pair-button" type="button">Unlock controls</button></div>
<div class="overview"><div><strong id="status" role="status">Checking connection…</strong><small id="startup-description"></small></div>
<div class="actions"><button data-action="install" hidden>Start automatically</button><button data-action="update" hidden>Check for update</button><button data-action="resume" id="resume" hidden>Resume</button><button data-action="restart-companion" id="finish-update" hidden>Restart to finish update</button></div></div>
<details id="advanced"><summary>Advanced</summary><div class="advanced-actions">
<button data-action="pause">Pause</button><button data-action="restart">Reconnect CLIs</button><button data-action="restart-companion">Restart Companion</button><button class="danger" data-action="uninstall">Uninstall…</button>
</div><p>Use these if an agent stops responding or you want to remove Companion.</p></details>
<section id="confirmation" hidden aria-label="Confirm uninstall"><p>Remove Companion and automatic startup? Your CLI agents and health data will stay in place.</p><div class="actions"><button id="confirm-uninstall" class="danger">Uninstall Companion</button><button id="cancel-action">Cancel</button></div></section>
<p id="message" role="status" aria-live="polite"></p>${embedded ? '' : '<button id="reconnect" hidden>Try again</button>'}</main>
<script nonce="${nonce}">
let credential='';
const embedded=${safeInlineScriptJson(embedded)};
const parentOrigin=${safeInlineScriptJson(parentOrigin)};
const status=document.getElementById('status'), message=document.getElementById('message');
const buttons=[...document.querySelectorAll('[data-action]')];
const confirmation=document.getElementById('confirmation');
let busy=false, restartRequired=false;
buttons.forEach(button=>button.disabled=true);
function recoveryText(){return embedded?'Select Check connection above to reconnect.':'Select Try again to reconnect.';}
async function request(path,action){
  const response=await fetch('/manage/'+path,{cache:'no-store',headers:{Authorization:'Bearer '+credential,...(action?{'Content-Type':'application/json'}:{})},...(action?{method:'POST',body:JSON.stringify({action})}:{})});
  if(response.status===403)throw Error('Session expired. '+recoveryText());
  const value=await response.json();
  if(!response.ok)throw Error(value.error==='finish_the_active_response_first'?'Finish or stop the current AI response first.':value.error||'The operation failed.');
  return value;
}
function render(value){
  const installed=value.runtimeMode==='installed';
  restartRequired=Boolean(value.restartRequired);
  status.textContent=value.paused?'Paused':'Connected';
  document.getElementById('startup-description').textContent=(installed?'Starts automatically at login':value.processMode==='service'?'Automatic startup removed · service still running':'Connected for this terminal session')+(value.companionVersion?' · v'+value.companionVersion:'');
  for(const button of buttons){
    const action=button.dataset.action;
    button.hidden=button.id==='finish-update'?!restartRequired:action==='install'?installed:action==='resume'?!value.paused:action==='pause'?value.paused:['restart-companion','update','uninstall'].includes(action)&&!installed;
    button.disabled=busy;
  }
}
function showError(error){
  message.textContent=error instanceof TypeError?'Companion is unavailable. '+recoveryText():error.message;
  const reconnect=document.getElementById('reconnect');
  if(reconnect)reconnect.hidden=false;
}
async function refresh(){try{render(await request('status'));}catch(error){showError(error);}}
async function waitForRestart(){
  status.textContent='Reconnecting…';
  document.getElementById('finish-update').hidden=true;
  // Keep this document visible during downtime. A new service rejects the old
  // management session; reload only once that new service can answer requests.
  const deadline=Date.now()+30000;
  while(Date.now()<deadline){
    await new Promise(resolve=>setTimeout(resolve,600));
    try{
      const response=await fetch('/manage/status',{cache:'no-store',headers:{Authorization:'Bearer '+credential},signal:AbortSignal.timeout(1500)});
      if(response.ok){
        const value=await response.json();
        if(value.restartStatus==='failed'){
          render(value);
          message.textContent='Restart failed. Your previous connection is still available.';
          return;
        }
      }
      if(response.status===403){
        const health=await fetch('/health',{cache:'no-store',signal:AbortSignal.timeout(1500)});
        if(health.ok&&(await health.json()).service==='getbased-agent-host'){location.reload();return;}
      }
    }catch{/* Companion is still restarting. */}
  }
  status.textContent='Connection interrupted';
  throw Error('Companion has not reconnected yet. '+recoveryText());
}
async function execute(action){
  if(busy)return;
  busy=true;
  confirmation.hidden=true;
  buttons.forEach(item=>item.disabled=true);
  message.textContent=action==='update'?'Checking for updates…':'Working…';
  try{
    const value=await request('control',action);
    message.textContent=value.restarting?'Restarting Companion…':value.restartRequired?(value.updated?'Update installed. Restart when you’re ready.':'Update ready. Restart when you’re ready.'):action==='update'?'Companion is up to date.':action==='install'?'Automatic startup enabled.':action==='uninstall'?'Companion removed. This connection stays available until stopped.':action==='restart'?'CLI connections refreshed.':'';
    if(action==='install'&&value.processMode==='terminal'){value.restartRequired=true;message.textContent='Automatic startup enabled. Restart to switch to the background service.';}
    render(value);
    if(value.restarting)await waitForRestart();
  }catch(error){showError(error);}finally{
    busy=false;
    buttons.forEach(item=>item.disabled=false);
  }
}
for(const button of buttons)button.addEventListener('click',()=>{
  if(busy)return;
  confirmation.hidden=true;
  if(button.dataset.action==='uninstall'){
    confirmation.hidden=false;
    document.getElementById('confirm-uninstall').focus();
  }else void execute(button.dataset.action);
});
document.getElementById('confirm-uninstall').addEventListener('click',()=>{if(!confirmation.hidden)void execute('uninstall');});
document.getElementById('cancel-action').addEventListener('click',()=>{confirmation.hidden=true;});
document.getElementById('reconnect')?.addEventListener('click',()=>location.reload());
if(embedded){
  // Only visual properties cross this boundary; management credentials never do.
  window.addEventListener('message',event=>{
    if(event.source!==parent||event.origin!==parentOrigin||event.data?.type!=='getbased-companion-panel-theme')return;
    for(const key of ['bg','text','muted','border','button','accent']){
      const value=event.data.colors?.[key];
      if(typeof value==='string'&&CSS.supports('color',value))document.body.style.setProperty('--'+key,value);
    }
  });
  new ResizeObserver(()=>parent.postMessage({type:'getbased-companion-panel-size',height:Math.ceil(document.querySelector('main').getBoundingClientRect().height)+2},parentOrigin)).observe(document.querySelector('main'));
}
async function pair(){
  const input=document.getElementById('pair-code'), code=input.value.trim();input.value='';
  try{
    const response=await fetch('/manage/pair',{method:'POST',cache:'no-store',redirect:'error',headers:{Authorization:'Bearer '+code}});
    if(!response.ok)throw Error('Enter a current management code for this Companion.');
    credential=(await response.json()).token;
    document.getElementById('pairing').hidden=true;
    message.textContent='';await refresh();
  }catch(error){showError(error);}
}
document.getElementById('pair-button').addEventListener('click',pair);
document.getElementById('pair-code').addEventListener('keydown',event=>{if(event.key==='Enter')void pair();});
</script></html>`;
}
