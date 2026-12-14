'use client'

import { useConfig, useField, useTranslation } from '@payloadcms/ui'

import { NovaPostSearch } from '@/collections/Orders/components/NovaPostSearch'
import type { DivisionOption, SettlementOption } from '@/endpoints/novapost'
import { customT } from '@/i18n/labels'

/**
 * Пошук міста й відділення відправника в довіднику Nova Post (В28, N10) у налаштуваннях доставки.
 * Стоїть у рядку масиву `sender.divisions`: заповнює приховані групи `settlement` і `division` цього рядка
 * й показує вибране в полях пошуку; вибір іншого міста стирає відділення.
 */
export const SenderDivisionPicker = ({ path }: { path: string }) => {
  const { config } = useConfig()
  const { t } = useTranslation()
  const tc = customT(t)
  const api = config.routes.api
  // Шлях самого UI-поля — `sender.divisions.<n>.divisionPicker`; сусідні поля рядка — від його батька.
  const row = path.slice(0, path.lastIndexOf('.'))

  const settlementRef = useField<string>({ path: `${row}.settlement.ref` })
  const settlementName = useField<string>({ path: `${row}.settlement.name` })
  const divisionRef = useField<string>({ path: `${row}.division.ref` })
  const divisionName = useField<string>({ path: `${row}.division.name` })
  const divisionNumber = useField<string>({ path: `${row}.division.number` })

  const clearDivision = () => {
    divisionRef.setValue('')
    divisionName.setValue('')
    divisionNumber.setValue('')
  }

  const pickSettlement = (item: SettlementOption) => {
    if (item.ref !== settlementRef.value) clearDivision()
    settlementRef.setValue(item.ref)
    settlementName.setValue(item.name)
  }

  const clearSettlement = () => {
    clearDivision()
    settlementRef.setValue('')
    settlementName.setValue('')
  }

  const pickDivision = (item: DivisionOption) => {
    divisionRef.setValue(item.ref)
    divisionName.setValue(item.name)
    divisionNumber.setValue(item.number)
  }

  const currentSettlement = settlementRef.value || ''
  const divisionText = [divisionName.value, divisionNumber.value && `№${divisionNumber.value}`].filter(Boolean).join(', ')

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }}>
      <NovaPostSearch<SettlementOption>
        label={tc('custom:addressPicker:settlement')}
        onClear={clearSettlement}
        onPick={pickSettlement}
        optionLabel={(item) => [item.name, item.region].filter(Boolean).join(', ')}
        url={(q) => (q.length < 2 ? null : `${api}/novapost/settlements?${new URLSearchParams({ q })}`)}
        value={settlementName.value || ''}
      />
      {currentSettlement && (
        <NovaPostSearch<DivisionOption>
          key={currentSettlement}
          label={tc('custom:addressPicker:division')}
          onClear={clearDivision}
          onPick={pickDivision}
          optionLabel={(item) => [item.name, item.number && `№${item.number}`, item.address].filter(Boolean).join(', ')}
          url={(q) =>
            q.length === 1
              ? null
              : `${api}/novapost/divisions?${new URLSearchParams({ settlementRef: currentSettlement, type: 'warehouse', q })}`
          }
          value={divisionText}
        />
      )}
    </div>
  )
}
