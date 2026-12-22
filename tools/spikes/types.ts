// Shared shapes for the desktop E2E spikes. Everything here is erasable type
// syntax only, so `node tools/spikes/<script>.ts` runs it under Node's built-in
// type stripping (verified on Node 24) and `tsc --noEmit` typechecks the same
// files.
//
// One frame of cdp.ndjson / stdout log is enough to prove a run; these types
// describe the artifacts the scripts write, not a general CDP client.

/** One entry of `http://127.0.0.1:<port>/json/list`. */
export interface CdpTarget {
  id: string
  type: string
  url: string
  title?: string
  description?: string
  webSocketDebuggerUrl?: string
  devtoolsFrontendUrl?: string
}

/** `http://127.0.0.1:<port>/json/version`. */
export interface CdpVersion {
  Browser?: string
  'Protocol-Version'?: string
  'User-Agent'?: string
  'V8-Version'?: string
  webSocketDebuggerUrl?: string
  [k: string]: unknown
}

/** A CDP message on the page session websocket: reply (id) or event (method). */
export interface CdpEvent {
  id?: number
  error?: { code: number; message: string; data?: string }
  result?: unknown
  method?: string
  params?: Record<string, unknown>
}

/** `target/spike-runs/<name>/meta.json`, written by launch.ts. */
export interface RunMeta {
  name: string
  startedAt: string
  runDir: string
  exe: string
  args: string[]
  pid: number | undefined
  dshHome: string
  userdata: string
  cdpPort: number | null
  cdpReady: boolean
  cdpVersion: CdpVersion | null
  exitSeen: boolean
  exitCode?: string
}

/** `target/spike-runs/<name>/stop.json`. */
export interface StopReport {
  name: string
  pid: number | undefined
  stoppedAt: string
  closedVia: string | null
  forcedKill: boolean
  residualProcessesOfThisRun: number[]
  concurrentlyRunningOtherInstances: number[]
  cdpPortStillListening: boolean
  userDataLockFiles: string[]
  redactedSecrets: Record<string, number | null>
  devToolsActivePortFile: string | null
  clean: boolean
}

/** `sessions/<cwd-slug>/session-<uuid>/session.v4.jsonl.zstd` on disk. */
export interface SessionFileRef {
  slug: string
  session: string
  path: string
  mtimeMs: number
}

/** One decoded line of a session file. */
export interface SessionRecord {
  type?: string
  kind?: string
  seq?: number
  time?: number
  data?: { agentPreset?: string; preset?: string; mode?: string; [k: string]: unknown }
  [k: string]: unknown
}

/** An `agent-preset/selected` record, the real oracle for preset assertions. */
export interface PresetSelection {
  seq: number | null
  time: number | null
  agentPreset: string | null
}

/** scanSession() output, used for E2E verdicts. */
export interface SessionScan {
  bytes: number
  records: number
  unparsable: number
  zstdFrames: number
  frameErrors: FrameError[]
  recordTypes: Record<string, number>
  maxSeq: number
  firstTime: number | null
  lastTime: number | null
  agentPresetSelections: PresetSelection[]
  permissionPresets: (string | null)[]
  sandboxModes: unknown[]
  containsText: boolean | null
}

/** A zstd frame that failed to decode (e.g. a half-written trailing append). */
export interface FrameError {
  frame: number
  error: string
}

/** `Runtime.evaluate` reply: value on success, exceptionDetails on throw. */
export interface EvalEnvelope<T> {
  result?: { value?: T }
  exceptionDetails?: { text?: string; exception?: { description?: string } }
}

export interface PermissionPrompt {
  at: string
  label: string
  clicked: boolean
}

export interface ScreenshotAttempt {
  file: string
  waitedForFreshFrame: boolean
}

export interface ScreenshotFailure {
  file: string
  errors: string[]
}

/** Session-side oracle block of result.json. */
export interface OracleReport {
  candidateCount: number
  session: { slug: string; session: string; path: string } | null
  records: number
  recordTypes: Record<string, number> | null
  zstdFrames: number | null
  containsTaskText: boolean | null
  agentPresetSelectionsInRun: PresetSelection[]
  turns: number
  assistantMessages: number
  expectedPresetId: string | null
  presetOk?: boolean
  error?: string
}

/** App/dsh identity + profile hash recorded at the end of a run. */
export interface AppIdentity {
  appVersion: string | null
  dshBuildCommit: string | null
  updateChannel: string | null
  electronBrowser: string | undefined
  userAgent: string | undefined
  profileHashPatchYml: string | null
  profileHashCordisYml: string | null
  runDir: string
}

/** Stages of a run that exist before the oracle/meta are computed. */
export interface RunReportCore {
  name: string
  startedAt: string
  port: number
  targetUrl: string
  requestedPreset: string | null
  task: string
  permissionPrompts: PermissionPrompt[]
  stages: Record<string, unknown>
  completed: boolean
  screenshots: ScreenshotAttempt[]
  screenshotFailures: ScreenshotFailure[]
}

/** `target/spike-runs/<name>/result.json` from run-task.ts. */
export interface RunReport extends RunReportCore {
  oracle: OracleReport
  meta: AppIdentity
  consoleEvents: number
  ok: boolean
}
