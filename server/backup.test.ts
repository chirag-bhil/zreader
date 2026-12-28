import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { createBackup } from './backup.ts'
import { closeDb, initDb } from './db.ts'

afterEach(() => closeDb())

describe('backup secret handling', () => {
  it('redacts the stored AI key from the database snapshot', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-backup-'))
    const db = initDb(dataDir)
    db.setSetting('ai', JSON.stringify({
      provider: 'custom',
      baseUrl: 'https://provider.example/v1',
      model: 'model-1',
      apiKey: 'super-secret-key',
    }))

    let backupPath = ''
    try {
      const result = await createBackup(dataDir)
      backupPath = result.path
      const entries = unzipSync(new Uint8Array(await readFile(backupPath)))
      const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']!)) as Record<string, unknown>
      expect(manifest).toMatchObject({ app: 'zreader', version: 2, secretsRedacted: true })

      const snapshotPath = path.join(dataDir, 'snapshot.db')
      await writeFile(snapshotPath, entries['zreader.db'])
      const snapshot = new DatabaseSync(snapshotPath, { readOnly: true })
      try {
        const row = snapshot.prepare('SELECT value FROM app_settings WHERE key = ?').get('ai') as { value: string }
        expect(JSON.parse(row.value)).toMatchObject({ apiKey: '' })
      } finally {
        snapshot.close()
      }
    } finally {
      closeDb()
      if (backupPath) await rm(backupPath, { force: true })
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
