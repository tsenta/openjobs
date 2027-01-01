export const STATUSES = ['saved', 'shortlisted', 'prepared', 'applying', 'applied', 'interview', 'offer', 'rejected', 'archived'] as const

export interface Profile {
  name: string
  email: string
  phone: string
  resume: string
  resumePath: string
  keywords: string[]
  location: string
  remote: boolean
  minSalary: number
}

/** One link behind a role: the city it is for and, from the Tsenta jobs database, its own listing. */
export interface Posting {
  url: string
  location: string
  listingId?: string
  canApply?: boolean
  listingEnvironment?: 'sandbox' | 'live'
}

export interface Job {
  id: string
  title: string
  company: string
  url: string
  description: string
  source: string
  location: string
  remote: boolean
  salaryMin: number
  salaryMax: number
  score: number
  reasons: string[]
  gaps?: string[]
  remoteKnown?: boolean
  status: string
  notes: string
  createdAt: string
  updatedAt: string
  applicationId?: string
  applicationAttempt?: number
  applicationMember?: string
  applicationEnvironment?: 'sandbox' | 'live'
  /** The posting the application went to, when the role has several. */
  applicationUrl?: string
  /** A Tsenta jobs database listing: its ID, whether Tsenta can apply to it, and the environment it came from. */
  listingId?: string
  canApply?: boolean
  listingEnvironment?: 'sandbox' | 'live'
  /** Every posting of a role an employer lists once per city, this job's own link first. Absent when there is one. */
  postings?: Posting[]
  /** What the person's own AI agent recorded with openjobs record. OpenJobs makes no model calls. */
  agent?: AgentRecord
}

export interface AgentFit {
  /** A hash of the résumé this part was checked against. A new résumé makes it stale. */
  resumeVersion?: string
  score: number
  decision: 'apply' | 'skip'
  reasons: string[]
  strengths: {requirement: string, evidence: string}[]
  gaps: {requirement: string, note: string}[]
}

export interface AgentDraft {
  resumeVersion?: string
  text: string
  claims: {claim: string, evidence: string}[]
}

export interface AgentRecord {
  by?: string
  fit?: AgentFit
  resume?: AgentDraft
  letter?: AgentDraft
  interview?: AgentDraft
  updatedAt: string
}

export interface State {
  profile: Profile
  jobs: Job[]
}
