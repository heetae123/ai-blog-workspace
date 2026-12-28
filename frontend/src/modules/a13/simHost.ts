// What the 3D scenes need of the workspace around them. The lab hands in its own (rag/aibw_rag/web/sim/lab.js).
import type { QueryClient } from '@tanstack/react-query'
import type { SimHost, SimPlay } from '@aibw/sim/sim.js'
import * as learn from '@aibw/sim/play-learn.js'
import * as search from '@aibw/sim/play-search.js'
import * as settings from '@aibw/sim/play-settings.js'
import { errorMessage } from '../../shared/api/messages'
import { isAuthRequired, queryKeys } from '../../shared/api/queries'
import { watchAnswer } from './answers'
import { getFixedScene, postScene } from './api'
import { scenePath, type SceneName } from './scenes'

const PLAYS: Record<SceneName, SimPlay> = { search, learn, settings }

export function simHost(client: QueryClient, question: string, answer: string | undefined, end: SimHost['end']): SimHost {
  /** The scenes tell the reader what an error carries as `said`. */
  async function told<T>(request: Promise<T>): Promise<T> {
    try {
      return await request
    } catch (error) {
      // These requests are not in the query cache, which leads everybody to the login whose session is over.
      if (isAuthRequired(error)) void client.invalidateQueries({ queryKey: queryKeys.me })
      throw Object.assign(new Error('refused'), { said: errorMessage(error) })
    }
  }
  return {
    lab: false,
    load: (scene) => Promise.resolve(PLAYS[scene as SceneName]),
    link: (scene) => scenePath(scene as SceneName, question, answer),
    search: (query) => told(postScene(query)),
    learning: () => told(getFixedScene('learning')),
    settings: () => told(getFixedScene('settings')),
    // What is typed inside of the scene is another question.
    writing: (query) => watchAnswer(client, query, query === question ? answer : undefined),
    end,
  }
}
