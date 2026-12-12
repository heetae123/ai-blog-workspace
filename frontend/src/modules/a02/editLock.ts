// One tab edits a post at a time (MODULE_CONTRACTS.md 16.5): Web Locks plus a BroadcastChannel hand-over request.

export interface EditLockOptions {
  env: string
  userId: string
  postId: string
  /** Another tab asks to take over. Save, then resolve; the lock is released afterwards. */
  onTakeoverRequested: () => Promise<void>
  /** This tab lost the lock (taken over). */
  onLost: () => void
  /** Takeover wait before force stealing, ms. */
  stealAfterMs?: number
}

export interface EditLock {
  /** True when this tab may edit. False means another tab holds the lock (read-only here). */
  acquired: boolean
  /** True when the browser has no Web Locks: no protection except the server's 409. */
  unsupported: boolean
  /** Ask the holder to hand over; resolves to true when this tab now holds the lock. */
  takeOver: () => Promise<boolean>
  release: () => void
}

interface LockManagerLike {
  request(name: string, options: { ifAvailable?: boolean; steal?: boolean }, callback: (lock: unknown) => Promise<void> | void): Promise<unknown>
}

function lockManager(): LockManagerLike | null {
  const nav = typeof navigator === 'undefined' ? null : (navigator as unknown as { locks?: LockManagerLike })
  return nav?.locks ?? null
}

export async function acquireEditLock(options: EditLockOptions): Promise<EditLock> {
  const manager = lockManager()
  const name = `aibw:${options.env}:edit:${options.userId}:${options.postId}`
  const channelName = `aibw:${options.env}:edit`
  if (!manager) {
    return { acquired: true, unsupported: true, takeOver: async () => true, release: () => undefined }
  }

  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(channelName)
  let release: (() => void) | null = null
  let held = false

  const hold = (steal: boolean): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      manager
        .request(name, steal ? { steal: true } : { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(false)
            return undefined
          }
          held = true
          resolve(true)
          return new Promise<void>((done) => {
            release = () => {
              held = false
              done()
            }
          })
        })
        .catch(() => {
          // A stolen lock aborts the old holder's request.
          if (held) {
            held = false
            options.onLost()
          }
          resolve(false)
        })
    })

  await hold(false)

  channel?.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { type?: string; name?: string; from?: string } | null
    if (!data || data.name !== name) return
    if (data.type === 'request' && held) {
      void options.onTakeoverRequested().finally(() => {
        release?.()
        options.onLost()
        channel.postMessage({ type: 'released', name })
      })
    }
  })

  return {
    get acquired() {
      return held
    },
    unsupported: false,
    takeOver: async () => {
      if (held) return true
      const got = await new Promise<boolean>((resolve) => {
        let done = false
        const finish = (v: boolean) => {
          if (!done) {
            done = true
            channel?.removeEventListener('message', onMessage)
            resolve(v)
          }
        }
        const onMessage = (event: MessageEvent) => {
          const data = event.data as { type?: string; name?: string } | null
          if (data?.type === 'released' && data.name === name) {
            // The lock is released asynchronously: ask a few times.
            const attempt = (left: number) =>
              void hold(false).then((ok) => {
                if (ok || left <= 0) finish(ok)
                else setTimeout(() => attempt(left - 1), 20)
              })
            attempt(5)
          }
        }
        channel?.addEventListener('message', onMessage)
        channel?.postMessage({ type: 'request', name })
        setTimeout(() => {
          if (!done) void hold(true).then(finish)
        }, options.stealAfterMs ?? 3000)
      })
      return got
    },
    release: () => {
      release?.()
      channel?.close()
    },
  }
}
