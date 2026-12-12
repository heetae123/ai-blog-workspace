import { formatDateTime } from '../../shared/format'
import { useMe } from '../../shared/api/queries'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { PasswordForm } from './PasswordForm'
import { PreferencesSection } from './PreferencesForm'
import { RecoverySection } from './RecoverySection'
import { SettingsTabs } from './SettingsTabs'
import './a10.css'

const ROLE_LABEL = { ADMIN: '관리자', USER: '일반 사용자' } as const

export default function AccountPage() {
  const me = useMe()
  return (
    <div className="page">
      <h1 className="page-title">설정</h1>
      <SettingsTabs />
      {me.isPending && <LoadingState />}
      {me.isError && !me.data && <ErrorState error={me.error} onRetry={() => void me.refetch()} />}
      {me.data && (
        <>
          <section className="card section" aria-labelledby="account-title">
            <h2 id="account-title" className="card-title">
              계정 정보
            </h2>
            <dl className="rows">
              <div className="row">
                <dt>이메일</dt>
                <dd className="clip">{me.data.email}</dd>
              </div>
              <div className="row">
                <dt>권한</dt>
                <dd>{ROLE_LABEL[me.data.role]}</dd>
              </div>
              <div className="row">
                <dt>가입일</dt>
                <dd>{formatDateTime(me.data.created_at)}</dd>
              </div>
              <div className="row">
                <dt>마지막 로그인</dt>
                <dd>{formatDateTime(me.data.last_login_at)}</dd>
              </div>
              <div className="row">
                <dt>로그인 방법</dt>
                <dd>
                  {me.data.has_password ? '이메일과 비밀번호' : 'Google 계정'}
                  {me.data.google_login_linked && me.data.has_password ? ', Google 계정' : ''}
                </dd>
              </div>
            </dl>
          </section>
          <PreferencesSection />
          <RecoverySection />
          <section className="card section" aria-labelledby="password-title">
            <h2 id="password-title" className="card-title">
              비밀번호 변경
            </h2>
            <PasswordForm hasPassword={me.data.has_password} />
          </section>
        </>
      )}
    </div>
  )
}
