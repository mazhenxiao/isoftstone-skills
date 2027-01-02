// Minimal Node builtin typings for the trusted worker; Orca's generated tsconfig carries no @types/node.

declare module 'node:fs/promises' {
  export interface Dirent {
    name: string
    isDirectory(): boolean
    isFile(): boolean
  }
  export interface Stats {
    size: number
    mtimeMs: number
    isDirectory(): boolean
    isFile(): boolean
  }
  export function cp(source: string, destination: string, options?: { recursive?: boolean; force?: boolean; errorOnExist?: boolean }): Promise<void>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function realpath(path: string): Promise<string>
  export function readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>
  export function stat(path: string): Promise<Stats>
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>
  export function mkdtemp(prefix: string): Promise<string>
  export function writeFile(path: string, data: string, encoding?: 'utf8'): Promise<void>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export function resolve(...parts: string[]): string
  export function relative(from: string, to: string): string
  export function dirname(path: string): string
  export function basename(path: string): string
  export function extname(path: string): string
  export const sep: string
}

declare module 'node:child_process' {
  export interface ExecFileOptions {
    cwd?: string
    timeout?: number
    maxBuffer?: number
    windowsHide?: boolean
  }
  export interface ExecFileError extends Error {
    code?: string | number | null
  }
  export type ExecFileCallback = (error: ExecFileError | null, stdout: string, stderr: string) => void
  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: ExecFileCallback
  ): unknown

  export interface SpawnOptions {
    cwd?: string
    env?: Record<string, string>
    windowsHide?: boolean
    timeout?: number
    killSignal?: string
    maxBuffer?: number
  }
  export interface ChildProcess {
    readonly pid: number | null
    readonly stdout: { on(event: 'data', listener: (chunk: string | Uint8Array) => void): void } | null
    readonly stderr: { on(event: 'data', listener: (chunk: string | Uint8Array) => void): void } | null
    on(event: 'error', listener: (error: ExecFileError) => void): void
    on(event: 'close', listener: (code: number | null, signal: string | null) => void): void
    kill(signal?: string | number): boolean
    killTimer?: unknown
  }
  export function spawn(file: string, args: readonly string[], options?: SpawnOptions): ChildProcess
}

declare module 'node:process' {
  export function kill(pid: number, signal?: number | string): boolean
}

declare module 'node:os' {
  export function tmpdir(): string
  export function homedir(): string
}

declare module 'node:test' {
  export function after(fn: () => unknown): void
}
