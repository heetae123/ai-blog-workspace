// What the 3D scenes need of the workspace around them. The lab hands in its own (rag/aibw_rag/web/sim/lab.js).
import type { QueryClient } from '@tanstack/react-query'
import type { SimHost, SimPlay } from '@aibw/sim/sim.js'
import * as learn from '@aibw/sim/play-learn.js'
import * as search from '@aibw/sim/play-search.js'
import * as settings from '@aibw/sim/play-settings.js'
import { errorMessage } from '../../shared/api/messages'
import { watchAnswer } from './answers'
import { getFixedScene, postScene } from './api'
import { scenePath, type SceneName } from './scenes'

const PLAYS: Record<SceneName, SimPlay> = { search, learn, settings }

/** The scenes tell the reader what an error carries as `said`. */
async function told<T>(request: Promise<T>): Promise<T> {
  try {
    return await request
  } catch (error) {
    throw Object.assign(new Error('refused'), { said: errorMessage(error) })
  }
}

export function simHost(client: QueryClient, question: string, end: SimHost['end']): SimHost {
  return {
    lab: false,
    load: (scene) => Promise.resolve(PLAYS[scene as SceneName]),
    link: (scene) => scenePath(scene as SceneName, question),
    search: (query) => told(postScene(query)),
    learning: () => told(getFixedScene('learning')),
    settings: () => told(getFixedScene('settings')),
    writing: (query) => watchAnswer(client, query),
    end,
  }
}
