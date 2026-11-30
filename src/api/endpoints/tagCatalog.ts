import { apiRequest } from '@/api/client'
import {
  type TagCatalogParams,
  type TagCatalogResponse,
  tagCatalogParamsSchema,
  tagCatalogResponseSchema,
} from '@/types/tagCatalog'

/** Configured point inventory; does not fetch values or connection settings. */
export const getTagsCatalog = async (
  params: TagCatalogParams = {},
): Promise<TagCatalogResponse> => {
  const parsed = tagCatalogParamsSchema.parse(params)
  const query = new URLSearchParams()
  if (parsed.driver) query.set('driver', parsed.driver)
  if (parsed.limit !== undefined) query.set('limit', String(parsed.limit))
  if (parsed.cursor) query.set('cursor', parsed.cursor)
  const suffix = query.size > 0 ? `?${query.toString()}` : ''
  return tagCatalogResponseSchema.parse(await apiRequest<unknown>(`/tags/catalog${suffix}`))
}
