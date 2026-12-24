import type { Job } from './types.ts'

const publishers = new Map([
  ['tsenta', 'Tsenta jobs database'], ['greenhouse', 'Greenhouse'],
  ['lever', 'Lever'], ['ashby', 'Ashby'], ['demo', 'Fictional demo'],
  ['thejobsapi', 'The Jobs API (US sample)'], ['csv', 'CSV import'], ['manual', 'Saved link'],
])

// A summary might be pasted directly into a message. Include only known public
// numeric job identifiers. Omit the whole link when its query is ambiguous.
function publicLink(job: Job) {
  const url = URL.parse(job.url)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash || url.port) return
  if (!url.hostname.includes('.') || /(?:localhost|\.local|\.internal|\.lan|^\d+\.\d+\.\d+\.\d+)$/i.test(url.hostname)) return
  if (/%(?:40|3f|23)|@/i.test(url.pathname)) return
  for (const [name, value] of url.searchParams) {
    if (!/^(?:gh_jid|jobid|job_id|posting_id)$/i.test(name) || !/^\d{1,18}$/.test(value)) return
  }
  if (url.href.length <= 160) return url.href
}

function label(value: string, fallback: string, max: number) {
  const plain = value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  if (!plain || /@|:\/\/|www\.|\b(?:token|signature|password|secret)\s*=|(?:\d[ ().-]*){9}/i.test(plain)) return fallback
  return plain.length > max ? plain.slice(0, max - 1) + '…' : plain
}

function rationale(job: Job) {
  const evidence = []
  if (job.reasons.some(reason => reason.startsWith('Target terms found:'))) evidence.push('target terms')
  if (job.reasons.some(reason => reason.startsWith('Résumé overlap:'))) evidence.push('résumé overlap')
  if (job.reasons.includes('Remote listed')) evidence.push('remote')
  if (job.reasons.includes('Location matches')) evidence.push('location fit')
  if (job.reasons.includes('Salary meets minimum')) evidence.push('pay fit')
  return evidence.slice(0, 2).join(' + ') || 'check requirements'
}

export function asText(jobs: Job[]) {
  if (!jobs.length) return 'No matching jobs.\n'
  return jobs.map((job, index) => {
    const title = label(job.title, 'Open role', 50)
    const company = label(job.company, 'Employer', 30)
    const source = publishers.get(job.source) ?? 'Imported listing'
    return [
      `${index + 1}. ${title} at ${company}`,
      [`${job.score}% keyword match`, job.agent?.fit && `agent: ${job.agent.fit.decision} (${job.agent.fit.score})`, rationale(job), 'Source: ' + source].filter(Boolean).join(' · '),
      publicLink(job) ?? 'Link withheld. Check the original listing.',
    ].join('\n')
  }).join('\n\n') + '\n'
}
