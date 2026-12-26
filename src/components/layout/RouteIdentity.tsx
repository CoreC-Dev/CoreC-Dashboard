import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useMatch } from 'react-router-dom'
import { buildAdminGroups, buildMonitorItems } from '@/components/layout/navItems'
import { instancePaths } from '@/lib/instancePaths'
import { useInstanceStore } from '@/stores/instanceStore'

export function siteHost(baseUrl: string) {
  try {
    return new URL(baseUrl).host
  } catch {
    return ''
  }
}

export function usePageLabel() {
  const { t } = useTranslation()
  const home = useMatch('/')
  const settings = useMatch('/settings')
  const match = useMatch('/corec/:id/:section/:page/:name?')
  if (home) return t('instances.myInstances')
  if (settings) return t('nav.settings')
  if (match) {
    const { id, section, page, name } = match.params
    const paths = instancePaths(id)
    const items = [...buildMonitorItems(paths), ...buildAdminGroups(paths).flatMap((g) => g.items)]
    const item = items.find(
      (i) => i.path === `/corec/${encodeURIComponent(id ?? '')}/${section}/${page}`,
    )
    if (item && !name) return t(item.labelKey)
    if (item && (item.path === paths?.drivers || item.path === paths?.transports)) {
      return `${t(item.labelKey)} · ${name}`
    }
  }
  return t('shell.invalidPage')
}

export function RouteTitle() {
  const { t } = useTranslation()
  const id = useMatch('/corec/:id/*')?.params.id
  const site = useInstanceStore((s) => s.instances.find((i) => i.id === id)?.name)
  const page = usePageLabel()
  const title = id && !site ? t('shell.missingInstance') : page
  useEffect(() => {
    document.title = [title, site, 'CoreC Dashboard'].filter(Boolean).join(' — ')
  }, [title, site])
  return null
}

export function LinkRecovery({ missingInstance = false }: { missingInstance?: boolean }) {
  const { t } = useTranslation()
  const instances = useInstanceStore((s) => s.instances)
  return (
    <main className="mx-auto max-w-lg space-y-4 px-4 py-12 [overflow-wrap:anywhere]">
      <h1 className="text-xl font-semibold">
        {t(missingInstance ? 'shell.missingInstance' : 'shell.invalidPage')}
      </h1>
      <p>{t(missingInstance ? 'shell.missingInstanceHint' : 'shell.invalidPageHint')}</p>
      {instances.length > 0 && (
        <nav aria-label={t('instances.switchInstance')} className="space-y-2">
          <h2 className="font-semibold">{t('shell.chooseSite')}</h2>
          {instances.map(({ id, name, baseUrl }) => {
            const paths = instancePaths(id)
            return (
              paths && (
                <Link
                  key={id}
                  to={paths.dashboard}
                  className="block rounded-xl border bg-card p-3 hover:underline"
                >
                  <bdi>{name}</bdi>{' '}
                  <span className="text-sm text-muted-foreground">{siteHost(baseUrl)}</span>
                </Link>
              )
            )
          })}
        </nav>
      )}
      <Link to="/" className="inline-block py-2 text-primary underline">
        {t('instances.backHome')}
      </Link>
    </main>
  )
}
