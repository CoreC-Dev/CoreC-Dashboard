// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { ApiError } from '@/api/client'
import * as api from '@/api/endpoints'
import { ConfigBackupsPanel } from '@/components/admin/ConfigBackupsPanel'
import i18n from '@/i18n'
import { useConfigStore } from '@/stores/configStore'
import { useConnectionStore } from '@/stores/connectionStore'

vi.mock('@/api/endpoints', () => ({
  getConfigsRaw: vi.fn(),
  getConfigBackups: vi.fn(),
  getConfigBackupContent: vi.fn(),
  getConfigBackupPreview: vi.fn(),
  restoreConfigBackup: vi.fn(),
  validateConfigs: vi.fn(),
  createConfigBackup: vi.fn(),
}))

const BACKUPS = [
  { name: '1767225600123456789.yaml', timestamp: '2026-01-01T00:00:00Z', size: 2048 },
  { name: '1767225500000000000.yaml', timestamp: '2025-12-31T23:58:20Z', size: 1987 },
]
const CURRENT_YAML = 'global:\n  log-level: info\n  api:\n    listen: ":9090"\n'
const BACKUP_YAML = 'global:\n  log-level: debug\n  api:\n    listen: ":9090"\n'
const DIGEST = 'a'.repeat(64)
const target = { instanceId: 'test', baseUrl: 'http://test', secret: '' }

function renderPanel() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: 3 } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <ConfigBackupsPanel />
    </QueryClientProvider>,
  )
}

async function openRestore() {
  renderPanel()
  fireEvent.click((await screen.findAllByRole('button', { name: 'Restore' }))[0])
  expect(await screen.findByText('Restore Config Backup')).toBeTruthy()
  return screen.getByRole('button', { name: 'Restore Now' })
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  vi.resetAllMocks()
  setActiveConnection(target)
  useConnectionStore.setState({ isConnected: true })
  useConfigStore.getState().replaceFromServer(CURRENT_YAML, '"before"')
  vi.mocked(api.getConfigBackups).mockResolvedValue({ backups: BACKUPS })
  vi.mocked(api.getConfigsRaw).mockImplementation(async (onVersion) => {
    onVersion?.('"before"', { capabilities: ['conditional-restore', 'backup-sha256'], env: 'none' })
    return CURRENT_YAML
  })
  vi.mocked(api.getConfigBackupContent).mockResolvedValue(BACKUP_YAML)
  vi.mocked(api.getConfigBackupPreview).mockResolvedValue({
    yaml: BACKUP_YAML,
    backupSHA256: DIGEST,
  })
  vi.mocked(api.validateConfigs).mockResolvedValue({
    valid: true,
    warnings: ['management API at risk'],
    env_materialization: false,
  })
  vi.mocked(api.restoreConfigBackup).mockResolvedValue({
    outcome: 'restored',
    backupSHA256: DIGEST,
    receipt: { etag: '"after"', apply: 'applied' },
  })
})

afterEach(() => {
  cleanup()
  setActiveConnection(null)
  useConfigStore.getState().reset()
})

describe('ConfigBackupsPanel', () => {
  it('renders the backup rows with timestamp and size', async () => {
    renderPanel()
    expect(await screen.findByText(/1767225600123456789\.yaml/)).toBeTruthy()
    expect(screen.getByText(/2.0 KB/)).toBeTruthy()
    expect(screen.getByText(/1.9 KB/)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Restore' })).toHaveLength(2)
  })

  it('renders the empty state when no backups are retained', async () => {
    vi.mocked(api.getConfigBackups).mockResolvedValue({ backups: [] })
    renderPanel()
    expect(await screen.findByText('No server-side backups yet')).toBeTruthy()
  })

  it('opens a read-only diff without authorizing restore', async () => {
    renderPanel()
    fireEvent.click((await screen.findAllByRole('button', { name: 'Diff' }))[0])
    expect(await screen.findByText('Backup vs Current Config')).toBeTruthy()
    expect(await screen.findByText('log-level: info')).toBeTruthy()
    expect(screen.getByText('log-level: debug')).toBeTruthy()
    expect(api.getConfigBackupContent).toHaveBeenCalledWith(BACKUPS[0].name)
    expect(api.restoreConfigBackup).not.toHaveBeenCalled()
  })

  it.each([false, true])(
    'requires one informed version-bound confirmation and preserves pending edits (dirty: %s)',
    async (dirty) => {
      if (dirty) useConfigStore.getState().updateGlobalField('log-level', 'warn')
      const confirm = await openRestore()
      expect(await screen.findByText(/management API at risk/)).toBeVisible()
      expect(screen.getByText(/automatic backup can fail/)).toBeVisible()
      expect(screen.getByText(/Server backup → entire configuration/)).toHaveTextContent(
        BACKUPS[0].name,
      )
      expect(screen.getByText(/Target instance: test/)).toBeVisible()
      expect(screen.getByText(/Base version: "before"/)).toBeVisible()
      expect(screen.getByText('log-level: debug')).toBeVisible()
      expect(confirm.className).toContain('bg-destructive')
      expect(api.validateConfigs).toHaveBeenCalledExactlyOnceWith(BACKUP_YAML, '"before"')
      expect(api.restoreConfigBackup).not.toHaveBeenCalled()
      fireEvent.click(confirm)
      expect(await screen.findByText(/Backup restored/)).toBeVisible()
      expect(api.restoreConfigBackup).toHaveBeenCalledExactlyOnceWith({
        name: BACKUPS[0].name,
        ifMatch: '"before"',
        backupSHA256: DIGEST,
      })
      expect(useConfigStore.getState()).toMatchObject({
        savedETag: '"after"',
        savedYaml: BACKUP_YAML,
        dirty,
        workingETag: dirty ? '"before"' : '"after"',
        workingConfig: { global: { 'log-level': dirty ? 'warn' : 'debug' } },
      })
    },
  )

  it.each([undefined, '"before"'])(
    'blocks an old server even if it returns an ETag (%s)',
    async (etag) => {
      vi.mocked(api.getConfigsRaw).mockImplementation(async (onVersion) => {
        onVersion?.(etag)
        return CURRENT_YAML
      })
      const confirm = await openRestore()
      expect(await screen.findByText(/Restore is disabled/)).toBeVisible()
      expect(confirm).toBeDisabled()
      fireEvent.click(confirm)
      expect(api.restoreConfigBackup).not.toHaveBeenCalled()
      expect(api.validateConfigs).not.toHaveBeenCalled()
    },
  )

  it.each(['conditional-restore', 'backup-sha256', 'digest'])(
    'refuses to validate or dispatch a restore without %s',
    async (missing) => {
      const capabilities = ['conditional-restore', 'backup-sha256'].filter((c) => c !== missing)
      vi.mocked(api.getConfigsRaw).mockImplementation(async (onVersion) => {
        onVersion?.('"before"', { capabilities, env: 'none' })
        return CURRENT_YAML
      })
      if (missing === 'digest') {
        vi.mocked(api.getConfigBackupPreview).mockResolvedValue({
          yaml: BACKUP_YAML,
          backupSHA256: undefined,
        })
      }
      const confirm = await openRestore()
      expect(await screen.findByText(/Restore is disabled/)).toBeVisible()
      expect(confirm).toBeDisabled()
      fireEvent.click(confirm)
      expect(api.validateConfigs).not.toHaveBeenCalled()
      expect(api.restoreConfigBackup).not.toHaveBeenCalled()
    },
  )

  it('requires a fresh preview and approval after a same-name replacement with unchanged active ETag', async () => {
    const before = useConfigStore.getState()
    const confirm = await openRestore()
    await waitFor(() => expect(confirm).toBeEnabled())
    const replacement = BACKUP_YAML.replace('debug', 'error')
    const digest = 'b'.repeat(64)
    vi.mocked(api.getConfigBackupPreview).mockResolvedValue({
      yaml: replacement,
      backupSHA256: digest,
    })
    vi.mocked(api.restoreConfigBackup).mockRejectedValueOnce(new ApiError(412, 'backup changed'))
    fireEvent.click(confirm)
    expect(await screen.findByText(/originally previewed/)).toBeVisible()
    expect(confirm).toBeDisabled()
    expect(api.restoreConfigBackup).toHaveBeenCalledExactlyOnceWith({
      name: BACKUPS[0].name,
      ifMatch: '"before"',
      backupSHA256: DIGEST,
    })
    expect(useConfigStore.getState()).toBe(before)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click((await screen.findAllByRole('button', { name: 'Restore' }))[0])
    expect(await screen.findByText('log-level: error')).toBeVisible()
    const retry = screen.getByRole('button', { name: 'Restore Now' })
    await waitFor(() => expect(retry).toBeEnabled())
    expect(api.validateConfigs).toHaveBeenLastCalledWith(replacement, '"before"')
    expect(api.restoreConfigBackup).toHaveBeenCalledTimes(1)
    vi.mocked(api.restoreConfigBackup).mockResolvedValueOnce({
      outcome: 'restored',
      backupSHA256: digest,
      receipt: { etag: '"after"', apply: 'applied' },
    })
    fireEvent.click(retry)
    expect(await screen.findByText(/Backup restored/)).toBeVisible()
    expect(api.restoreConfigBackup).toHaveBeenLastCalledWith({
      name: BACKUPS[0].name,
      ifMatch: '"before"',
      backupSHA256: digest,
    })
    expect(useConfigStore.getState()).toMatchObject({
      savedYaml: replacement,
      savedETag: '"after"',
    })
  })

  it.each([undefined, 'b'.repeat(64)])(
    'does not attribute preview YAML to an unverified receipt (%s)',
    async (backupSHA256) => {
      vi.mocked(api.restoreConfigBackup).mockResolvedValue({
        outcome: 'restored',
        backupSHA256,
        receipt: { etag: '"after"', apply: 'applied' },
      })
      const before = useConfigStore.getState()
      const confirm = await openRestore()
      await waitFor(() => expect(confirm).toBeEnabled())
      fireEvent.click(confirm)
      expect(await screen.findByText(/could not verify/)).toBeVisible()
      expect(useConfigStore.getState()).toBe(before)
      expect(api.restoreConfigBackup).toHaveBeenCalledTimes(1)
    },
  )

  it('refreshes the comparison only after 412; does not retry with a new version', async () => {
    const draft = useConfigStore.getState()
    const confirm = await openRestore()
    await waitFor(() => expect(confirm).toBeEnabled())
    vi.mocked(api.getConfigsRaw).mockResolvedValueOnce(CURRENT_YAML.replace('info', 'error'))
    vi.mocked(api.restoreConfigBackup).mockRejectedValueOnce(new ApiError(412, 'stale'))
    fireEvent.click(confirm)
    expect(await screen.findByText('log-level: error')).toBeVisible()
    expect(screen.getByText(/latest server configuration/)).toBeVisible()
    expect(confirm).toBeDisabled()
    fireEvent.click(confirm)
    expect(api.restoreConfigBackup).toHaveBeenCalledTimes(1)
    expect(useConfigStore.getState()).toBe(draft)
  })

  it('reports an accepted but unsaved restore without repeating the reload', async () => {
    vi.mocked(api.restoreConfigBackup).mockResolvedValue({
      outcome: 'restored',
      backupSHA256: DIGEST,
      receipt: { etag: '"after"', apply: 'applied', persistence: 'failed' },
    })
    const confirm = await openRestore()
    await waitFor(() => expect(confirm).toBeEnabled())
    fireEvent.click(confirm)
    expect(await screen.findByText(/may be lost on restart/)).toBeVisible()
    expect(api.restoreConfigBackup).toHaveBeenCalledTimes(1)
    expect(useConfigStore.getState().savedETag).toBe('"after"')
  })

  it('never submits an empty or unreadable backup for validation or restore', async () => {
    vi.mocked(api.getConfigBackupPreview).mockResolvedValue({ yaml: '', backupSHA256: DIGEST })
    const confirm = await openRestore()
    expect(await screen.findByText(/apply is disabled/)).toBeVisible()
    expect(confirm).toBeDisabled()
    expect(api.validateConfigs).not.toHaveBeenCalled()
    expect(api.restoreConfigBackup).not.toHaveBeenCalled()
  })

  it('keeps the rejection in the dialog and blocks duplicate confirmation', async () => {
    vi.mocked(api.restoreConfigBackup).mockResolvedValue({
      outcome: 'rejected',
      status: 400,
      error: 'api.secret must be set',
    })
    const confirm = await openRestore()
    await waitFor(() => expect(confirm).toBeEnabled())
    fireEvent.click(confirm)
    expect(await screen.findByText(/api.secret must be set/)).toBeVisible()
    expect(confirm).toBeDisabled()
  })

  it('cannot restore to a switched instance; cancellation leaves the list usable', async () => {
    const confirm = await openRestore()
    await waitFor(() => expect(confirm).toBeEnabled())
    setActiveConnection({ ...target, instanceId: 'other' })
    fireEvent.click(confirm)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findAllByRole('button', { name: 'Restore' })).toHaveLength(2)
    expect(api.restoreConfigBackup).not.toHaveBeenCalled()
  })
})
