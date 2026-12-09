import type { I18nClient } from '@payloadcms/translations'

import styles from './Description.module.css'

type Props = {
  field?: { admin?: { description?: unknown } }
  i18n: I18nClient
}

/**
 * `admin.components.Description`: замість тексту під полем — іконка праворуч від мітки,
 * пояснення спливає при наведенні або фокусі. Текст береться з `admin.description` поля.
 */
export const FieldHintDescription = ({ field, i18n }: Props) => {
  const source = field?.admin?.description
  const text = typeof source === 'function' ? source({ i18n, t: i18n.t }) : source
  if (typeof text !== 'string' || !text) return null

  return (
    <span aria-label={text} className={styles.hint} role="note" tabIndex={0}>
      <span aria-hidden className={styles.icon}>
        ?
      </span>
      <span aria-hidden className={styles.text}>
        {text}
      </span>
    </span>
  )
}
