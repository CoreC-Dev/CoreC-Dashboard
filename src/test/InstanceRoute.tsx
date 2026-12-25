import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

export function InstanceRoute({
  page,
  id = 'inst-1',
  search = '',
  children,
}: {
  page: `admin/${string}` | `monitor/${string}`
  id?: string
  search?: string
  children: ReactNode
}) {
  return (
    <MemoryRouter initialEntries={[`/corec/${encodeURIComponent(id)}/${page}${search}`]}>
      <Routes>
        <Route path={`/corec/:id/${page}`} element={children} />
      </Routes>
    </MemoryRouter>
  )
}
