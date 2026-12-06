import { BatchReferenceLoader, isPopulatedReference, referenceId } from './requestLoaders'

/** Read a GraphQL root field from either a document or TypeGraphQL's converted `_doc`. */
export const sourceField = (source: object, field: string): unknown => {
    const value = source as Record<string, unknown> & { _doc?: Record<string, unknown> }
    const fieldValue = value[field]
    return fieldValue !== undefined ? fieldValue : value._doc?.[field]
}

export const resolveReference = async <T extends object>(
    reference: unknown,
    loader: BatchReferenceLoader<T>
): Promise<T | null> => {
    if (isPopulatedReference<T>(reference)) return reference
    const id = referenceId(reference)
    return id ? loader.load(id) : null
}

export const resolveReferenceList = async <T extends object>(
    references: readonly unknown[] | null | undefined,
    loader: BatchReferenceLoader<T>
): Promise<T[]> => {
    if (!references?.length) return []
    const values = await Promise.all(references.map((reference) => resolveReference(reference, loader)))
    return values.filter((value) => value !== null) as unknown as T[]
}
