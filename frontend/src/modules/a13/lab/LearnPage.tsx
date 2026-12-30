// "신경망 배우기" of the RAG lab (docs/planning/B02_RAG_LAB_2D.md, phase 1). The step and its small screen are in the
// address. All numbers are calculated here in the browser by the practice network; nothing is asked of a server.
import { useState } from 'react'
import { Navigate, useParams } from 'react-router'
import { ErrorState, LoadingState } from '../../../shared/ui/StateViews'
import { word } from './words'
import { AnyWord, Why } from './screens/why'
import { Calculation, Checks } from './screens/proof'
import { Down, Together } from './screens/down'
import { FormulaCell, FormulaChance, Formulas, type FormulaProps } from './screens/formulas'
import { FormulaGradient, FormulaLikeness, FormulaLoss, FormulaUpdate } from './screens/formulas2'
import { Loss, Slope } from './screens/slope'
import { Network, OneWire } from './screens/network'
import { OneProblem, Path } from './screens/path'
import { Swap } from './screens/swap'
import { Ways } from './screens/ways'
import { useLab, type Lab } from './start'
import { isStep, stepPath, type StepId } from './steps'
import './lab.css'
import type { Picks } from './helpers'

const SCREENS: Record<StepId, (props: FormulaProps) => React.ReactNode> = {
  network: Network,
  wire: OneWire,
  ways: Ways,
  path: Path,
  one: OneProblem,
  why: Why,
  word: AnyWord,
  calc: Calculation,
  check: Checks,
  swap: Swap,
  loss: Loss,
  slope: Slope,
  down: Down,
  together: Together,
  formulas: Formulas,
  'f-cell': FormulaCell,
  'f-chance': FormulaChance,
  'f-loss': FormulaLoss,
  'f-gradient': FormulaGradient,
  'f-update': FormulaUpdate,
  'f-likeness': FormulaLikeness,
}

/** The choices of the formula screens start as in the mock-ups: 토끼·당근, the fourth cell; 밥 next to 사료 and 버스. */
const firstPicks = (lab: Lab): Picks => ({ problem: lab.problems.indexOf(lab.problem), cell: 3, words: [word('밥'), word('사료'), word('버스')] })

export default function LearnPage() {
  const { step } = useParams()
  const { data: lab, isError, refetch } = useLab()
  const [picks, setPicks] = useState<Picks>()
  if (!isStep(step)) return <Navigate to={stepPath('network')} replace />
  if (isError)
    return (
      <div className="page">
        <ErrorState message="배우기 화면에 필요한 숫자를 불러오지 못했습니다." onRetry={() => void refetch()} />
      </div>
    )
  if (!lab) return <LoadingState label="연습용 신경망을 배우게 하는 중…" />
  const Step = SCREENS[step]
  return <Step key={step} lab={lab} picks={picks ?? firstPicks(lab)} onPick={setPicks} />
}
