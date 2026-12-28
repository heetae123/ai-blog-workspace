import { useCallback, useEffect, useMemo, useRef, type MouseEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { leave, open } from '@aibw/sim/sim.js'
import '@aibw/sim/sim.css'
import { MenuIcon } from '../../app/shell/icons'
import { useWorkspace } from '../../app/shell/contexts'
import { askPath, tidyQuestion, useAskAnew } from '../../shared/ask'
import { Glyph } from '../../shared/ui/Glyph'
import { answerQuery } from './answers'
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
  // The address of the conversation that this page was opened from (Turn), or of the page before one.
  const from = (useLocation().state as { from?: string } | null)?.from
  // For the back button of the browser this is one page, whatever is looked at or asked here: it leads to the answer.
  const stay = useCallback((to: string) => void navigate(to, { replace: true, state: { from } }), [navigate, from])
  // In a new tab nobody knows yet which conversation the answer belongs to.
  const { data: talk } = useQuery({ ...answerQuery(answer ?? ''), enabled: answer !== undefined, select: (known) => known.conversation_id })
  const home = answer === undefined ? askPath(question) : (from ?? (talk ? talkPath(talk) : askPath('')))
  // And after the way back it does not lead here once more.
  const back = useCallback(
    (asked: string) => {
      const known = asked === question && answer ? client.getQueryData(answerQuery(answer).queryKey) : undefined
      const to = known ? (from ?? talkPath(known.conversation_id)) : askPath(asked)
      if (to === from) void navigate(-1)
      else void navigate(to, { replace: true })
    },
    [client, navigate, from, question, answer],
  )
  const host = useMemo(() => simHost(client, question, answer, { text: ASK.toAnswer, run: back }), [client, question, answer, back])

  useEffect(() => leave, [])
  useEffect(() => {
    if (!root.current) return
    // What is asked inside of the scene is shown there already when the address follows.
    const asked = (query: string) => {
      askAnew(query)
      stay(scenePath(scene, query))
    }
    void open(root.current, { host, scene, query: question || null, source: 'mine', revision: '', asked })
  }, [host, scene, question, stay, askAnew])

  // The links inside of the scene are plain ones: stay in this page's router.
  const follow = (e: MouseEvent) => {
    const link = (e.target as Element).closest('a')
    if (!link || !isPlain(e)) return
    e.preventDefault()
    stay(link.pathname + link.search)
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
