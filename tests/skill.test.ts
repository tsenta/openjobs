import { equal, match, throws } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { installSkill } from '../src/skill.ts'

test('installs the packaged skill locally without replacing any instructions', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'openjobs-skills-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  for (const agent of ['codex', 'claude', 'cursor', 'openclaw']) {
    const result = installSkill(['install', agent], root)
    equal(result.changed, true)
    match(readFileSync(result.path, 'utf8'), /^---\nname: openjobs\n/)
    equal(result.files.length, 4)
    match(readFileSync(join(result.path, '..', 'references', 'evaluate.md'), 'utf8'), /openjobs record/)
    equal(installSkill(['install', agent], root).changed, false)
    writeFileSync(result.path, 'personal instructions')
    throws(() => installSkill(['install', agent], root), /differs/)
    equal(readFileSync(result.path, 'utf8'), 'personal instructions')
  }
  throws(() => installSkill(['install', '../elsewhere'], root), /Use openjobs/)
  if (process.platform !== 'win32') {
    rmSync(join(root, '.agents'), {recursive: true})
    symlinkSync(root, join(root, '.agents'))
    throws(() => installSkill(['install', 'codex'], root), /ordinary/)
  }
})

test('upgrades an unedited skill from an earlier release and adds its guides', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'openjobs-skills-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const dir = join(root, '.claude', 'skills', 'openjobs')
  mkdirSync(dir, {recursive: true})
  // The SKILL.md that 0.1.0 shipped, from this repository's history.
  let old: string
  try {
    old = execFileSync('git', ['show', '28593f9:skills/openjobs/SKILL.md'], {cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: 'pipe'})
  } catch {
    return t.skip('Needs the repository history, which a shallow clone lacks.')
  }
  writeFileSync(join(dir, 'SKILL.md'), old)
  const result = installSkill(['install', 'claude'], root)
  equal(result.upgraded, true)
  match(readFileSync(result.path, 'utf8'), /openjobs record/)
  // An edited guide is kept, and nothing else is written.
  writeFileSync(join(dir, 'references', 'tailor.md'), 'my own rules')
  writeFileSync(join(dir, 'SKILL.md'), old)
  throws(() => installSkill(['install', 'claude'], root), /differs: references\/tailor.md/)
  equal(readFileSync(join(dir, 'SKILL.md'), 'utf8'), old)
  rmSync(join(dir, 'references'), {recursive: true})
  // The SKILL.md that 0.1.2 shipped upgrades too.
  writeFileSync(join(dir, 'SKILL.md'), execFileSync('git', ['show', '0afaff4:skills/openjobs/SKILL.md'], {cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: 'pipe'}))
  equal(installSkill(['install', 'claude'], root).upgraded, true)
  // And the one 0.1.7 shipped.
  writeFileSync(join(dir, 'SKILL.md'), execFileSync('git', ['show', 'f8961dd:skills/openjobs/SKILL.md'], {cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: 'pipe'}))
  equal(installSkill(['install', 'claude'], root).upgraded, true)
  // And the one 0.1.11 shipped.
  writeFileSync(join(dir, 'SKILL.md'), execFileSync('git', ['show', 'd726496:skills/openjobs/SKILL.md'], {cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: 'pipe'}))
  equal(installSkill(['install', 'claude'], root).upgraded, true)
  // And the one 0.1.9 shipped.
  writeFileSync(join(dir, 'SKILL.md'), execFileSync('git', ['show', 'dad0d10:skills/openjobs/SKILL.md'], {cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: 'pipe'}))
  equal(installSkill(['install', 'claude'], root).upgraded, true)
  if (process.platform !== 'win32') {
    rmSync(join(dir, 'references'), {recursive: true})
    symlinkSync(root, join(dir, 'references'))
    throws(() => installSkill(['install', 'claude'], root), /ordinary/)
  }
})
