import { useEffect, useMemo, useRef, type MouseEvent } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { leave, open } from '@aibw/sim/sim.js'
import '@aibw/sim/sim.css'
import { MenuIcon } from '../../app/shell/icons'
import { useWorkspace } from '../../app/shell/contexts'
import { askPath, tidyQuestion } from '../../shared/ask'
import { Glyph } from '../../shared/ui/Glyph'
import { isScene, scenePath, type SceneName } from './scenes'
import { simHost } from './simHost'
import { ASK } from './text'
import './a13.css'

export default function ScenePage() {
  const { scene } = useParams()
  const [params] = useSearchParams()
  const question = tidyQuestion(params.get('q') ?? '')
  return isScene(scene) ? <Scene scene={scene} question={question} /> : <Navigate to={scenePath('search', question)} replace />
}

/** The lab's 3D scenes with the caller's own posts and question. They draw into `root` by themselves; React only gives them the place. */
function Scene({ scene, question }: { scene: SceneName; question: string }) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const { openMenu } = useWorkspace()
  const root = useRef<HTMLDivElement>(null)
  const host = useMemo(
    () => simHost(client, question, question ? { text: ASK.toAnswer, run: () => void navigate(askPath(question)) } : undefined),
    [client, question, navigate],
  )

  useEffect(() => leave, [])
  useEffect(() => {
    if (!root.current) return
    // Another question asked inside of the scene is shown there already when the address follows.
    const asked = (query: string) => void navigate(scenePath(scene, query), { replace: true })
    void open(root.current, { host, scene, query: question || null, source: 'mine', revision: '', asked })
  }, [host, scene, question, navigate])

  // The links inside of the scene are plain ones: stay in this page's router.
  const follow = (e: MouseEvent) => {
    const link = (e.target as Element).closest('a')
    if (!link || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    void navigate(link.pathname + link.search)
  }

  return (
    <div className="page a13-scene">
      <div className="a13-bar">
        <button type="button" className="a13-phone-menu" data-menu-opener aria-label={ASK.openMenu} onClick={openMenu}>
          <MenuIcon />
        </button>
        <Link className="a13-back" to={askPath(question)}>
          <Glyph name="chevron-left" size={20} />
          {question ? ASK.toAnswer : ASK.toAsk}
        </Link>
        <p className="a13-bar-title">{ASK.sceneTitle}</p>
      </div>
      <div ref={root} className="a13-sim" onClick={follow} />
    </div>
  )
}
