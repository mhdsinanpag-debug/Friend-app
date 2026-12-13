import { readFile } from 'node:fs/promises'
import pg from 'pg'

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('Set DATABASE_URL before initializing the schema')
const client = new pg.Client({ connectionString })
const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
await client.connect()
try {
  await client.query('BEGIN')
  await client.query('SELECT pg_advisory_xact_lock($1)', [193246407])
  await client.query(schema)
  await client.query('COMMIT')
  console.log('Friends database schema is ready.')
} catch (error) {
  await client.query('ROLLBACK')
  throw error
} finally {
  await client.end()
}
