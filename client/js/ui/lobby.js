// client/js/ui/lobby.js
// Sala de espera LAN (lista de jugadores, bots, avión, cuenta regresiva), controles del lobby y pantalla final.

import { iconSvg, setIconText } from './icons.js';
import { AVATAR_COLORS } from '../player/avatar.js';
import { escapeHtml } from './elements.js';
import { mapKey } from '../core/settings.js';
import { TEAMS } from '/shared/teamMode.js';

/**
 * @param {object} deps
 * @param {object} deps.ui elementos de queryUiElements()
 * @param {() => string|null} deps.getSelfId id de socket propio (para marcar "TÚ")
 * @param {(id: string) => void} [deps.onKick] anfitrión: expulsar a un jugador
 * @param {(id: string) => void} [deps.onTransferHost] anfitrión: ceder el mando
 */
export function createLobby({ ui, getSelfId, onKick, onTransferHost }) {
  /** Botón de expulsar pendiente de confirmar (segundo clic): id del jugador */
  let confirmKickId = null;
  ui.lobbyPlayersList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || !isSelfHost()) return;
    const id = btn.dataset.id;
    if (btn.dataset.act === 'host') {
      onTransferHost?.(id);
    } else if (btn.dataset.act === 'kick') {
      if (confirmKickId !== id) {
        // Primer clic: pedir confirmación (expulsar no se deshace)
        confirmKickId = id;
        btn.textContent = '¿Seguro?';
        btn.classList.add('confirm');
        return;
      }
      confirmKickId = null;
      onKick?.(id);
    }
  });
  let hostId = null;
  let hostName = '';
  let lastLobbyState = null;
  const isSelfHost = () => Boolean(hostId) && hostId === getSelfId();

  /**
   * Solo el anfitrión (primer humano de la sala) inicia y configura la partida. El servidor lo exige de todos
   * modos; aquí se desactivan los controles y se explica a los demás que esperen.
   */
  function applyHostControls() {
    const host = isSelfHost();
    for (const el of [ui.btnStartSolo, ui.btnStartPractice, ui.btnStartMatch, ui.btnStartTeams, ui.btnAddBot, ui.btnClearBots, ui.botDifficultySelect, ui.botCountSelect, ui.aircraftTypeSelect]) {
      if (!el) continue;
      el.disabled = !host;
      el.title = host ? el.title.replace(/ \(solo el anfitrión\)$/, '') : `${el.title.replace(/ \(solo el anfitrión\)$/, '')} (solo el anfitrión)`;
    }
    if (ui.hostHint) {
      ui.hostHint.classList.toggle('hidden', host || !hostId);
      setIconText(ui.hostHint, 'crown', `Anfitrión: ${hostName}. Solo el anfitrión puede iniciar y configurar la partida.`);
    }
    // Pantalla final: el anfitrión decide (otra partida o volver a la sala); los demás pueden ir ya al lobby
    if (ui.btnPlayAgain) {
      ui.btnPlayAgain.disabled = !host;
      ui.btnPlayAgain.title = host ? '' : 'Solo el anfitrión puede iniciar otra partida';
    }
    const goNote = document.getElementById('go-note');
    if (goNote) {
      goNote.textContent = host
        ? 'Si no eliges nada, todos vuelven a la sala en 30 s.'
        : `${hostName || 'El anfitrión'} decide si se juega otra (todos vuelven a la sala en 30 s).`;
    }
  }

  /** Banner con la URL LAN para que otros equipos de la red se unan. */
  function showNetworkInfo(info) {
    if (ui.lanBanner && info.lanUrls && info.lanUrls.length > 0) {
      setIconText(ui.lanBanner, 'globe', `LAN: ${info.lanUrls[0]}`);
      ui.lanBanner.title = info.publicUrl
        ? `Red local: ${info.lanUrls[0]}  ·  Internet: ${info.publicUrl}`
        : 'Comparte esta dirección con quienes estén en tu red Wi-Fi para jugar juntos';
      ui.lanBanner.classList.remove('hidden');
    }
  }

  /** Ya dentro de la sala (el lobby principal se muestra desde el arranque; esto marca que hay conexión). */
  function showWaitingRoom() {
    ui.lobbyScreen.classList.add('is-online');
  }

  /** Refleja el estado del lobby enviado por el servidor. */
  function renderLobbyState(data) {
    lastLobbyState = data;
    ui.lobbyCount.textContent = String(data.players.length);
    hostId = data.hostId || null;
    hostName = data.players.find((p) => p.id === hostId)?.name || '';
    applyHostControls();

    if (ui.botDifficultySelect && data.botDifficulty) {
      ui.botDifficultySelect.value = data.botDifficulty;
    }
    if (ui.botCountSelect && typeof data.botCount === 'number') {
      const optExists = Array.from(ui.botCountSelect.options).some(
        (o) => Number(o.value) === data.botCount
      );
      if (optExists) ui.botCountSelect.value = String(data.botCount);
    }
    if (ui.aircraftTypeSelect && data.aircraftType) {
      ui.aircraftTypeSelect.value = data.aircraftType;
    }

    if (data.countdown != null) {
      ui.lobbyCountdown.textContent = `Despegue automático en ${data.countdown}s...`;
    } else {
      ui.lobbyCountdown.textContent =
        !isSelfHost()
          ? `Esperando a que el anfitrión (${hostName || '...'}) inicie la partida. Mientras tanto, visita la Armería.`
          : data.players.length >= 2
          ? '¡Sala lista! Inicia la partida o espera más jugadores en tu red Wi-Fi / LAN.'
          : 'Elige la cantidad de Bots IA o comparte la dirección LAN para jugar con amigos.';
    }

    ui.lobbyPlayersList.innerHTML = '';
    for (const p of data.players) {
      const li = document.createElement('li');
      li.className = 'player-chip';
      const dotColor = AVATAR_COLORS[p.colorIdx % AVATAR_COLORS.length];
      li.innerHTML = `
        <span class="chip-dot" style="background:${dotColor}"></span>
        <span>${escapeHtml(p.name)}</span>
        <span class="chip-tag">${p.isBot ? 'BOT IA' : p.id === getSelfId() ? 'TÚ' : 'LAN'}${p.id === hostId ? ` ${iconSvg('crown')}` : ''}</span>
        ${
          isSelfHost() && !p.isBot && p.id !== getSelfId()
            ? `<span class="chip-actions">
                <button type="button" class="chip-btn" data-act="host" data-id="${escapeHtml(p.id)}" title="Dar el liderazgo de la sala a ${escapeHtml(p.name)}">${iconSvg('crown')} Líder</button>
                <button type="button" class="chip-btn chip-btn-danger${confirmKickId === p.id ? ' confirm' : ''}" data-act="kick" data-id="${escapeHtml(p.id)}" title="Expulsar a ${escapeHtml(p.name)} de la sala">${confirmKickId === p.id ? '¿Seguro?' : '✕ Expulsar'}</button>
              </span>`
            : ''
        }
      `;
      ui.lobbyPlayersList.appendChild(li);
    }
  }

  /** Título, campeón y ranking de la pantalla final. */
  /**
   * Pantalla final (estilo lobby): puesto, bajas, experiencia ganada y nivel, más la clasificación.
   * @param {object} data GAME_OVER del servidor
   * @param {boolean} iWon
   * @param {{ placement: number, total: number, kills: number, xp: {total:number, game:number, kills:number, win:number},
   *   before: {level:number, progress:number}, after: {level:number, progress:number} }} [me]
   */
  function renderGameOver(data, iWon, me) {
    const $ = (id) => document.getElementById(id);
    const kicker = $('gameover-kicker');
    if (kicker) kicker.textContent = iWon ? 'Victoria' : 'Fin de la partida';
    ui.gameoverScreen.classList.toggle('go-won', iWon);
    if (data.teams) {
      // Modo Equipos: gana o pierde todo el bando; el marcador de rondas en lugar del puesto
      const { winner, score, labels } = data.teams;
      ui.gameoverTitle.textContent = !winner ? 'EMPATE' : iWon ? '¡TU EQUIPO GANÓ!' : 'TU EQUIPO PERDIÓ';
      ui.gameoverWinner.textContent = winner
        ? `${data.winnerName} gana ${score[winner]}–${score[winner === 'A' ? 'B' : 'A']} (${labels.A} ${score.A} · ${labels.B} ${score.B})`
        : `${labels.A} ${score.A} · ${labels.B} ${score.B}`;
    } else {
      ui.gameoverTitle.textContent = iWon ? '¡CAMPEÓN DEL COCORA!' : me?.placement ? `QUEDASTE #${me.placement}` : 'PARTIDA FINALIZADA';
      ui.gameoverWinner.textContent = iWon
        ? `Último en pie con ${data.winnerKills} bajas`
        : `Campeón: ${data.winnerName} (${data.winnerKills} bajas)`;
    }

    if (me) {
      $('go-place').textContent = `#${me.placement}`;
      $('go-place-of').textContent = `de ${me.total}`;
      $('go-kills').textContent = String(me.kills);
      $('go-xp').textContent = `+${me.xp.total}`;
      const parts = [`partida +${me.xp.game}`];
      if (me.xp.kills) parts.push(`bajas +${me.xp.kills}`);
      if (me.xp.win) parts.push(`victoria +${me.xp.win}`);
      $('go-xp-detail').textContent = parts.join(' · ');
      const up = me.after.level > me.before.level;
      $('go-level').textContent = `NV. ${me.after.level}`;
      $('go-level-up').classList.toggle('hidden', !up);
      // La barra arranca donde estaba y se llena hasta el progreso nuevo (desde 0 si subió de nivel)
      const fill = $('go-level-fill');
      fill.style.transition = 'none';
      fill.style.width = `${Math.round((up ? 0 : me.before.progress) * 100)}%`;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          fill.style.transition = '';
          fill.style.width = `${Math.round(me.after.progress * 100)}%`;
        })
      );
    }

    ui.gameoverRanking.innerHTML = '';
    for (const row of data.ranking || []) {
      const tr = document.createElement('tr');
      const self = row.id === getSelfId();
      if (self) tr.className = 'go-self';
      tr.innerHTML = `
        <td><strong>${escapeHtml(row.placement)}</strong></td>
        <td>${iconSvg(row.isBot ? 'bot' : 'user')} ${escapeHtml(row.name)}${self ? ' <em>(Tú)</em>' : ''}${row.team ? ` <span class="go-team" style="color:${row.team === 'A' ? TEAMS.A.color : TEAMS.B.color}">● ${escapeHtml(row.team === 'A' ? TEAMS.A.label : TEAMS.B.label)}</span>` : ''}</td>
        <td><strong>${escapeHtml(row.kills)}</strong></td>
      `;
      ui.gameoverRanking.appendChild(tr);
    }

    applyHostControls();
    ui.gameoverScreen.classList.remove('hidden');
  }

  /**
   * Conecta botones y selectores del lobby con la red y el audio.
   * @param {object} deps
   * @param {object} deps.audio SoundEngine (se inicializa con el primer gesto del usuario)
   * @param {object} deps.net NetworkManager
   * @param {(nickname: string) => void} deps.onNickname recibe el apodo elegido
   * @param {{ open: () => void }} [deps.armory] armería (apariencia de armas)
   */
  function bindControls({ audio, net, onNickname, armory, onPlayAgain, onLeaveToLobby }) {
    ui.btnArmory?.addEventListener('click', () => {
      audio.init();
      armory?.open();
    });
    // Entrar a la sala (al arrancar) o cambiar de apodo (volver a entrar con el nuevo: el servidor reemplaza la
    // ficha del mismo jugador). Sin apodo se inventa uno de arriero.
    let joinedAs = null;
    function submitJoinLobby({ silent = false } = {}) {
      if (!silent) audio.init();
      const raw = ui.nicknameInput.value.trim();
      const myNickname = raw || `Arriero_${Math.floor(100 + Math.random() * 899)}`;
      ui.nicknameInput.value = myNickname;
      if (myNickname === joinedAs) return;
      joinedAs = myNickname;
      onNickname(myNickname);
      net.joinLobby(myNickname);
    }
    autoJoin = (savedName) => {
      ui.nicknameInput.value = savedName || '';
      submitJoinLobby({ silent: true });
    };

    ui.btnJoin.addEventListener('click', () => {
      submitJoinLobby();
      ui.nicknameInput.blur();
    });
    ui.nicknameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        submitJoinLobby();
        ui.nicknameInput.blur();
      } else if (e.key === 'Escape') {
        ui.nicknameInput.value = joinedAs || '';
        ui.nicknameInput.blur();
      }
    });
    ui.nicknameInput.addEventListener('blur', () => {
      if (ui.nicknameInput.value.trim() && ui.nicknameInput.value.trim() !== joinedAs) submitJoinLobby();
    });

    function sendBotConfigFromSelectors() {
      audio.init();
      const botDifficulty = ui.botDifficultySelect?.value || 'easy';
      const botCount = Number(ui.botCountSelect?.value ?? 6);
      const aircraftType = ui.aircraftTypeSelect?.value || 'auto';
      net.configureBots({ botDifficulty, botCount, aircraftType });
    }

    ui.botDifficultySelect?.addEventListener('change', sendBotConfigFromSelectors);
    ui.botCountSelect?.addEventListener('change', sendBotConfigFromSelectors);
    ui.aircraftTypeSelect?.addEventListener('change', sendBotConfigFromSelectors);

    ui.btnAddBot.addEventListener('click', () => {
      audio.init();
      net.addBot();
    });

    ui.btnClearBots.addEventListener('click', () => {
      audio.init();
      if (ui.botCountSelect) ui.botCountSelect.value = '0';
      net.clearBots();
    });

    ui.btnStartSolo.addEventListener('click', () => {
      audio.init();
      const botDifficulty = ui.botDifficultySelect?.value || 'easy';
      const selectedBots = Math.max(1, Number(ui.botCountSelect?.value || 6));
      const aircraftType = ui.aircraftTypeSelect?.value || 'auto';
      net.startGame({ autoFillBots: true, botCount: selectedBots, botDifficulty, aircraftType });
    });

    ui.btnStartPractice?.addEventListener('click', () => {
      audio.init();
      const aircraftType = ui.aircraftTypeSelect?.value || 'auto';
      net.startGame({ practice: true, botCount: 0, aircraftType });
    });

    ui.btnStartTeams?.addEventListener('click', () => {
      audio.init();
      net.startGame({ teams: true });
    });

    ui.btnStartMatch.addEventListener('click', () => {
      audio.init();
      const botDifficulty = ui.botDifficultySelect?.value || 'easy';
      const botCount = Number(ui.botCountSelect?.value ?? 6);
      const aircraftType = ui.aircraftTypeSelect?.value || 'auto';
      net.startGame({ autoFillBots: false, botCount, botDifficulty, aircraftType });
    });

    ui.btnBackLobby.addEventListener('click', () => {
      audio.init();
      if (isSelfHost()) net.resetLobby();
      else onLeaveToLobby?.(); // solo este jugador: la sala vuelve para todos cuando el anfitrión decida
    });
    ui.btnPlayAgain?.addEventListener('click', () => {
      audio.init();
      if (!isSelfHost()) return;
      onPlayAgain?.();
      net.resetLobby();
    });

    function handleToggleMute() {
      const muted = audio.toggleMute();
      setIconText(ui.btnMute, muted ? 'volume-x' : 'volume-2', muted ? 'Silencio' : 'Audio');
    }

    ui.btnMute.addEventListener('click', handleToggleMute);
    window.addEventListener('keydown', (e) => {
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'SELECT') return;
      if (mapKey(e.code) === 'KeyM') handleToggleMute();
    });
  }

  // El servidor reparte el estado del lobby ANTES de confirmar al jugador su id (lobby_joined): al recibirlo hay que
  // volver a evaluar si es el anfitrión; si no, un anfitrión solo en la sala veía sus controles desactivados.
  // Se redibuja el último estado completo (no solo los controles) para que también la ficha propia diga «TÚ» en vez
  // de «LAN» y el texto de la sala sea el del anfitrión, que antes quedaban mal hasta que entraba otro humano.
  let autoJoin = () => {};
  function refreshHostControls() {
    if (lastLobbyState) renderLobbyState(lastLobbyState);
    else applyHostControls();
  }

  return {
    showNetworkInfo,
    showWaitingRoom,
    renderLobbyState,
    renderGameOver,
    bindControls,
    refreshHostControls,
    /** ¿Este jugador es el anfitrión? (solo él puede terminar la partida para todos) */
    isHost: () => isSelfHost(),
    /** Entra a la sala con el apodo guardado (o uno inventado) sin esperar a que el jugador lo escriba. */
    autoJoin: (savedName) => autoJoin(savedName)
  };
}
