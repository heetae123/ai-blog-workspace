// Every screen of the lab: one thing to look at, one big button that confirms it, then the next one (B02 8.5). The list
// at the left keeps a check mark at what was confirmed; everything in it can be opened again.
import { Fragment, type MouseEvent, type ReactNode } from 'react'
import { Link, Navigate } from 'react-router'
import { Say } from './controls'
import { useTitle } from './hooks'
import { useSeen, type Flow } from './seen'
import './lab.css'
import './flow.css'

export interface Go {
  label: string
  to: string
  onClick?: () => void
}
/** Instead of going somewhere: something is done, and what comes of it leads on. `busy`: it is under way. */
export interface Act {
  label: string
  act: () => void
  busy?: boolean
}
/** One small screen. */
export interface Look {
  name: string // in the list of the steps
  title: string
  value?: string // what came out here, told in that list afterwards
  isMiddle?: boolean // all of it in the middle: the end of a way
  sub?: ReactNode
  controls?: ReactNode // what can be moved: at the left of the picture
  body: ReactNode
  say?: ReactNode // one or two sentences under the picture
  warn?: boolean
  why?: { label: string; to: string } // a way into the details
  next?: Go | Act // instead of going on to the next one
  second?: Go | Act // instead of going back; it may lead on as well
}
export interface Stop {
  name: string
  to: string
  done: boolean
  value?: string // what was chosen there
}
/** Where a row of small screens stands. */
export interface Place {
  flow: Flow
  id: string // its check marks are kept under this name
  head: string // over the list
  name: string // over the title
  up?: { label: string; to: string }
  stops?: readonly Stop[] // the steps of the whole way; without them the small screens are the list
  at?: number // which of the stops this is; their number: all of them are behind
  parts?: readonly (Stop & { on: boolean })[] // under the stop, instead of the small screens
  n?: string // out of the address: "2", or "last"
  path: (at: number) => string
  before?: string // where "이전" leads from the first one
  after: Go // from the last one
  isCounted?: boolean // "2 / 4" over the title instead of the name
}

const Check = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
    <path d="M4 10.5l4 4 8-9" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

/** The second press of a double click would confirm a screen that nobody has seen: it does nothing. */
function isSecondPress(e: MouseEvent): boolean {
  if (e.detail < 2) return false
  e.preventDefault()
  return true
}

export function Looks({ place, looks }: { place: Place; looks: readonly Look[] }) {
  const { seen, see } = useSeen(place.flow)
  const { id, n, stops, path, after } = place
  const wanted = n === undefined ? 1 : n === 'last' ? looks.length : Number(n)
  const isThere = Number.isInteger(wanted) && wanted >= 1 && wanted <= looks.length
  const at = isThere ? wanted - 1 : 0
  // The whole address: from ".../last" there is no title yet, only the way to the right number.
  const title = useTitle(`${id}/${at}/${n}`)
  // One address for each small screen: what was moved on it stays while going from one to the next.
  if (n !== String(at + 1)) return <Navigate to={path(at)} replace />

  const look = looks[at]
  const isLast = at + 1 === looks.length
  const next: Go | Act = look.next ?? (isLast ? after : { label: '확인했어요', to: path(at + 1) })
  const back = at > 0 ? path(at - 1) : place.before
  const second: Go | Act | undefined = look.second ?? (back === undefined ? undefined : { label: '이전', to: back })
  const confirm = (go: Go) => {
    see(`${id}/${at}`, ...(isLast || go.to === after.to ? [`${id}/end`] : []))
    go.onClick?.()
  }
  const isSeen = (k: number) => seen.has(`${id}/${k}`)
  const own = looks.map((l, k) => ({ name: l.name, to: path(k), done: k !== at && isSeen(k), on: k === at, value: l.value }))
  const list: readonly Stop[] = stops ?? own
  const now = stops ? (place.at ?? 0) : at
  const parts = stops && (place.parts ?? (looks.length > 1 ? own : undefined))
  const passed = Math.min(1, (now + (stops ? at / looks.length : 0)) / list.length)

  return (
    <div className="page lab lab-flow">
      <nav className="lab-rail" aria-label={place.head}>
        {place.up && (
          <Link className="lab-up" to={place.up.to}>
            ‹ {place.up.label}
          </Link>
        )}
        <p className="lab-rail-head">{place.head}</p>
        <div className="lab-rail-short" aria-hidden="true">
          <span>
            <b>{list[now]?.name ?? place.name}</b> {Math.min(now + 1, list.length)} / {list.length}
          </span>
          <i style={{ width: `${passed * 100}%` }} />
        </div>
        <ol>
          {list.map((stop, i) => (
            <li key={stop.to} className={i === now ? 'lab-stopover lab-stopover--now' : stop.done ? 'lab-stopover lab-stopover--done' : 'lab-stopover'}>
              <span className="lab-rail-no">{stop.done && i !== now ? <Check /> : i + 1}</span>
              <div>
                <Link to={stop.to} aria-current={i === now ? 'step' : undefined}>
                  {stop.name}
                  {stop.done && i !== now && <span className="sr-only"> 확인함</span>}
                </Link>
                {stop.done && i !== now && stop.value && <span className="lab-rail-value">{stop.value}</span>}
                {i === now && parts && (
                  <ol>
                    {parts.map((part) => (
                      <li key={part.to}>
                        <Link to={part.to} aria-current={part.on ? 'true' : undefined}>
                          {part.done && !part.on && (
                            <>
                              <span aria-hidden="true">✓ </span>
                              <span className="sr-only">확인함 </span>
                            </>
                          )}
                          {part.name}
                        </Link>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </li>
          ))}
        </ol>
      </nav>
      <div className={look.isMiddle ? 'lab-main lab-main--middle' : 'lab-main'}>
        <p className="lab-kicker">
          {place.name} · {place.isCounted ? `${at + 1} / ${looks.length}` : look.name}
        </p>
        <h1 ref={title} tabIndex={-1}>
          {look.title}
        </h1>
        {look.sub && <p className="lab-sub">{look.sub}</p>}
        <div className={look.controls ? 'lab-body lab-body--two' : 'lab-body'}>
          {look.controls && <div className="lab-hands">{look.controls}</div>}
          {/* Another small screen is another picture: nothing of the one before is taken over. */}
          <div className="lab-show">
            <Fragment key={at}>{look.body}</Fragment>
          </div>
        </div>
        {look.say && <Say warn={look.warn}>{look.say}</Say>}
        <div className="lab-foot">
          {look.why ? (
            <Link className="lab-more" to={look.why.to}>
              {look.why.label} ›
            </Link>
          ) : (
            <span />
          )}
          <div>
            {second &&
              ('act' in second ? (
                <Press what={second} className="lab-button lab-button--grey" />
              ) : (
                <Link className="lab-button lab-button--grey" to={second.to} onClick={(e) => (isSecondPress(e) ? undefined : second.to === after.to ? confirm(second) : second.onClick?.())}>
                  {second.label}
                </Link>
              ))}
            {'act' in next ? (
              <Press what={next} className="lab-button" isNext />
            ) : (
              <Link className="lab-button" data-lab-next to={next.to} onClick={(e) => (isSecondPress(e) ? undefined : confirm(next))}>
                {next.label}
              </Link>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/** It stays where it is while it works, so that whoever has pressed it by the keyboard is not lost. */
function Press({ what, className, isNext }: { what: Act; className: string; isNext?: boolean }) {
  return (
    <button type="button" className={className} data-lab-next={isNext || undefined} aria-disabled={what.busy || undefined} onClick={(e) => !isSecondPress(e) && !what.busy && what.act()}>
      {what.label}
    </button>
  )
}
