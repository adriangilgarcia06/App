import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openDb } from './db.mjs'

const { db, rpc } = await openDb()
const { token: ana, code } = await rpc('create_league', { p_name: 'Nochevieja', p_player: 'Ana', p_pin: '1234', p_coin: 'uvas', p_initial: 1000 })
const { token: leo } = await rpc('join_league', { p_code: code.toLowerCase(), p_player: 'Leo', p_pin: '1111' })
const state = t => rpc('get_state', { p_token: t })
const player = async name => (await state(ana)).players.find(p => p.name === name)
const market = async (kind = 'yesno', odds = [2.5, 1.4], by = ana, closes = null) => {
  const id = await rpc('create_market', { p_token: by, p_question: '¿Se lía?', p_kind: kind, p_options: odds.map((o, i) => ({ label: 'Op' + i, odds: o })), p_closes_at: closes })
  return (await state(ana)).markets.find(m => m.id === id)
}
const bet = (t, o, s) => rpc('place_bet', { p_token: t, p_option: o.id, p_stake: s })
const act = (t, m, a, w = []) => rpc('set_market', { p_token: t, p_market: m.id, p_action: a, p_winners: w.map(o => o.id) })

test('apostar, ganar, deshacer y anular cuadran el saldo', async () => {
  const m = await market()
  await bet(leo, m.options[0], 101)
  await bet(ana, m.options[1], 100)
  assert.deepEqual([(await player('Leo')).balance, (await player('Leo')).inplay], [899, 101])
  await act(ana, m, 'resolve', [m.options[0]])
  assert.equal((await player('Leo')).balance, 899 + 252) // 101 × 2,5 redondeado hacia abajo
  assert.equal((await player('Ana')).balance, 900)
  await act(ana, m, 'undo')
  assert.equal((await player('Leo')).balance, 899)
  await assert.rejects(bet(leo, m.options[0], 1), /cerrada/)
  await act(ana, m, 'void')
  assert.deepEqual([(await player('Leo')).balance, (await player('Ana')).balance], [1000, 1000])
})

test('no se puede apostar sin saldo, en negativo ni fuera de plazo', async () => {
  const m = await market()
  await assert.rejects(bet(leo, m.options[0], 1001), /saldo/)
  await assert.rejects(bet(leo, m.options[0], -5), /al menos 1/)
  await db.query(`update markets set closes_at = now() - interval '1 minute' where id = $1`, [m.id])
  assert.equal((await state(leo)).markets.find(x => x.id === m.id).status, 'closed')
  await assert.rejects(bet(leo, m.options[0], 5), /cerrada/)
  await act(ana, m, 'open')
  await bet(leo, m.options[0], 1000)
  await assert.rejects(bet(leo, m.options[0], 1), /saldo/)
  await act(ana, m, 'void')
})

test('varias ganadoras solo en el tipo multi', async () => {
  const s = await market('single', [2, 3, 4])
  await assert.rejects(act(ana, s, 'resolve', s.options.slice(0, 2)), /una opción/)
  await assert.rejects(act(ana, s, 'resolve', []), /una opción/)
  await act(ana, s, 'void')
  const m = await market('multi', [2, 3, 4])
  await bet(leo, m.options[0], 100); await bet(leo, m.options[1], 100); await bet(leo, m.options[2], 100)
  await assert.rejects(act(ana, m, 'resolve', [s.options[0]]), /no es de esta/)
  await act(ana, m, 'resolve', m.options.slice(0, 2))
  assert.equal((await player('Leo')).balance, 1000 - 300 + 500)
  await act(ana, m, 'undo'); await act(ana, m, 'void')
})

test('solo los árbitros validan; el creador puede cerrar la suya', async () => {
  const m = await market('yesno', [2, 2], leo)
  await assert.rejects(act(leo, m, 'resolve', [m.options[0]]), /árbitros/)
  await assert.rejects(act(leo, m, 'void'), /árbitros/)
  await act(leo, m, 'close')
  await assert.rejects(act(leo, m, 'open'), /árbitros/)
  await assert.rejects(rpc('finish_league', { p_token: leo, p_finished: true }), /árbitros/)
  await assert.rejects(rpc('set_player', { p_token: leo, p_player: (await player('Ana')).id, p_action: 'kick' }), /árbitros/)
  await act(ana, m, 'void')
})

test('valida cuotas y opciones', async () => {
  for (const odds of [[1, 2], [51, 2], [-2, 2], ['x', 2], [2]]) await assert.rejects(market('single', odds))
  await assert.rejects(market('yesno', [2, 3, 4]), /dos opciones/)
})

test('PIN: recupera sesión, rechaza y bloquea tras 5 fallos', async () => {
  const join = pin => rpc('join_league', { p_code: code, p_player: 'LEO', p_pin: pin })
  assert.equal((await join('1111')).token, leo)
  for (let i = 0; i < 5; i++) assert.match((await join('9999')).error, /PIN/)
  assert.match((await join('1111')).error, /Demasiados/)
  const { pin } = await rpc('set_player', { p_token: ana, p_player: (await player('Leo')).id, p_action: 'reset_pin' })
  assert.equal((await join(pin)).token, leo)
})

test('una liga no puede tocar otra, y las tablas no se leen desde fuera', async () => {
  const { token: eva } = await rpc('create_league', { p_name: 'Otra', p_player: 'Eva', p_pin: '0000', p_coin: 'puntos', p_initial: 50 })
  const m = await market()
  await assert.rejects(bet(eva, m.options[0], 5), /no existe/)
  await assert.rejects(act(eva, m, 'void'), /no existe/)
  await assert.rejects(rpc('porra_balance', { p_player: (await player('Ana')).id }), /permission denied/)
  await assert.rejects(state('00000000-0000-0000-0000-000000000000'), /SESION/)
  for (const t of ['leagues', 'players', 'markets', 'options', 'bets'])
    await assert.rejects(db.transaction(async tx => { await tx.exec('set local role anon'); await tx.query(`select * from ${t}`) }), /permission denied/)
  assert.ok(!JSON.stringify(await state(leo)).includes(ana))
})

test('terminar devuelve lo pendiente y bloquea; el SQL se puede repetir', async () => {
  const m = await market()
  await bet(leo, m.options[0], 400)
  await rpc('finish_league', { p_token: ana, p_finished: true })
  assert.equal((await player('Leo')).balance, 1000)
  await assert.rejects(market(), /terminado/)
  await assert.rejects(rpc('join_league', { p_code: code, p_player: 'Tarde', p_pin: '1234' }), /terminado/)
  await db.exec(readFileSync(new URL('../supabase.sql', import.meta.url), 'utf8'))
  await rpc('finish_league', { p_token: ana, p_finished: false })
  assert.equal((await state(ana)).players.length, 2)
})
