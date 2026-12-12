import type { TestInfo } from '@playwright/test'

/** Account key: 'ADMIN' or <BASE>_<PROJECT> (see global-setup.ts). */
export type Who = string

export function cred(who: Who): { email: string; password: string } {
  const email = process.env[`E2E_${who}_EMAIL`]
  const password = process.env[`E2E_${who}_PASSWORD`]
  if (!email || !password) throw new Error(`no test account ${who}`)
  return { email, password }
}

/** The per-project account for a base role, e.g. who(testInfo, 'USER') -> USER_DESKTOP. */
export function who(info: TestInfo, base: 'USER' | 'OTHER' | 'VICTIM' | 'J' | 'F'): Who {
  return `${base}_${info.project.name.toUpperCase()}`
}
