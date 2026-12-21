import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { parse } from 'csv-parse/sync'
import { webAddress, type JobInput } from './jobs.ts'
import type { Job, Profile } from './types.ts'

function file(path: string) {
  const size = statSync(path)
  if (!size.isFile() || size.size > 5 * 1024 * 1024) throw new Error('Choose a file up to 5 MiB.')
  return readFileSync(path)
}

function readPdf(bytes: Uint8Array): Promise<string> {
  const entry = import.meta.url.endsWith('.ts') ? './pdf.ts' : './pdf.js'
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(entry, import.meta.url), {
      workerData: bytes, resourceLimits: {maxOldGenerationSizeMb: 192}, stdout: true, stderr: true,
    })
    const fail = () => reject(new Error('Cannot read this PDF. Try an unlocked text PDF with up to 30 pages or use a text file.'))
    const timer = setTimeout(() => {
      fail()
      void worker.terminate()
    }, 10_000)
    worker.once('error', fail)
    worker.once('exit', () => {
      clearTimeout(timer)
      fail()
    })
    worker.once('message', text => {
      clearTimeout(timer)
      resolve(text)
      void worker.terminate()
    })
  })
}

export async function resumeProfile(path: string): Promise<Partial<Profile>> {
  const extension = extname(path).toLowerCase()
  if (!['.txt', '.md', '.pdf'].includes(extension)) throw new Error('Choose a .txt, .md, or .pdf résumé.')
  const data = file(path)
  const resume = (extension === '.pdf' ? await readPdf(data) : data.toString('utf8'))
    .replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim()
  if (!resume) throw new Error('No selectable text found. Please use a text résumé.')
  if (resume.length > 200_000) throw new Error('Please use a résumé under 200,000 characters.')
  const header = resume.slice(0, 1_200)
  const name = header.split(/[|•\n]/)[0].replace(/^#+\s*/, '').trim()
  const email = header.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0] ?? ''
  const phone = header.match(/(?:\+?\(?\d[ ().-]*){9,14}\d/)?.[0] ?? ''
  return {
    name: /^[\p{Letter}.'’ -]{2,65}$/u.test(name) ? name : '',
    email, phone, resume, resumePath: resolve(path),
  }
}

export function integer(value: string | undefined, label: string, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value)
  if (!/^\d+$/.test(value ?? '') || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`${label} must be a whole number from ${min}${max < Number.MAX_SAFE_INTEGER ? ' to ' + max : ' and up'}.`)
  }
  return n
}

function remote(value: string) {
  if (!value) return undefined
  if (/^(1|y|true|yes|remote)$/i.test(value)) return true
  if (/^(0|n|false|no|onsite|hybrid)$/i.test(value)) return false
  throw new Error('Use true or false for the CSV remote column.')
}

export interface ImportIssue {
  line: number
  reason: string
}

export function readJobs(path: string, skipped?: ImportIssue[]): JobInput[] {
  const data = file(path)
  const inputs: JobInput[] = []
  function add(line: number, row: Record<string, string>) {
    try {
      const url = row.url || row.joburl
      webAddress(url)
      const salary = (text: string) => text ? integer(text.replace(/[$,]/g, ''), 'Salary') : 0
      const salaryMin = salary(row.salarymin || row.minsalary)
      const salaryMax = salary(row.salarymax || row.maxsalary)
      if (salaryMax && salaryMin > salaryMax) throw new Error('Minimum salary exceeds maximum salary.')
      inputs.push({
        url, title: row.title || row.jobtitle, company: row.company,
        description: row.description, location: row.location, remote: remote(row.remote),
        salaryMin, salaryMax, source: row.source || 'csv',
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Invalid listing.'
      if (skipped) skipped.push({line, reason})
      else throw Object.assign(new Error(`Line ${line}: ${reason} Nothing was imported. Fix the row or add --skip-invalid.`),
        {code: 'invalid_row', line})
    }
  }
  if (extname(path).toLowerCase() === '.txt') {
    data.toString('utf8').split(/\r?\n/).forEach((line, i) => {
      if (line.trim()) add(i + 1, {url: line.trim(), source: 'manual'})
    })
    return inputs
  }
  let rows: {record: Record<string, string>, info: {lines: number}}[]
  try {
    rows = parse(data, {
      bom: true, columns: (headers: string[]) => headers.map(key => key.trim().toLowerCase().replace(/[ _-]/g, '')),
      trim: true, skip_empty_lines: true, max_record_size: 100_000, info: true,
    })
  } catch (error) {
    const line = (error as {lines?: number}).lines
    throw Object.assign(new Error('Invalid CSV' + (line ? ' at line ' + line : '') +
      '. Check the column count and quote fields containing commas or line breaks.'), {code: 'invalid_csv', line})
  }
  if (!rows.length || !('url' in rows[0].record || 'joburl' in rows[0].record)) {
    throw new Error('Provide a CSV with a url column and at least one job.')
  }
  for (const {record, info} of rows) add(info.lines, record)
  return inputs
}

function escapeCell(raw: unknown) {
  const text = String(raw ?? '')
  // Keep spreadsheet software from treating imported third-party data as formulas.
  const safe = /^[\s\uFEFF]*[=+@-]/.test(text) ? "'" + text : text
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function asCsv(jobs: Job[]) {
  const fields = ['id', 'title', 'company', 'url', 'description', 'location', 'remote', 'salaryMin', 'salaryMax', 'source', 'score', 'reasons', 'gaps', 'status', 'notes', 'createdAt', 'updatedAt'] as const
  // The agent's fit is two extra columns. Its drafts stay in JSON export and show.
  return [[...fields, 'agentScore', 'agentDecision'].join(','), ...jobs.map(job => [
    ...fields.map(key => escapeCell(Array.isArray(job[key]) ? job[key].join(' | ') : job[key])),
    escapeCell(job.agent?.fit?.score), escapeCell(job.agent?.fit?.decision),
  ].join(','))].join('\r\n') + '\r\n'
}

export function writeNew(path: string, body: string) {
  try { writeFileSync(path, body, { flag: 'wx', mode: 0o600 }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw Object.assign(new Error('File already exists. Choose a different output path.'), {code: 'output_exists'})
    throw error
  }
}
