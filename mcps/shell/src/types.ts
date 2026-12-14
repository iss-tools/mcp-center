export interface ShellJobRecord {
  id: string
  command: string
  cwd: string
  startedAt: string
  status: 'running' | 'done' | 'failed'
  exitCode?: number | null
  pid?: number
  output: string
  outputChars?: number
  truncated?: boolean
}

export interface ShellCommandRecord {
  id: string
  time: string
  updatedAt: string
  command: string
  cwd: string
  mode: 'foreground' | 'background'
  status: 'running' | 'done' | 'failed' | 'timeout'
  exitCode?: number | null
  durationMs?: number
  pid?: number
  outputPreview?: string
  truncated?: boolean
}

export interface ShellContext {
  workspace: string
  timeoutMs?: number
  maxOutputChars?: number
  jobs: Map<string, ShellJobRecord>
  recordCommand?(record: ShellCommandRecord): void
}

export interface BackgroundJobStartResult {
  id: string
  status: ShellJobRecord['status']
  command: string
  hint: string
}

export interface ShellJobSummary {
  id: string
  command: string
  status: ShellJobRecord['status']
  exitCode?: number | null
  startedAt: string
}

export interface ShellJobOutputResult {
  id: string
  command: string
  status: ShellJobRecord['status']
  exitCode?: number | null
  output: string
}

export interface ShellJobWaitResult extends ShellJobOutputResult {
  timedOut: boolean
}

export interface ShellJobKillResult {
  id: string
  command: string
  status: ShellJobRecord['status']
  exitCode?: number | null
  killed: boolean
  message: string
}

export interface ShellWhichResult {
  command: string
  found: boolean
  path?: string
}
