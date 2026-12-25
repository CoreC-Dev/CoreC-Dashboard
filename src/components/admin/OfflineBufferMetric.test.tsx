import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { OfflineBufferMetric } from '@/components/admin/OfflineBufferMetric'
import i18n from '@/i18n'
import { parsePrometheusMetrics } from '@/lib/prometheus'

afterEach(cleanup)

const pending = 'corec_offline_buffer_pending 0'
const state = (s: string) => `corec_offline_buffer_state{state="${s}"} 1`

it.each(['unavailable', 'disabled'])('never reports zero pending as healthy when %s', (name) => {
  render(<OfflineBufferMetric metrics={parsePrometheusMetrics(`${pending}\n${state(name)}`)} />)
  expect(screen.getByText(i18n.t(`diagnostics.bufferState.${name}`))).toBeInTheDocument()
  expect(screen.queryByText(`0 ${i18n.t('diagnostics.batches')}`)).toBeNull()
})

it('distinguishes failed writes from backlog and ignores inactive labels', () => {
  const raw = `${state('degraded')}\ncorec_offline_buffer_state{state="active"} 0\n${pending}\ncorec_offline_buffer_write_errors_total 3`
  render(<OfflineBufferMetric metrics={parsePrometheusMetrics(raw)} />)
  expect(screen.getByText(i18n.t('diagnostics.bufferState.degraded'))).toBeInTheDocument()
  expect(screen.getByText(`0 ${i18n.t('diagnostics.batches')}`)).toBeInTheDocument()
  expect(
    screen.getByText(i18n.t('diagnostics.bufferWriteErrors', { count: 3 })),
  ).toBeInTheDocument()
})

it.each(['', pending, state('future'), `${state('active')}\n${state('degraded')}`])(
  'does not infer working storage from absent or ambiguous state: %s',
  (raw) => {
    render(<OfflineBufferMetric metrics={parsePrometheusMetrics(raw)} />)
    expect(screen.getByText(i18n.t('diagnostics.bufferState.unknown'))).toBeInTheDocument()
  },
)
