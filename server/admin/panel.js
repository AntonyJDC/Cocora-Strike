// desktop/server/panel.js — panel del servidor dedicado (habla con desktop/server/main.js por window.cocoraServer).
// Los nombres de los jugadores vienen de la red: siempre como texto (textContent), nunca como HTML.

const api = window.cocoraServer;
const $ = (id) => document.getElementById(id);

const PHASES = { lobby: 'En la sala', playing: 'En partida', ended: 'Fin de partida' };
const STATUS = { stopped: 'Detenido', starting: 'Iniciando…', running: 'En línea', error: 'Error' };

let current = null;
let paused = false;
let formDirty = false;

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function duration(ms) {
  if (!ms || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${s} s`;
}

let addrKey = '';
function renderAddresses(s) {
  // Solo si cambian: rehacer la tabla cada segundo borraría el aviso de «Copiado»
  const key = JSON.stringify(s.addresses);
  if (key === addrKey) return;
  addrKey = key;
  const body = $('addr-body');
  body.replaceChildren();
  for (const a of s.addresses) {
    const tr = el('tr');
    tr.append(el('td', a.kind));
    tr.append(el('td', a.address, 'mono'));
    tr.append(el('td', a.port || '—', 'mono'));
    const td = el('td');
    const btn = el('button', 'Copiar', 'small');
    btn.type = 'button';
    const text = a.port && !/^https?:\/\//i.test(a.address) ? `${a.address}:${a.port}` : a.address;
    btn.addEventListener('click', async () => {
      await api.copy(text);
      btn.textContent = 'Copiado';
      setTimeout(() => (btn.textContent = 'Copiar'), 1400);
    });
    td.append(btn);
    if (a.note) td.append(el('span', ` ${a.note}`, 'note'));
    tr.append(td);
    body.append(tr);
  }
}

function renderClients(s) {
  const humans = s.live?.humans || [];
  const body = $('clients-body');
  body.replaceChildren();
  for (const p of humans) {
    const tr = el('tr');
    const name = el('td', p.name || '(sin nombre)');
    if (p.host) name.append(el('span', 'ANFITRIÓN', 'badge'));
    tr.append(name);
    tr.append(el('td', p.ip || '—', 'mono'));
    tr.append(el('td', p.connected ? p.state : `${p.state} · reconectando`));
    tr.append(el('td', p.since ? duration(s.now - p.since) : '—'));
    body.append(tr);
  }
  $('clients-empty').classList.toggle('hidden', humans.length > 0);
  $('clients-count').textContent = humans.length ? `${humans.length} conectado${humans.length === 1 ? '' : 's'}` : '';
}

function fillForm(cfg) {
  $('cfg-port').value = String(cfg.port);
  for (const r of document.querySelectorAll('input[name="access"]')) r.checked = r.value === cfg.access;
  $('cfg-public').value = cfg.publicAddress;
  $('cfg-proxy').checked = cfg.trustProxy;
  $('cfg-autostart').checked = cfg.autoStart;
}

function render(s) {
  current = s;
  const pill = $('status-pill');
  pill.className = `pill ${s.status}`;
  pill.textContent = s.status === 'running' ? `${STATUS.running} · puerto ${s.runningPort}` : STATUS[s.status];
  $('btn-start').disabled = s.status === 'running' || s.status === 'starting';
  $('btn-stop').disabled = s.status !== 'running' && s.status !== 'starting';
  $('btn-restart').disabled = s.status !== 'running';
  $('error-banner').textContent = s.error || '';
  $('error-banner').classList.toggle('hidden', !(s.status === 'error' && s.error));
  $('restart-banner').classList.toggle('hidden', !s.pendingRestart);

  const live = s.live;
  $('st-phase').textContent = live ? PHASES[live.phase] || live.phase : '—';
  $('st-humans').textContent = live ? String(live.humans.length) : '0';
  $('st-bots').textContent = live ? String(live.bots) : '0';
  $('st-uptime').textContent = s.status === 'running' ? duration(s.now - s.startedAt) : '—';
  $('st-mem').textContent = live ? `${live.rssMb} MB` : '—';
  $('st-lag').textContent = live ? `${live.eventLoopP95Ms} ms` : '—';

  applyCaps(s);
  renderAddresses(s);
  renderClients(s);
  if (!formDirty) fillForm(s.settings);
  $('log-file').checked = s.settings.logToFile;
  $('log-conn').checked = s.settings.logConnections;
}

// Qué se puede hacer desde aquí: la app de escritorio controla el proceso y guarda la configuración; la web (/admin)
// solo mira el servidor que la sirve (se configura por variables de entorno) y cambia el registro en caliente.
let capsKey = '';
function applyCaps(s) {
  const caps = s.caps || { control: true, editSettings: true, logToFile: true, logout: false };
  const key = JSON.stringify([caps, s.env]);
  if (key === capsKey) return;
  capsKey = key;
  for (const id of ['btn-start', 'btn-restart', 'btn-stop']) $(id).classList.toggle('hidden', !caps.control);
  $('form-fields').classList.toggle('hidden', !caps.editSettings);
  $('form-actions').classList.toggle('hidden', !caps.editSettings);
  $('env-view').classList.toggle('hidden', caps.editSettings);
  $('log-file-opt').classList.toggle('hidden', !caps.logToFile);
  $('btn-folder').classList.toggle('hidden', !caps.logToFile);
  $('logout-form').classList.toggle('hidden', !caps.logout);
  if (s.mode === 'web') {
    $('sub').textContent = 'Administración web';
    document.title = 'Cocora Strike · Administración';
  }
  const body = $('env-body');
  body.replaceChildren();
  for (const v of s.env || []) {
    const tr = el('tr');
    tr.append(el('td', v.name, 'mono'));
    tr.append(el('td', v.value, 'mono'));
    body.append(tr);
  }
}

function appendLog(line) {
  if (paused) return;
  const pre = $('log');
  const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
  pre.append(document.createTextNode(`${line}\n`));
  // Tope en pantalla: las líneas viejas siguen en server.log
  while (pre.childNodes.length > 600) pre.firstChild.remove();
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}

$('btn-start').addEventListener('click', () => api.start());
$('btn-stop').addEventListener('click', () => api.stop());
$('btn-restart').addEventListener('click', () => api.restart());

$('btn-public-ip').addEventListener('click', async () => {
  const btn = $('btn-public-ip');
  btn.disabled = true;
  btn.textContent = 'Consultando…';
  const r = await api.publicIp();
  btn.disabled = false;
  btn.textContent = 'Consultar IP pública';
  if (!r.ok) appendLog(r.error);
});

$('settings-form').addEventListener('input', () => {
  formDirty = true;
  $('save-msg').textContent = 'Cambios sin guardar';
});

$('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  for (const n of document.querySelectorAll('[data-err]')) n.textContent = '';
  for (const n of document.querySelectorAll('input.invalid')) n.classList.remove('invalid');
  const access = document.querySelector('input[name="access"]:checked')?.value || 'all';
  const r = await api.saveSettings({
    port: Number($('cfg-port').value),
    access,
    publicAddress: $('cfg-public').value,
    trustProxy: $('cfg-proxy').checked,
    autoStart: $('cfg-autostart').checked
  });
  if (!r.ok) {
    for (const [k, msg] of Object.entries(r.errors)) {
      document.querySelector(`[data-err="${k}"]`).textContent = msg;
      ({ port: $('cfg-port'), publicAddress: $('cfg-public') })[k]?.classList.add('invalid');
    }
    $('save-msg').textContent = 'Revisa los campos marcados';
    return;
  }
  formDirty = false;
  $('save-msg').textContent = r.restarted ? 'Guardado · servidor reiniciado' : 'Guardado';
  render(await api.getState());
});

const setLogging = () => api.setLogging({ logToFile: $('log-file').checked, logConnections: $('log-conn').checked });
$('log-file').addEventListener('change', setLogging);
$('log-conn').addEventListener('change', setLogging);

$('btn-pause').addEventListener('click', () => {
  paused = !paused;
  $('btn-pause').textContent = paused ? 'Reanudar' : 'Pausar';
});
$('btn-clear').addEventListener('click', async () => {
  await api.clearLog();
  $('log').replaceChildren();
});
$('btn-folder').addEventListener('click', () => api.openLogs());

api.onState(render);
api.onLog(appendLog);
api.getState().then((s) => {
  render(s);
  for (const line of s.log) appendLog(line);
});
// El tiempo encendido avanza aunque no llegue estado nuevo (servidor detenido o sin cambios)
setInterval(() => {
  if (current) render({ ...current, now: current.now + 1000 });
}, 1000);
