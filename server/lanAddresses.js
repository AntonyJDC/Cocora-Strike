// server/lanAddresses.js
// IPv4 de este equipo para que otros se unan (banner de la sala, panel del servidor de escritorio).
// Adaptadores virtuales (VirtualBox, Hyper-V/WSL, VMware, Docker): su IP no sirve a otros equipos de la red
const VIRTUAL_MAC = [/^0a:00:27/i, /^08:00:27/i, /^00:15:5d/i, /^00:50:56/i, /^00:0c:29/i, /^00:05:69/i, /^02:42/i];
const VIRTUAL_NAME = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|docker|Loopback/i;

/**
 * IPv4 de la red local a partir de os.networkInterfaces(): primero las reales (192.168.x, 10.x, otras) y al final las
 * de adaptadores virtuales, marcadas para no confundir a quien las comparte.
 * @param {Record<string, Array<{ family: string | number, internal: boolean, address: string, mac?: string }> | undefined>} ifaces
 * @returns {Array<{ address: string, interface: string, virtual: boolean }>}
 */
export function lanAddressesFrom(ifaces) {
  const out = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    for (const n of entries || []) {
      if ((n.family !== 'IPv4' && n.family !== 4) || n.internal) continue;
      const virtual = VIRTUAL_NAME.test(name) || VIRTUAL_MAC.some((re) => re.test(n.mac || ''));
      out.push({ address: n.address, interface: virtual ? `${name} · virtual` : name, virtual });
    }
  }
  const score = (a) => (a.virtual ? 10 : 0) + (a.address.startsWith('192.168.') ? 0 : a.address.startsWith('10.') ? 1 : 2);
  return out.sort((a, b) => score(a) - score(b));
}

/**
 * Direcciones para dar a los jugadores (lo que escriben en el cliente: IP o URL y puerto).
 * @param {{ port: number, access: string, publicAddress: string, trustProxy: boolean }} settings
 * @param {Array<{ address: string, interface: string }>} lan
 * @param {string | null} publicIp IP pública consultada (opcional)
 */
export function shareAddresses(settings, lan, publicIp = null) {
  const port = String(settings.port);
  const out = [{ kind: 'Este equipo', address: 'localhost', port, note: '' }];
  if (settings.access === 'local') return out;
  for (const n of lan) out.push({ kind: 'Red local (LAN)', address: n.address, port, note: n.interface });
  if (settings.publicAddress) {
    const isUrl = /^https?:\/\//i.test(settings.publicAddress);
    out.push({ kind: 'Internet', address: settings.publicAddress, port: isUrl ? '' : port, note: settings.trustProxy ? 'proxy / túnel' : '' });
  } else if (publicIp) {
    out.push({ kind: 'Internet (WAN)', address: publicIp, port, note: `abre el puerto ${port} TCP en el router` });
  }
  return out;
}
