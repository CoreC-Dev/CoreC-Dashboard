import { z } from 'zod'

export const tagCatalogParamsSchema = z.object({
  driver: z.string().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  cursor: z.string().optional(),
})

export const tagCatalogResponseSchema = z.object({
  tags: z
    .array(
      z.object({
        driver: z.string(),
        name: z.string(),
        address: z.string(),
        type: z.string(),
        group: z.string().optional(),
        interval: z.string().optional(),
        scale: z.number().optional(),
        offset: z.number().optional(),
        deadband: z.number().optional(),
        protect: z.string().optional(),
      }),
    )
    .max(500),
  total: z.number().int().nonnegative(),
  next_cursor: z.string().optional(),
})

export type TagCatalogParams = z.infer<typeof tagCatalogParamsSchema>
export type TagCatalogResponse = z.infer<typeof tagCatalogResponseSchema>
