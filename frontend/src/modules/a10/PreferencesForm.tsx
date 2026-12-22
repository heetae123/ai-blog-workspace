import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { patchPreferences } from '../../shared/api/auth'
import { errorMessage } from '../../shared/api/messages'
import type { Preferences } from '../../shared/api/models'
import { queryKeys, usePreferences } from '../../shared/api/queries'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { SettingsSection } from './SettingsSection'

const DEFAULT_PREFERENCES: Preferences = { theme: 'system', language: 'ko', font_scale: 1.0, notifications: true }

const THEME_LABEL: Record<Preferences['theme'], string> = { system: '기기 설정 따르기', light: '밝게', dark: '어둡게' }
const LANGUAGE_LABEL: Record<Preferences['language'], string> = { ko: '한국어', en: 'English (번역은 아직 제공되지 않습니다)' }

function sameValues(a: Preferences, b: Preferences): boolean {
  return a.theme === b.theme && a.language === b.language && a.font_scale === b.font_scale && a.notifications === b.notifications
}

export function PreferencesSection() {
  const prefs = usePreferences()
  return (
    <SettingsSection id="prefs-title" title="화면 설정" lead="저장을 누르면 바로 바뀝니다.">
      {prefs.isPending && <LoadingState />}
      {prefs.isError && <ErrorState error={prefs.error} onRetry={() => void prefs.refetch()} />}
      {prefs.data && <PreferencesForm saved={prefs.data} />}
    </SettingsSection>
  )
}

function PreferencesForm({ saved }: { saved: Preferences }) {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<Preferences>(saved)
  const [result, setResult] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  const save = useMutation({
    mutationFn: (values: Preferences) => patchPreferences(values),
    onSuccess: (stored) => {
      queryClient.setQueryData(queryKeys.preferences, stored)
      setDraft(stored)
      setResult({ kind: 'success', text: '저장했습니다.' })
    },
    onError: (err) => setResult({ kind: 'error', text: `저장하지 못했습니다. ${errorMessage(err)}` }),
  })

  const dirty = !sameValues(draft, saved)
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    setResult(null)
    save.mutate(draft)
  }

  return (
    <form className="form a10-form" onSubmit={onSubmit} aria-label="화면 설정">
      <div className="a10-line">
        <fieldset className="a10-theme">
          <legend>테마</legend>
          <div className="seg">
            {(Object.keys(THEME_LABEL) as Preferences['theme'][]).map((k) => (
              <label key={k}>
                <input type="radio" name="pref-theme" value={k} checked={draft.theme === k} onChange={() => setDraft({ ...draft, theme: k })} />
                <span>{THEME_LABEL[k]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor="pref-language">언어</label>
          <select id="pref-language" value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value as Preferences['language'] })}>
            {(Object.keys(LANGUAGE_LABEL) as Preferences['language'][]).map((k) => (
              <option key={k} value={k}>
                {LANGUAGE_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="a10-line a10-line-mid">
        <div className="a10-font">
          <label htmlFor="pref-font">글자 크기</label>
          <input
            id="pref-font"
            type="range"
            min={0.8}
            max={1.5}
            step={0.1}
            value={draft.font_scale}
            aria-valuetext={`${Math.round(draft.font_scale * 100)}퍼센트`}
            onChange={(e) => setDraft({ ...draft, font_scale: Math.round(Number(e.target.value) * 10) / 10 })}
          />
          <output htmlFor="pref-font">{Math.round(draft.font_scale * 100)}%</output>
        </div>
        <div className="field-check">
          <input id="pref-notifications" type="checkbox" checked={draft.notifications} onChange={(e) => setDraft({ ...draft, notifications: e.target.checked })} />
          <label htmlFor="pref-notifications">작업 알림 받기</label>
        </div>
      </div>
      {result && <Banner kind={result.kind}>{result.text}</Banner>}
      <div className="actions">
        <button type="submit" className="btn" disabled={!dirty || save.isPending}>
          {save.isPending ? '저장 중…' : '저장'}
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          disabled={save.isPending || sameValues(saved, DEFAULT_PREFERENCES)}
          onClick={() => {
            setResult(null)
            save.mutate(DEFAULT_PREFERENCES)
          }}
        >
          기본값으로 되돌리기
        </button>
      </div>
    </form>
  )
}
