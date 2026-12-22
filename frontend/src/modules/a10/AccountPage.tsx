import { formatDateTime, formatDayTime } from '../../shared/format'
import { useMe } from '../../shared/api/queries'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { PasswordForm } from './PasswordForm'
import { PreferencesSection } from './PreferencesForm'
import { RecoverySection } from './RecoverySection'
import { SettingsSection } from './SettingsSection'
import './a10.css'

const ROLE_LABEL = { ADMIN: '관리자', USER: '일반 사용자' } as const

export default function AccountPage() {
  const me = useMe()
  return (
    <div className="page">
      <h1 className="page-title">설정</h1>
      {me.isPending && <LoadingState />}
      {me.isError && !me.data && <ErrorState error={me.error} onRetry={() => void me.refetch()} />}
      {me.data && (
        <>
          <PreferencesSection />
          <SettingsSection id="account-title" title="계정 정보">
            <dl className="a10-facts">
              <div>
                <dt>이메일</dt>
                <dd className="clip">{me.data.email}</dd>
              </div>
              <div>
                <dt>권한</dt>
                <dd>{ROLE_LABEL[me.data.role]}</dd>
              </div>
              <div>
                <dt>가입일</dt>
                <dd>{formatDateTime(me.data.created_at)}</dd>
              </div>
              <div>
                <dt>마지막 로그인</dt>
                <dd>{formatDayTime(me.data.last_login_at)}</dd>
              </div>
              <div>
                <dt>로그인 방법</dt>
                <dd>
                  {me.data.has_password ? '이메일과 비밀번호' : 'Google 계정'}
                  {me.data.google_login_linked && me.data.has_password ? ', Google 계정' : ''}
                </dd>
              </div>
            </dl>
          </SettingsSection>
          <SettingsSection id="password-title" title="비밀번호 변경" lead={me.data.has_password ? '바꾸면 다른 기기의 로그인은 모두 해제됩니다.' : undefined}>
            <PasswordForm hasPassword={me.data.has_password} />
          </SettingsSection>
          <RecoverySection />
        </>
      )}
    </div>
  )
}
