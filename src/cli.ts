#!/usr/bin/env node
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { help } from './help.ts'
import { localCommand } from './local.ts'
import { explain, localView } from './cli-format.ts'

const input = process.argv.slice(2)
const json = input.includes('--json')
let isCloud = false

async function run(): Promise<unknown> {
  const args: string[] = []
  let directory: string | undefined
  for (let i = 0; i < input.length; i++) {
    const token = input[i]
    if (token === '--json') continue
    if (token === '--home' || token.startsWith('--home=')) {
      if (directory) throw new Error('Use only one --home.')
      directory = token === '--home' ? input[++i] : token.slice('--home='.length)
      if (!directory?.trim() || directory.startsWith('--')) throw new Error('Provide a directory after --home.')
    } else {
      args.push(token)
    }
  }
  const home = resolve(directory || process.env.OPENJOBS_HOME || join(homedir(), '.openjobs'))
  const command = args.shift() || 'help'
  isCloud = command === 'cloud'
  if (command === '--version' || command === '-v') {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return { name: '@tsenta/openjobs', version }
  }
  if (command === '--help' || command === '-h' || command === 'help') return help(args[0])
  if (command === 'skill' && !args.includes('--help') && !args.includes('-h')) return (await import('./skill.ts')).installSkill(args)
  if (command === 'cloud') return (await import('./cloud.ts')).cloud(args, home)
  if (command === 'login' && !args.includes('--help') && !args.includes('-h')) return (await import('./login.ts')).login(args, home)
  if (args.includes('--help') || args.includes('-h')) return help(command)
  if (command === 'dashboard') return (await import('./dashboard.ts')).dashboard(args, home)
  return localCommand(command, args, home)
}

function display(value: unknown) {
  if (json) return JSON.stringify(value)
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null) {
    if ('url' in value && typeof value.url === 'string' && value.url.startsWith('http://127.0.0.1:') &&
      'message' in value && typeof value.message === 'string' && !isCloud) {
      return value.url + '\n' + value.message
    }
    if ('usage' in value && 'commands' in value && 'statuses' in value) {
      const guide = value as ReturnType<typeof help>
      return [
        'OpenJobs   ·   Local job search and application tracker', '', guide.usage, guide.global, '',
        ...Object.values(guide.commands).map(row => row.usage + '\n  ' + row.description),
        '', 'Statuses   ' + guide.statuses.join(', '), 'Sources    ' + guide.sources.join(', '),
        '', ...guide.examples.map(example => '  ' + example),
      ].join('\n')
    }
    if (!isCloud) {
      const formatted = localView(value)
      if (formatted !== undefined) return formatted
    }
  }
  return JSON.stringify(value, null, 2)
}

try {
  const result = display(await run())
  // Keep terminal control bytes in third-party content from being interpreted.
  const clean = result.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
  process.stdout.write(clean + (clean.endsWith('\n') ? '' : '\n'))
} catch (error) {
  const problem = explain(error)
  const safe = problem.error.replace(/\p{Cc}/gu, ' ')
  console.error(json ? JSON.stringify({...problem, error: safe}) : 'OpenJobs: ' + safe)
  process.exitCode = 1
}
