import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth-dev'
import { AuthenticatedChrome } from '@/components/layout/authenticated-chrome'
import { WorkNotificationsPanel } from '@/components/admin/work-notifications-panel'

export const dynamic = 'force-dynamic'

export default async function WorkNotificationsAdminPage() {
  const user = await getCurrentUser()
  if (!user) redirect('/sign-in')
  if (user.role !== 'ADMIN') redirect('/non-autorizzato')

  return (
    <AuthenticatedChrome>
      <div className="mx-auto max-w-6xl px-4 py-8">
        <h1 className="text-2xl font-semibold text-white">Notifiche email Lavori</h1>
        <p className="mt-2 max-w-2xl text-sm text-white/55">
          Diagnostica outbox, stati Brevo (ACCEPTED ≠ DELIVERED) e retry controllati. Solo ADMIN.
        </p>
        <div className="mt-6">
          <WorkNotificationsPanel />
        </div>
      </div>
    </AuthenticatedChrome>
  )
}
