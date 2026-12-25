'use strict'

// ---------- Utilidades ----------
const $ = (s, el = document) => el.querySelector(s)
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const num = n => Number(n).toLocaleString('es-ES', { useGrouping: 'always' })
const odd = n => Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const parseNum = s => Number(String(s).trim().replace(',', '.'))
// Igual que en el servidor: redondeo hacia abajo, en céntimos para no arrastrar decimales.
const payout = (stake, odds) => Math.floor(stake * Math.round(odds * 100) / 100)
const store = {
  get: () => { try { return JSON.parse(localStorage.getItem('porra')) || [] } catch { return [] } },
  set: v => localStorage.setItem('porra', JSON.stringify(v))
}
const KINDS = { yesno: 'Sí o no', single: 'Gana una opción', overunder: 'Más o menos', multi: 'Pueden cumplirse varias' }

let token = null, state = null, tab = 'bets', seq = 0, offline = false, lastHtml = ''
const openDetails = new Set()
const dialog = $('#dialog')

function toast(text) {
  const t = $('#toast')
  t.textContent = text
  t.classList.add('on')
  clearTimeout(toast.timer)
  toast.timer = setTimeout(() => t.classList.remove('on'), 3500)
}

async function rpc(fn, args) {
  let res
  try {
    res = await fetch(`${PORRA.url.replace(/\/+$/, '')}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: PORRA.key },
      body: JSON.stringify(args)
    })
  } catch { throw Object.assign(new Error('No hay conexión. Prueba otra vez.'), { network: true }) }
  const text = await res.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { /* respuesta que no es JSON */ }
  if (!res.ok) throw new Error(data?.message || `El servidor no responde bien (${res.status})`)
  if (data?.error) throw new Error(data.error)
  return data
}

// ---------- Datos ----------
async function refresh() {
  if (!token) return
  const mine = ++seq, forToken = token
  try {
    const next = await rpc('get_state', { p_token: forToken })
    if (mine !== seq || forToken !== token) return // ya hay una respuesta más nueva en camino
    state = next
    offline = false
  } catch (e) {
    if (mine !== seq || forToken !== token) return
    if (e.message === 'SESION') {
      store.set(store.get().filter(s => s.token !== forToken))
      leave()
      return toast('Ya no estás en esa liga')
    }
    offline = true
  }
  render()
}

function enter(session) {
  store.set([session, ...store.get().filter(s => s.token !== session.token)])
  token = session.token
  state = null
  tab = 'bets'
  history.replaceState(null, '', location.pathname)
  render()
  return refresh()
}
function leave() {
  token = state = null
  if (dialog.open) dialog.close()
  render()
}

const me = () => state.players.find(p => p.id === state.me)
const nameOf = id => state.players.find(p => p.id === id)?.name ?? 'Alguien que se fue'
const findOption = id => {
  for (const m of state.markets) for (const o of m.options) if (o.id === id) return { m, o }
}
const isLive = m => m.status === 'open' || m.status === 'closed'
const coins = n => `${num(n)} ${esc(state.league.coin)}`

function when(iso) {
  const d = new Date(iso)
  const time = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? time
    : `${d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}, ${time}`
}

// ---------- Pantallas ----------
function render() {
  let html
  if (!PORRA.url || !PORRA.key) html = viewSetup()
  else if (!token) html = viewHome()
  else if (!state) html = `<main class="wrap"><p class="empty soft">${offline ? 'No hay conexión. Reintentando…' : 'Cargando la liga…'}</p><button class="link" data-act="leave">Volver al inicio</button></main>`
  else html = viewLeague()
  if (html === lastHtml) return // no tocar la pantalla si nada ha cambiado
  lastHtml = html
  $('#app').innerHTML = html
}

const cover = `<div class="cover"><div class="wrap"><img src="icon.svg" alt=""><h1>La Porra</h1>
  <p>Apostad entre vosotros a lo que va a pasar esta noche. Aquí no se juega dinero.</p></div></div>`

const viewSetup = () => `${cover}<main class="wrap"><div class="card stack"><h2>Falta conectar la base de datos</h2>
  <p>Sigue los pasos del README y rellena <b>config.js</b> con los datos de tu proyecto de Supabase.</p></div></main>`

function viewHome() {
  const code = new URLSearchParams(location.search).get('liga') || ''
  const sessions = store.get()
  return `${cover}<main class="wrap">
    ${sessions.length ? `<h2 class="section">Tus ligas</h2><ul class="list">${sessions.map(s => `<li>
      <div class="grow"><b>${esc(s.league)}</b><div class="soft small">Juegas como ${esc(s.player)}</div></div>
      <button class="btn main slim" data-act="resume" data-id="${esc(s.token)}">Entrar</button></li>`).join('')}</ul>` : ''}
    <form class="card" data-form="join"><h2>${code ? 'Te han invitado a una liga' : 'Unirme a una liga'}</h2>
      <label>Código de la liga<input name="code" required maxlength="5" autocapitalize="characters" autocomplete="off" value="${esc(code)}"></label>
      <label>Tu nombre<input name="player" required maxlength="20" autocomplete="given-name"></label>
      <label>PIN de 4 números<input name="pin" required inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" title="4 números"></label>
      <p class="soft small">Invéntate un PIN. Si entras desde otro móvil, usa el mismo nombre y PIN.</p>
      <p class="err" role="alert"></p><button class="btn main wide">Entrar en la liga</button></form>
    <button class="btn wide" data-act="new-league">Crear una liga nueva</button></main>`
}

function viewLeague() {
  const { league } = state, p = me()
  const body = { bets: viewMarkets, mine: viewMine, table: viewTable, league: viewInfo }[tab]()
  const tabs = { bets: 'Apuestas', mine: 'Las mías', table: 'Ranking', league: 'Liga' }
  return `<header><div class="wrap"><h1>${esc(league.name)}</h1>
      <div class="wallet"><b class="num">${num(p.balance)}</b><div>${esc(league.coin)}${p.inplay ? `, ${num(p.inplay)} en juego` : ''}</div></div></div></header>
    ${offline ? '<div id="offline">Sin conexión. Reintentando…</div>' : ''}
    <main class="wrap">${body}</main>
    <nav><div class="wrap">${Object.entries(tabs).map(([k, v]) =>
      `<button data-act="tab" data-id="${k}" ${k === tab ? 'aria-current="page"' : ''}>${v}</button>`).join('')}</div></nav>`
}

function viewMarkets() {
  const groups = [
    ['', state.markets.filter(m => m.status === 'open')],
    ['Cerradas, esperando resultado', state.markets.filter(m => m.status === 'closed')],
    ['Terminadas', state.markets.filter(m => !isLive(m))]
  ]
  const done = state.league.finished
  return `${done ? champion() : '<button class="btn main wide" data-act="new-market" style="margin-bottom:14px">Crear una apuesta</button>'}
    ${state.markets.length ? '' : `<div class="empty"><h2>Todavía no hay apuestas</h2><p class="soft">Estrena la liga con algo jugoso: «¿Claudia se lía con alguien?»</p></div>`}
    ${groups.map(([title, ms]) => ms.length ? (title ? `<h2 class="section">${title}</h2>` : '') + ms.map(marketCard).join('') : '').join('')}`
}

function marketCard(m) {
  const admin = me().admin && !state.league.finished
  const bets = state.bets.filter(b => m.options.some(o => o.id === b.option))
  const status = m.status === 'open' ? (m.closes_at ? `Cierra: ${when(m.closes_at)}` : 'Abierta')
    : { closed: 'Cerrada', resolved: 'Resuelta', void: 'Anulada, apuestas devueltas' }[m.status]
  const two = m.options.length === 2 && m.options.every(o => o.label.length <= 14)
  let judge = ''
  if (admin && isLive(m)) judge = `<button class="btn slim" data-act="resolve" data-id="${m.id}">Poner resultado</button>
    ${m.status === 'open' ? `<button class="btn slim" data-act="close" data-id="${m.id}">Cerrar</button>` : `<button class="btn slim" data-act="open" data-id="${m.id}">Reabrir</button>`}
    <button class="btn slim bad" data-act="void" data-id="${m.id}">Anular</button>`
  else if (admin) judge = `<button class="btn slim" data-act="undo" data-id="${m.id}">Deshacer resultado</button>`
  else if (m.by === state.me && m.status === 'open') judge = `<button class="btn slim" data-act="close" data-id="${m.id}">Cerrar apuestas</button>`
  return `<article class="card"><div class="meta"><span>De ${esc(nameOf(m.by))}</span><span>${status}</span></div>
    <h2>${esc(m.question)}</h2>${m.kind === 'multi' ? '<p class="soft small">Pueden cumplirse varias</p>' : ''}
    <div class="opts ${two ? 'two' : ''}">${m.options.map(o => {
      const cls = m.status === 'open' ? '' : m.status !== 'resolved' ? 'off' : o.won ? 'off won' : 'off lost'
      return `<button class="opt ${cls}" ${m.status === 'open' ? `data-act="bet" data-id="${o.id}"` : 'disabled'}><span>${esc(o.label)}${o.won ? ' ✓' : ''}</span><b>${odd(o.odds)}</b></button>`
    }).join('')}</div>
    ${bets.length ? `<details data-key="${m.id}" ${openDetails.has(m.id) ? 'open' : ''}><summary>${bets.length === 1 ? '1 apuesta' : `${bets.length} apuestas`}, ${coins(bets.reduce((s, b) => s + b.stake, 0))}</summary>
      <ul>${bets.map(b => `<li><span class="grow"><b>${esc(nameOf(b.player))}</b> a ${esc(m.options.find(o => o.id === b.option).label)}</span><span class="num">${num(b.stake)}</span></li>`).join('')}</ul></details>` : ''}
    ${judge ? `<div class="judge row">${judge}</div>` : ''}</article>`
}

function viewMine() {
  const mine = state.bets.filter(b => b.player === state.me).map(b => ({ ...b, ...findOption(b.option) }))
  if (!mine.length) return `<div class="empty"><h2>Aún no has apostado</h2><p class="soft">Tienes ${coins(me().balance)} para gastar.</p>
    <button class="btn main" data-act="tab" data-id="bets">Ver las apuestas</button></div>`
  const item = b => {
    const win = payout(b.stake, b.o.odds)
    const result = isLive(b.m) ? `${num(win)}<small class="soft">si aciertas</small>`
      : b.m.status === 'void' ? `${num(b.stake)}<small class="soft">devuelto</small>`
      : b.o.won ? `<span class="win">+${num(win - b.stake)}</span><small class="soft">acertada</small>`
      : `<span class="lose">−${num(b.stake)}</span><small class="soft">fallada</small>`
    return `<li><div class="grow"><div class="soft small">${esc(b.m.question)}</div><b>${esc(b.o.label)}</b>
      <div class="soft small num">${num(b.stake)} a cuota ${odd(b.o.odds)}</div></div><div class="pts num">${result}</div></li>`
  }
  const live = mine.filter(b => isLive(b.m)), done = mine.filter(b => !isLive(b.m))
  return (live.length ? `<h2 class="section" style="margin-top:4px">En juego</h2><ul class="list">${live.map(item).join('')}</ul>` : '') +
    (done.length ? `<h2 class="section">Resueltas</h2><ul class="list">${done.map(item).join('')}</ul>` : '')
}

const total = p => p.balance + p.inplay
const ranking = () => [...state.players].sort((a, b) => total(b) - total(a) || a.name.localeCompare(b.name))
const position = p => 1 + state.players.filter(x => total(x) > total(p)).length

function champion() {
  const top = state.players.filter(p => position(p) === 1)
  return `<div class="champ"><p>${top.length > 1 ? 'Empate en lo más alto' : 'Ha ganado la noche'}</p>
    <h2>${esc(top.map(p => p.name).join(' y '))}</h2><p>con ${coins(total(top[0]))}</p></div>`
}

function viewTable() {
  return `${state.league.finished ? champion() : ''}<ol class="list">${ranking().map(p => {
    const diff = total(p) - state.league.initial, pos = position(p)
    return `<li class="${pos === 1 ? 'first' : ''}"><span class="pos">${pos}</span><div class="grow"><b>${esc(p.name)}</b>${p.id === state.me ? ' (tú)' : ''}
      ${p.inplay ? `<div class="soft small num">${num(p.inplay)} en juego</div>` : ''}</div>
      <div class="pts num">${num(total(p))}<small class="soft">${diff > 0 ? '+' : diff < 0 ? '−' : ''}${num(Math.abs(diff))}</small></div></li>`
  }).join('')}</ol><p class="soft small">Cuenta el saldo más lo que cada uno tiene en juego. Todos empezaron con ${coins(state.league.initial)}.</p>`
}

function viewInfo() {
  const { league } = state, admin = me().admin
  return `<div class="card stack"><div><p class="soft">Código para entrar</p><p class="code">${esc(league.code)}</p></div>
      <button class="btn main wide" data-act="share">Invitar a gente</button></div>
    <h2 class="section">${state.players.length === 1 ? '1 jugador' : `${state.players.length} jugadores`}</h2>
    <ul class="list">${state.players.map(p => `<li><div class="grow"><b>${esc(p.name)}</b>${p.id === state.me ? ' (tú)' : ''}
      ${p.admin ? '<div class="soft small">Árbitro</div>' : ''}</div>
      ${admin && p.id !== state.me ? `<button class="btn slim" data-act="player" data-id="${p.id}">Gestionar</button>` : ''}</li>`).join('')}</ul>
    <p class="soft small">Los árbitros ponen los resultados y pueden anular apuestas. Cualquiera puede crearlas.</p>
    <div class="stack" style="margin-top:18px">
    ${admin ? (league.finished ? '<button class="btn wide" data-act="reopen-league">Reabrir la liga</button>'
      : '<button class="btn wide" data-act="finish">Terminar y ver quién gana</button>') : ''}
    <button class="link" data-act="leave">Cambiar de liga</button></div>`
}

// ---------- Ventanas ----------
function openDialog(html) {
  dialog.innerHTML = html
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
}
const CANCEL = '<button type="button" class="btn wide" data-act="cancel">Cancelar</button>'

// Ventana de confirmación; run se ejecuta si se acepta.
let confirmRun = null
function ask(title, text, button, run) {
  confirmRun = run
  openDialog(`<form data-form="confirm"><h2>${title}</h2><p>${text}</p><p class="err" role="alert"></p>
    <button class="btn main wide">${button}</button>${CANCEL}</form>`)
}

function dialogLeague() {
  openDialog(`<form data-form="league"><h2>Crear una liga</h2>
    <label>Nombre de la liga<input name="name" required maxlength="40" placeholder="Nochevieja en casa de la abuela"></label>
    <label>Tu nombre<input name="player" required maxlength="20" autocomplete="given-name"></label>
    <label>PIN de 4 números<input name="pin" required inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" title="4 números"></label>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <label>Moneda<input name="coin" required maxlength="15" value="uvas"></label>
      <label>Saldo inicial<input name="initial" required type="number" inputmode="numeric" min="10" max="1000000" value="1000"></label></div>
    <p class="soft small">Tú serás el árbitro: pondrás los resultados. Luego puedes nombrar a más.</p>
    <p class="err" role="alert"></p><button class="btn main wide">Crear la liga</button>${CANCEL}</form>`)
}

function dialogMarket() {
  openDialog(`<form data-form="market"><h2>Crear una apuesta</h2>
    <label>Tipo<select name="kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
    <label>¿Qué va a pasar?<input name="question" required maxlength="140" autocomplete="off"></label>
    <div id="opts" class="stack"></div>
    <label>Hora de cierre (opcional)<input name="closes" type="datetime-local"></label>
    <p class="soft small">Cuota 3,00 significa que quien apueste 100 se lleva 300. Cuanto más improbable, más alta.</p>
    <p class="err" role="alert"></p><button class="btn main wide">Publicar la apuesta</button>${CANCEL}</form>`)
  drawOptions('yesno')
}
const oddsInput = v => `<input name="odds" required inputmode="decimal" aria-label="Cuota" placeholder="Cuota" value="${v}" autocomplete="off">`
const optionRow = () => `<div class="optrow"><input name="label" required maxlength="40" aria-label="Opción" placeholder="Opción" autocomplete="off">${oddsInput('')}
  <button type="button" data-act="del-option" aria-label="Quitar opción">×</button></div>`
function drawOptions(kind) {
  const fixed = (label, text) => `<div class="optrow fixed"><span data-label="${label}">${text}</span>${oddsInput('2,00')}</div>`
  $('[name=question]', dialog).placeholder = {
    yesno: '¿Claudia se lía con alguien?', single: '¿Quién se duerme primero?',
    overunder: '¿Cuántas copas rompemos?', multi: '¿Quién acaba cantando?'
  }[kind]
  $('#opts').innerHTML = kind === 'yesno' ? fixed('Sí', 'Sí') + fixed('No', 'No')
    : kind === 'overunder' ? `<label>Límite<input name="line" required inputmode="decimal" value="2,5" autocomplete="off"></label>${fixed('Más de', 'Más del límite')}${fixed('Menos de', 'Menos del límite')}`
    : `<div id="rows" class="stack" style="gap:8px">${optionRow()}${optionRow()}</div><button type="button" class="btn slim" data-act="add-option">Añadir opción</button>
       ${kind === 'single' ? '<p class="soft small">Si puede no ganar nadie, añade «Ninguno» como opción.</p>' : ''}`
}

function dialogBet(id) {
  const { m, o } = findOption(id), balance = me().balance
  if (balance < 1) return toast('Te has quedado sin saldo')
  openDialog(`<form data-form="bet" data-id="${id}" data-odds="${o.odds}"><div><p class="soft">${esc(m.question)}</p>
      <h2>${esc(o.label)}, a ${odd(o.odds)}</h2></div>
    <label>¿Cuánto apuestas? Tienes ${coins(balance)}
      <input class="stake num" name="stake" type="number" inputmode="numeric" required min="1" max="${balance}" step="1" value="${Math.min(balance, Math.max(1, Math.round(state.league.initial / 10)))}"></label>
    <div class="quick">${[[.1, '10 %'], [.25, '25 %'], [.5, '50 %'], [1, 'Todo']].map(([f, t]) =>
      `<button type="button" class="btn slim" data-act="quick" data-id="${Math.max(1, Math.floor(balance * f))}">${t}</button>`).join('')}</div>
    <div class="gain"><span>Si aciertas, te llevas</span><b class="num" id="gain"></b></div>
    <p class="err" role="alert"></p><button class="btn main wide">Apostar</button>${CANCEL}
    <p class="soft small">Una vez hecha, no se puede quitar.</p></form>`)
  updateGain()
}
function updateGain() {
  const f = $('form', dialog)
  $('#gain').textContent = num(payout(Math.max(0, Math.floor(f.stake.valueAsNumber || 0)), f.dataset.odds))
}

function dialogResolve(id) {
  const m = state.markets.find(x => x.id === id), multi = m.kind === 'multi'
  openDialog(`<form data-form="resolve" data-id="${id}"><div><p class="soft">${esc(m.question)}</p>
      <h2>${multi ? 'Marca todas las que se han cumplido' : '¿Qué ha pasado?'}</h2></div>
    ${m.options.map(o => `<label class="pick"><input type="${multi ? 'checkbox' : 'radio'}" name="win" value="${o.id}" ${multi ? '' : 'required'}>${esc(o.label)}</label>`).join('')}
    ${multi ? '<p class="soft small">Si no se ha cumplido ninguna, déjalas todas sin marcar.</p>' : ''}
    <p class="err" role="alert"></p><button class="btn main wide">Dar por válido</button>${CANCEL}</form>`)
}

function dialogPlayer(id) {
  const p = state.players.find(x => x.id === id)
  openDialog(`<div class="stack"><h2>${esc(p.name)}</h2>
    <button class="btn wide" data-act="${p.admin ? 'demote' : 'promote'}" data-id="${id}">${p.admin ? 'Quitar de árbitro' : 'Hacer árbitro'}</button>
    <button class="btn wide" data-act="reset_pin" data-id="${id}">Darle un PIN nuevo</button>
    <button class="btn wide bad" data-act="kick" data-id="${id}">Echar de la liga</button>${CANCEL}</div>`)
}

async function share() {
  const url = `${location.origin}${location.pathname}?liga=${state.league.code}`
  const text = `Entra en «${state.league.name}» en La Porra. Código: ${state.league.code}`
  try {
    if (navigator.share) await navigator.share({ title: 'La Porra', text, url })
    else { await navigator.clipboard.writeText(`${text}\n${url}`); toast('Invitación copiada') }
  } catch (e) {
    if (e.name !== 'AbortError') toast(`Pásales el código ${state.league.code}`)
  }
}

// ---------- Acciones ----------
const setMarket = (id, action, winners = []) =>
  rpc('set_market', { p_token: token, p_market: id, p_action: action, p_winners: winners })
const setPlayer = (id, action) => rpc('set_player', { p_token: token, p_player: id, p_action: action })

async function start(form, league, promise) {
  const { token: t, code } = await promise
  if (dialog.open) dialog.close()
  await enter({ token: t, code, league, player: form.player.value.trim() })
  // Al unirse no se conoce aún el nombre de la liga: se guarda al recibirlo.
  if (state) store.set(store.get().map(s => s.token === t ? { ...s, league: state.league.name, player: me().name } : s))
}

const forms = {
  join: f => start(f, f.code.value.toUpperCase(), rpc('join_league', { p_code: f.code.value, p_player: f.player.value, p_pin: f.pin.value })),
  league: async f => {
    await start(f, f.name.value, rpc('create_league', {
      p_name: f.elements.name.value, p_player: f.player.value, p_pin: f.pin.value, p_coin: f.coin.value, p_initial: f.initial.valueAsNumber
    }))
    tab = 'league'
    render()
  },
  market: async f => {
    const kind = f.kind.value
    const line = f.line && parseNum(f.line.value)
    if (f.line && !(line >= 0)) throw new Error('El límite tiene que ser un número')
    const options = [...f.querySelectorAll('.optrow')].map(r => {
      const fixed = $('[data-label]', r)
      const odds = parseNum($('[name=odds]', r).value)
      if (!(odds >= 1.01 && odds <= 50)) throw new Error('Las cuotas van de 1,01 a 50')
      return { odds, label: fixed ? fixed.dataset.label + (f.line ? ` ${line.toLocaleString('es-ES')}` : '') : $('[name=label]', r).value }
    })
    // Con un límite entero podría salir justo ese número y no ganaría nadie.
    if (f.line && Number.isInteger(line)) throw new Error(`Usa un límite con medio, como ${line},5, para que no haya empate`)
    await rpc('create_market', {
      p_token: token, p_question: f.question.value, p_kind: kind, p_options: options,
      p_closes_at: f.closes.value ? new Date(f.closes.value).toISOString() : null
    })
    return 'Apuesta publicada'
  },
  bet: async f => {
    await rpc('place_bet', { p_token: token, p_option: f.dataset.id, p_stake: f.stake.valueAsNumber })
    return 'Apuesta hecha. ¡Suerte!'
  },
  resolve: async f => {
    await setMarket(f.dataset.id, 'resolve', [...f.querySelectorAll(':checked')].map(i => i.value))
    return 'Resultado puesto y saldos repartidos'
  },
  confirm: () => confirmRun()
}

document.addEventListener('submit', async e => {
  const f = e.target, name = f.dataset.form
  if (!name) return
  e.preventDefault()
  const button = $('button.main', f), err = $('.err', f)
  if (button.disabled) return
  button.disabled = true
  err.textContent = ''
  try {
    const message = await forms[name](f)
    if (name !== 'join' && name !== 'league') {
      if (dialog.contains(f)) dialog.close()
      if (message) toast(message)
      await refresh()
    }
  } catch (ex) {
    err.textContent = ex.message === 'SESION' ? 'Ya no estás en esta liga' : ex.message
    refresh()
  } finally { button.disabled = false }
})

const actions = {
  tab: id => { tab = id; render(); scrollTo(0, 0) },
  resume: id => enter(store.get().find(s => s.token === id)),
  leave, share,
  cancel: () => dialog.close(),
  'new-league': dialogLeague,
  'new-market': dialogMarket,
  'add-option': () => {
    if ($('#rows').children.length >= 20) return toast('Máximo 20 opciones')
    $('#rows').insertAdjacentHTML('beforeend', optionRow())
    $('#rows').lastElementChild.firstElementChild.focus()
  },
  'del-option': (_, el) => $('#rows').children.length > 2 ? el.parentElement.remove() : toast('Hacen falta al menos dos'),
  quick: id => { $('form', dialog).stake.value = id; updateGain() },
  bet: dialogBet,
  resolve: dialogResolve,
  player: dialogPlayer,
  close: id => ask('¿Cerrar las apuestas?', 'Nadie podrá apostar más aquí.', 'Cerrar apuestas', () => setMarket(id, 'close')),
  open: id => ask('¿Reabrir las apuestas?', 'Todos podrán volver a apostar, así que hazlo solo si aún no se sabe el resultado. Se quita la hora de cierre.', 'Reabrir', () => setMarket(id, 'open')),
  void: id => ask('¿Anular la apuesta?', 'Cada uno recupera lo que apostó.', 'Anular y devolver', () => setMarket(id, 'void')),
  undo: id => ask('¿Deshacer el resultado?', 'La apuesta vuelve a estar pendiente y los saldos se recalculan. Si alguien ya se ha gastado lo ganado, puede quedarse en negativo.', 'Deshacer', () => setMarket(id, 'undo')),
  promote: id => ask('¿Hacer árbitro?', 'Podrá poner resultados, anular apuestas y echar a gente.', 'Hacer árbitro', async () => { await setPlayer(id, 'promote') }),
  demote: id => ask('¿Quitar de árbitro?', 'Seguirá jugando como los demás.', 'Quitar', async () => { await setPlayer(id, 'demote') }),
  kick: id => ask(`¿Echar a ${esc(nameOf(id))}?`, 'Se borran sus apuestas y su saldo. No se puede deshacer.', 'Echar', async () => { await setPlayer(id, 'kick') }),
  reset_pin: async id => {
    const { pin } = await setPlayer(id, 'reset_pin')
    openDialog(`<div class="stack"><h2>El PIN nuevo de ${esc(nameOf(id))}</h2><p class="code">${pin}</p>
      <p>Díselo para que pueda volver a entrar. No lo verás otra vez.</p><button class="btn main wide" data-act="cancel">Hecho</button></div>`)
  },
  finish: () => {
    const n = state.markets.filter(isLive).length
    ask('¿Terminar la liga?', `${n ? `${n === 1 ? 'Queda 1 apuesta sin resultado y se anulará' : `Quedan ${n} apuestas sin resultado y se anularán`}, devolviendo lo apostado. ` : ''}Se cierra el ranking y gana quien vaya primero.`,
      'Terminar la liga', async () => { await rpc('finish_league', { p_token: token, p_finished: true }); tab = 'table'; scrollTo(0, 0) })
  },
  'reopen-league': () => ask('¿Reabrir la liga?', 'Se podrá volver a apostar.', 'Reabrir', () => rpc('finish_league', { p_token: token, p_finished: false }))
}

document.addEventListener('click', async e => {
  if (e.target === dialog) return dialog.close()
  const el = e.target.closest('[data-act]')
  if (!el || el.disabled) return
  try { await actions[el.dataset.act](el.dataset.id, el) } catch (ex) { toast(ex.message) }
})
document.addEventListener('input', e => { if (e.target.name === 'stake') updateGain() })
document.addEventListener('change', e => { if (e.target.name === 'kind') drawOptions(e.target.value) })
document.addEventListener('toggle', e => {
  const key = e.target.dataset?.key
  if (key) openDetails[e.target.open ? 'add' : 'delete'](key)
}, true)

setInterval(() => { if (!document.hidden) refresh() }, 5000)
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })

// Si vienes de una invitación a otra liga, se muestra el formulario; si no, vuelves a la última.
const invited = new URLSearchParams(location.search).get('liga')?.toUpperCase()
const sessions = store.get()
const last = invited ? sessions.find(s => s.code === invited) : sessions[0]
if (last && PORRA.url) enter(last)
else render()
