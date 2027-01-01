import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const folders: Record<string, string[]> = {
  codex: ['.agents', 'skills'],
  claude: ['.claude', 'skills'],
  cursor: ['.cursor', 'skills'],
  openclaw: ['skills'],
}

// The packaged skill: its instructions and the guides it links to, read only when needed.
const files = ['SKILL.md', 'references/evaluate.md', 'references/tailor.md', 'references/interview.md']

// Each file's SHA-256 as earlier versions shipped it. An unedited copy is replaced, never an edit.
// Add the current hashes here whenever a release changes one of these files.
const shipped: Record<string, Set<string>> = {
  'SKILL.md': new Set([
    '39aeaa643d52cdc0e80605997408ba35b81c90e903ec8c39695ff3cf57be65d6', // the first 0.1.0 commit
    'c0395cce4bd1182881f7ca7c6c5d30e4a2dcf2efd0354e019e8ecd6fd85b3d56', // 0.1.0 on npm, and 0.1.1
    'ee1fe0b5e6de0901942251549c80c33800d72f306d479ddeaa956f28eb21319c', // 0.1.2
    '25f4f1fcccefe9d0e248c005823b44743dc5aec8ba3d6ca0969663890887e6b9', // 0.1.3
    '9fd42d345cecbf47d6cb4dbf496a20f9bc997df0a7d62fb11bb20189cad8f053', // 0.1.4 and 0.1.5
    '24c7f5f8932011ff8e268c5a19221b669de49ff61cf6c016d8dedf51728a3174', // 0.1.6
    '0e125d3d9b66b06f746e09f686f6e00e7a9cd5009b75e79c7a1b67b961bbed50', // 0.1.7
    '923b9a377f97b2fa6a5f576d189a1999d31d53c2410883ec1204782ee4bfdd1d', // 0.1.8
    'cfd19d38501a5c4278538c95b72a3fdb0a56865ee2bfbbdc4dbb2f3347441795', // 0.1.9
    '7a63f255d7ce48474b480b07103a764eecafd4f94d9bcfaf404b2be935c06cb9', // 0.1.10
    '7e5b201a56037aad1c40fa7a6be9a95db82d07b244145f333d74bb4e278dd94e', // 0.1.11
    '2853a4ced6a4ccbe2f2d11dc8c7549a993184ce22a5c68f2d3f57f268ac92dc6', // 0.1.12
    'b111c5a2a5f4d968653d470144069a348f8a66c77025d5f262bc92384cfd00a3', // 0.1.13
  ]),
  'references/evaluate.md': new Set([
    '7e367a21d5b4f9823fd4974defd417034e3831d0f6f01c2e537c626d7cf6c650', // 0.1.3
  ]),
  'references/tailor.md': new Set([
    '6010550a88545ae0de362c80bb9ec540fb99d1b7d3abac82f74cac42a62930c5', // 0.1.3
  ]),
  'references/interview.md': new Set([
    '8bd1ba94bc4fdbe8cd3dbc6fbe0f250ad827f9f35634dd91573334e762776b58', // 0.1.3
  ]),
}

function directory(path: string) {
  if (!lstatSync(path, {throwIfNoEntry: false})) mkdirSync(path, {mode: 0o700})
  if (!lstatSync(path).isDirectory()) throw new Error('Expected an ordinary skill directory. No links or files allowed.')
}

// Only write a fixed workspace-relative destination. Do not change global settings or
// replace an edited skill. A different project can use an independent version.
export function installSkill(args: string[], cwd = process.cwd()) {
  const [action, client] = args
  if (args.length !== 2 || action !== 'install' || !Object.hasOwn(folders, client)) {
    throw new Error('Use openjobs skill install codex|claude|cursor|openclaw from your agent workspace.')
  }
  let dir = cwd
  for (const part of [...folders[client], 'openjobs']) {
    dir = join(dir, part)
    directory(dir)
  }
  const references = lstatSync(join(dir, 'references'), {throwIfNoEntry: false})
  if (references && !references.isDirectory()) throw new Error('Expected an ordinary skill directory. No links or files allowed.')
  // Check every file before writing any, so a refusal leaves the folder as it was.
  const plan = files.map(name => {
    const body = readFileSync(new URL('../skills/openjobs/' + name, import.meta.url), 'utf8')
    const path = join(dir, ...name.split('/'))
    const existing = lstatSync(path, {throwIfNoEntry: false})
    if (!existing) return {path, body, write: 'new' as const}
    const current = existing.isFile() ? readFileSync(path, 'utf8') : undefined
    if (current === body) return {path, body, write: false as const}
    if (current !== undefined && shipped[name]?.has(createHash('sha256').update(current).digest('hex'))) {
      return {path, body, write: 'upgrade' as const}
    }
    throw new Error('An existing skill file differs: ' + name + '. Save your edits and move the folder aside before installing.')
  })
  for (const file of plan) {
    if (!file.write) continue
    if (file.path.startsWith(join(dir, 'references'))) directory(join(dir, 'references'))
    writeFileSync(file.path, file.body, {flag: file.write === 'new' ? 'wx' : 'w', mode: 0o600})
  }
  const changed = plan.some(file => file.write)
  return {
    client, path: join(dir, 'SKILL.md'), files: plan.map(file => file.path), installed: true, changed,
    upgraded: plan.some(file => file.write === 'upgrade'),
    next: 'Make openjobs available on PATH in this workspace, then start a new agent session.',
  }
}
