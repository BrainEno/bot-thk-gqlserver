import { BatchReferenceLoader, isPopulatedReference, referenceId } from './requestLoaders'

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
