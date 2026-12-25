// Imita lo que hace Supabase: Postgres + POST /rest/v1/rpc/<función> con el rol anon.
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'

export async function openDb(dir) {
  const db = new PGlite(dir)
  await db.exec(`do $$ begin create role anon; create role authenticated; exception when duplicate_object then null; end $$;`)
  await db.exec(readFileSync(new URL('../supabase.sql', import.meta.url), 'utf8'))
  const rpc = (fn, args = {}) => {
    if (!/^\w+$/.test(fn) || !Object.keys(args).every(k => /^\w+$/.test(k))) throw new Error('Petición no válida')
    const keys = Object.keys(args)
    const sql = `select ${fn}(${keys.map((k, i) => `${k} => $${i + 1}`)}) as r`
    return db.transaction(async tx => {
      await tx.exec('set local role anon')
      return (await tx.query(sql, keys.map(k => args[k]))).rows[0].r
    })
  }
  return { db, rpc }
}
