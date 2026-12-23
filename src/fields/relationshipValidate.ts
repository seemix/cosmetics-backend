import type { RelationshipFieldSingleValidation } from 'payload'
import { relationship } from 'payload/shared'

/**
 * Стандартна перевірка зв'язку, але `filterOptions` читає пов'язаний документ без перевірки доступу, як до Payload 3.76+.
 * Потрібна там, де новіша поведінка відхиляє правильні значення:
 * - глобали: `updateGlobal` не передає `overrideAccess` у валідацію, тож виклик без користувача (міграції, скрипти) падає;
 * - касові операції: manager не має права фільтрувати `users.roles`, але обирає клієнта свого надходження.
 */
export const validateRelationshipIgnoringAccess: RelationshipFieldSingleValidation = (value, options) =>
  relationship(value, { ...options, overrideAccess: true })
