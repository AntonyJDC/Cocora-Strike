// desktop/client/connect.js — pantalla de conexión del cliente (habla con desktop/client/main.js por window.cocoraDesktop).
// Al abrir busca un servidor en este equipo; si no hay, pide la dirección (IP, nombre o URL) y el puerto.

const api = window.cocoraDesktop;
const $ = (id) => document.getElementById(id);

function showForm(view, error) {
  $('searching').classList.add('hidden');
  $('form').classList.remove('hidden');
  if (view.lastServer && !$('address').value) {
    $('address').value = view.lastServer.address;
    $('port').value = view.lastServer.port;
  }
  setError(error);
  $('address').focus();
  $('address').select();
}

function setError(msg) {
  $('error').textContent = msg || '';
  $('error').classList.toggle('hidden', !msg);
}

function busy(on, label) {
  for (const b of document.querySelectorAll('button')) b.disabled = on;
  $('btn-connect').textContent = on ? label : 'Conectar';
}

let view = { mode: 'manual', error: '', lastServer: null };

async function searchLocal() {
  $('form').classList.add('hidden');
  $('searching').classList.remove('hidden');
  const r = await api.tryLocal();
  // Si hubo servidor, la ventana ya está cargando el juego
  if (!r.ok) {
    $('lead').textContent = 'No hay un servidor abierto en este equipo. Escribe la dirección del servidor al que quieres entrar.';
    showForm(view, view.error || '');
  }
}

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('');
  busy(true, 'Conectando…');
  const r = await api.connect($('address').value, $('port').value);
  if (!r.ok) {
    busy(false);
    setError(r.error);
  }
});

$('btn-local').addEventListener('click', async () => {
  setError('');
  busy(true, 'Buscando…');
  const r = await api.tryLocal();
  if (!r.ok) {
    busy(false);
    setError('No hay un servidor abierto en este equipo (localhost:3000).');
  }
});

api.connectView().then((v) => {
  view = v;
  if (v.mode === 'auto') searchLocal();
  else showForm(v, v.error);
});
