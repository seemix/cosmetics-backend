const OBJECT_ID = /^[a-f\d]{24}$/i

/**
 * Лише коректні ObjectId з недовірених значень (тіло запиту, гостьовий кошик).
 * Payload >= 3.76 на `where: { id: { in: [...] } }` з некоректним id кидає CastError (500), а не ігнорує його.
 */
export const filterObjectIds = (ids: unknown[]): string[] =>
  ids.filter((id): id is string => typeof id === 'string' && OBJECT_ID.test(id))
