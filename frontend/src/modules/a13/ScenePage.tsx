import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { leave, open } from '@aibw/sim/sim.js'
import '@aibw/sim/sim.css'
import { MenuIcon } from '../../app/shell/icons'
import { useWorkspace } from '../../app/shell/contexts'
import { askPath, tidyQuestion, useAskAnew } from '../../shared/ask'
import { Glyph } from '../../shared/ui/Glyph'
import { answerQuery, askedQuery } from './answers'
import { idFrom, isScene, scenePath, talkPath, type SceneName } from './scenes'
import { simHost } from './simHost'
import { ASK } from './text'
import './a13.css'

export default function ScenePage() {
  const { scene } = useParams()
  const [params] = useSearchParams()
  const question = tidyQuestion(params.get('q') ?? '')
  const answer = question ? idFrom(params.get('a')) : undefined
  return isScene(scene) ? <Scene scene={scene} question={question} answer={answer} /> : <Navigate to={scenePath('search', question, answer)} replace />
}

/** Not one that opens a new tab or window. */
const isPlain = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey

/** The lab's 3D scenes with the caller's own posts and question. They draw into `root` by themselves; React only gives them the place. */
function Scene({ scene, question, answer }: { scene: SceneName; question: string; answer: string | undefined }) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const { openMenu } = useWorkspace()
  const askAnew = useAskAnew()
  const root = useRef<HTMLDivElement>(null)
  // `from`: the address of the conversation that this page was opened from (Turn), or of the page before one. `talk`: of
  // the one that a question asked here has begun.
  const { from, talk } = (useLocation().state as { from?: string; talk?: string } | null) ?? {}
  // For the back button of the browser this is one page, whatever is looked at or asked here: it leads to the answer.
  const stay = useCallback((to: string, begun?: string) => void navigate(to, { replace: true, state: { from, talk: begun } }), [navigate, from])
  // In a new tab nobody knows yet which conversation the answer belongs to.
  const { data: known } = useQuery({ ...answerQuery(answer ?? ''), enabled: answer !== undefined, select: (its) => talkPath(its.conversation_id) })
  // An answer that there is already is gone back to, and never asked for again.
  const home = answer === undefined ? askPath(question) : (talk ?? from ?? known ?? askPath(''))
  // A scene is made once and keeps its way back, while it may become known only later where that leads.
  const now = useRef({ question, home })
  useEffect(() => {
    now.current = { question, home }
  }, [question, home])
  // And after the way back it does not lead here once more.
  const back = useCallback(
    (asked: string) => {
      const to = asked === now.current.question ? now.current.home : askPath(asked)
      if (to === from) void navigate(-1)
      else void navigate(to, { replace: true })
    },
    [navigate, from],
  )
  // Asked here once more, a question has a new answer: not the one that the address had.
  const [anew] = useState(() => new Set<string>())
  const answerTo = useCallback((asked: string) => (asked === question && !anew.has(asked) ? answer : undefined), [question, answer, anew])

  // With the answer in the address, loading the page once more does not ask once more.
  const { data: begun } = useQuery({ ...askedQuery(question), enabled: false })
  useEffect(() => {
    if (answer === undefined && begun) stay(scenePath(scene, question, begun.answer), talkPath(begun.talk))
  }, [answer, begun, scene, question, stay])

  useEffect(() => leave, [])
  useEffect(() => {
    if (!root.current) return
    // What is asked inside of the scene is shown there already when the address follows.
    const asked = (query: string) => {
      anew.add(query)
      askAnew(query)
      stay(scenePath(scene, query))
    }
    const host = simHost(client, question, answer, answerTo, { text: ASK.toAnswer, run: back })
    void open(root.current, { host, scene, query: question || null, source: 'mine', revision: '', asked })
  }, [client, scene, question, answer, answerTo, back, stay, askAnew, anew])

  // The links inside of the scene are plain ones: stay in this page's router.
  const follow = (e: MouseEvent) => {
    const link = (e.target as Element).closest('a')
    if (!link || !isPlain(e)) return
    e.preventDefault()
    stay(link.pathname + link.search, talk)
  }
  const goBack = (e: MouseEvent) => {
    if (!isPlain(e)) return
    e.preventDefault()
    back(question)
  }

  return (
    <div className="page a13-scene">
      <div className="a13-bar">
        <button type="button" className="a13-phone-menu" data-menu-opener aria-label={ASK.openMenu} onClick={openMenu}>
          <MenuIcon />
        </button>
        <Link className="a13-back" to={home} onClick={goBack}>
          <Glyph name="chevron-left" size={20} />
          {question ? ASK.toAnswer : ASK.toAsk}
        </Link>
        <p className="a13-bar-title">{ASK.sceneTitle}</p>
      </div>
      <div ref={root} className="a13-sim" onClick={follow} />
    </div>
  )
}
