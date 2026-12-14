'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Client, Category, ClientCategory, Work } from '@prisma/client'
import { ClientForm } from './client-form'
import { ClientPreventiviSection } from './client-preventivi-section'
import { ClientCredentialsSection } from './client-credentials-section'
import { ClientRenewalsSection } from './client-renewals-section'
import { ClientShootingsSection } from './client-shootings-section'
import { ClientPedSection } from './client-ped-section'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { User } from '@prisma/client'
import { deleteClient } from '@/app/actions/clients'
import { showToast } from '@/lib/toast'

type ClientCredential = {
  id: string
  clientId: string
  label: string
  username: string | null
  password: string | null
  notes: string | null
}

export interface ClientDetailProps {
  client: Client & {
    clientCategories: (ClientCategory & { category: Category })[]
    works: (Work & { category: Category })[]
    preventivi?: { id: string; title: string; type: string; status: string; createdAt: Date; filePath?: string | null; items: { id: string; description: string; quantity: number; unitPrice: number }[] }[]
    assignedTo?: User | null
    assignees?: { userId: string; role: string; user: User }[]
    credentials?: ClientCredential[]
  }
  allCategories: Category[]
  users: User[]
  canWrite?: boolean
  showPedSection?: boolean
  pedClients?: { id: string; name: string }[]
  pedWorks?: { id: string; title: string }[]
  pedContentsPerMonth?: number
  currentUserId?: string
  metaBusinessSuiteUrl?: string | null
  gestioneInserzioniUrl?: string | null
  renewals?: {
    id: string
    clientId: string
    serviceName: string
    domain: string | null
    renewalDate: Date
    billingDate: Date | null
    notes: string | null
    createdAt: Date
    updatedAt: Date
  }[]
  pedTaskCounts?: { monthCount: number; totalCount: number }
  clientInPed?: boolean
  categoryOverview?: { categoryId: string; categoryName: string; completed: number; total: number }[]
}

export function ClientDetail({ client, allCategories, users, canWrite = true, showPedSection = false, pedClients = [], pedWorks = [], pedContentsPerMonth = 0, currentUserId = '', metaBusinessSuiteUrl, gestioneInserzioniUrl, renewals = [], pedTaskCounts, clientInPed = false, categoryOverview = [] }: ClientDetailProps) {
  const router = useRouter()
  const [isEditOpen, setIsEditOpen] = useState(false)
  const [isDeleteOpen, setIsDeleteOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)

  return (
    <div className="min-h-screen bg-dark p-4 md:p-6">
      <div className="w-full px-4 md:w-[90vw] md:max-w-[90vw] md:px-6 mx-auto">
        <div className="flex flex-col gap-4 mb-6 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0">
            <Link href="/clients" className="text-accent hover:underline mb-2 inline-block text-sm md:text-base">
              ← Clienti
            </Link>
            <h1 className="text-2xl md:text-3xl font-bold text-white break-words">{client.name}</h1>
          </div>
          {canWrite && (
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full md:w-auto">
            <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
              <DialogTrigger asChild>
                <Button className="w-full min-h-[44px] md:w-auto md:min-h-0">Modifica Cliente</Button>
              </DialogTrigger>
              <DialogContent aria-describedby="edit-client-desc">
                <DialogHeader>
                  <DialogTitle>Modifica Cliente</DialogTitle>
                  <DialogDescription id="edit-client-desc">Modifica i dati del cliente.</DialogDescription>
                </DialogHeader>
                <ClientForm
                  client={client}
                  users={users}
                  onSuccess={() => setIsEditOpen(false)}
                />
              </DialogContent>
            </Dialog>
            <Dialog open={isDeleteOpen} onOpenChange={setIsDeleteOpen}>
              <DialogTrigger asChild>
                <Button variant="secondary" className="w-full min-h-[44px] md:w-auto md:min-h-0 text-red-400 hover:text-red-300 hover:bg-red-500/20 border-red-500/30">
                  Elimina Cliente
                </Button>
              </DialogTrigger>
              <DialogContent aria-describedby="delete-client-desc">
                <DialogHeader>
                  <DialogTitle>Elimina cliente</DialogTitle>
                  <DialogDescription id="delete-client-desc">Questa azione non può essere annullata.</DialogDescription>
                </DialogHeader>
                <p className="text-white/80 text-sm">
                  Stai per eliminare <strong>{client.name}</strong>. Verranno eliminati anche tutti i lavori, i preventivi e i dati collegati. Questa azione non può essere annullata.
                </p>
                <div className="flex justify-end gap-2 mt-4">
                  <Button variant="secondary" onClick={() => setIsDeleteOpen(false)} disabled={isDeleting}>
                    Annulla
                  </Button>
                  <Button
                    className="bg-red-600 hover:bg-red-700 text-white"
                    disabled={isDeleting}
                    onClick={async () => {
                      setIsDeleting(true)
                      try {
                        await deleteClient(client.id)
                        showToast('Cliente eliminato', 'success')
                        setIsDeleteOpen(false)
                        router.push('/clients')
                      } catch (e) {
                        showToast(e instanceof Error ? e.message : 'Errore durante l\'eliminazione', 'error')
                        setIsDeleting(false)
                      }
                    }}
                  >
                    {isDeleting ? 'Eliminazione...' : 'Elimina'}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          )}
        </div>

        {(pedTaskCounts != null || clientInPed) && (
          <div className="flex flex-wrap gap-3 mb-4 items-center">
            {pedTaskCounts != null && (
              <span className="px-3 py-1.5 rounded-md text-sm font-medium bg-white/10 text-white/90 border border-accent/20">
                Task PED: <strong>{pedTaskCounts.monthCount}</strong> (mese corrente)
                {pedTaskCounts.totalCount !== pedTaskCounts.monthCount && (
                  <> · Totale: <strong>{pedTaskCounts.totalCount}</strong></>
                )}
              </span>
            )}
            {clientInPed && (
              <span className="px-3 py-1.5 rounded-md text-sm font-medium bg-accent/20 text-accent border border-accent/40" title="Cliente presente nel PED di almeno un utente">
                Nel PED
              </span>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-3 mb-6 items-center">
          {metaBusinessSuiteUrl ? (
            <a
              href={metaBusinessSuiteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-4 py-2 rounded-md font-medium bg-accent/20 text-accent border border-accent/40 hover:bg-accent/30"
            >
              Business Suite
            </a>
          ) : (
            <span
              className="px-4 py-2 rounded-md font-medium bg-white/5 text-white/50 border border-white/10 cursor-not-allowed"
              title="Imposta link in Modifica cliente"
            >
              Business Suite
            </span>
          )}
          {gestioneInserzioniUrl ? (
            <a
              href={gestioneInserzioniUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-4 py-2 rounded-md font-medium bg-accent/20 text-accent border border-accent/40 hover:bg-accent/30"
            >
              Gestione Inserzioni
            </a>
          ) : (
            <span
              className="px-4 py-2 rounded-md font-medium bg-white/5 text-white/50 border border-white/10 cursor-not-allowed"
              title="Imposta link in Modifica cliente"
            >
              Gestione Inserzioni
            </span>
          )}
          {(!metaBusinessSuiteUrl || !gestioneInserzioniUrl) && canWrite && (
            <span className="text-white/50 text-xs">Imposta i link in Modifica cliente</span>
          )}
        </div>

        <div className="bg-dark border border-accent/20 rounded-lg p-6 mb-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="text-sm text-white/50 mb-1">Contatto</div>
              <div className="text-white">{client.contactName || '-'}</div>
            </div>
            <div>
              <div className="text-sm text-white/50 mb-1">Email</div>
              <div className="text-white">{client.email || '-'}</div>
            </div>
            <div>
              <div className="text-sm text-white/50 mb-1">Telefono</div>
              <div className="text-white">{client.phone || '-'}</div>
            </div>
            {(client as { websiteUrl?: string | null }).websiteUrl && (
              <div>
                <div className="text-sm text-white/50 mb-1">Sito web</div>
                <a href={(client as { websiteUrl: string }).websiteUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                  {(client as { websiteUrl: string }).websiteUrl}
                </a>
              </div>
            )}
            {(client as { industryCategory?: string | null }).industryCategory && (
              <div>
                <div className="text-sm text-white/50 mb-1">Categoria</div>
                <div className="text-white">{(client as { industryCategory: string }).industryCategory}</div>
              </div>
            )}
            {(client.assignedTo ||
              ((client as { assignees?: { userId: string; role: string; user: User }[] }).assignees ?? [])
                .length > 0) && (
              <div className="md:col-span-2">
                <div className="text-sm text-white/50 mb-1">Assegnatari</div>
                <div className="text-white flex flex-wrap gap-2">
                  {client.assignedTo && (
                    <span className="px-2 py-0.5 rounded bg-accent/20 text-accent font-medium">
                      {client.assignedTo.name} (owner)
                    </span>
                  )}
                  {((client as { assignees?: { userId: string; role: string; user: User }[] }).assignees ?? [])
                    .filter(
                      (a) =>
                        a.role !== 'OWNER' &&
                        a.userId !== client.assignedToUserId &&
                        a.userId !== client.assignedTo?.id
                    )
                    .map((a) => (
                      <span key={a.userId} className="text-white/90">
                        {a.user.name}
                      </span>
                    ))}
                </div>
              </div>
            )}
            {client.notes && (
              <div className="md:col-span-2">
                <div className="text-sm text-white/50 mb-1">Note</div>
                <div className="text-white">{client.notes}</div>
              </div>
            )}
          </div>
        </div>

        <ClientCredentialsSection
          clientId={client.id}
          credentials={client.credentials ?? []}
          canWrite={canWrite ?? false}
        />

        <ClientRenewalsSection
          clientId={client.id}
          initialRenewals={renewals}
          canWrite={canWrite ?? false}
        />

        <ClientShootingsSection
          clientId={client.id}
          canWrite={canWrite ?? false}
        />

        {categoryOverview.length > 0 && (
          <div className="bg-dark border border-accent/20 rounded-lg p-6 mb-6">
            <h2 className="text-lg font-semibold text-white mb-4">Overview categorie (mese corrente)</h2>
            <div className="space-y-3">
              {categoryOverview.map(({ categoryId, categoryName, completed, total }) => {
                const pct = total === 0 ? 0 : Math.round((completed / total) * 100)
                return (
                  <div key={categoryId}>
                    <div className="flex justify-between text-sm mb-1">
                      <span className="text-white/80">{categoryName}</span>
                      <span className="text-white/60">{completed}/{total} · {pct}%</span>
                    </div>
                    <div className="h-2 bg-white/10 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-accent rounded-full transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {showPedSection && (
          <div className="mb-6">
            {pedTaskCounts != null && (
              <p className="text-sm text-white/60 mb-2">
                Task PED associate a questo cliente: <strong className="text-white/90">{pedTaskCounts.monthCount}</strong> questo mese
                {pedTaskCounts.totalCount !== pedTaskCounts.monthCount && (
                  <> · Totale: <strong>{pedTaskCounts.totalCount}</strong></>
                )}
              </p>
            )}
            <ClientPedSection
              clientId={client.id}
              clientName={client.name}
              clients={pedClients.length > 0 ? pedClients : [{ id: client.id, name: client.name }]}
              works={pedWorks}
              canWrite={canWrite}
              initialContentsPerMonth={pedContentsPerMonth}
              users={users.map((u) => ({ id: u.id, name: u.name }))}
              currentUserId={currentUserId}
            />
          </div>
        )}

        <ClientPreventiviSection
          clientId={client.id}
          clientName={client.name}
          preventivi={client.preventivi ?? []}
          allClients={[{ id: client.id, name: client.name }]}
          canWrite={canWrite}
        />
      </div>
    </div>
  )
}

