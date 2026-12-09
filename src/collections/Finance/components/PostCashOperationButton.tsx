'use client'

import {
  Button,
  ConfirmationModal,
  toast,
  useDocumentInfo,
  useForm,
  useFormProcessing,
  useModal,
  useTranslation,
} from '@payloadcms/ui'

import { customT } from '@/i18n/labels'

const MODAL_SLUG = 'cash-operation-save-and-post'

/**
 * Кнопка «Зберегти і провести» в панелі керування касовою операцією: для нової й для збереженої
 * чернетки. Натискання: перевірка форми як при «Зберегти», підтвердження (проведене не редагується),
 * далі відправка форми: наявна чернетка — стандартним update зі `status: 'posted'`, нова — на
 * `POST /cash-operations/post`. При помилці сервера не зберігається нічого, правки лишаються у формі.
 */
export const PostCashOperationButton = () => {
  const { id, action, data: savedData } = useDocumentInfo()
  const { validateForm, setSubmitted, submit } = useForm()
  const processing = useFormProcessing()
  const { t } = useTranslation()
  const { openModal } = useModal()

  const tc = customT(t)
  if (id && savedData?.status !== 'draft') return null

  const open = async () => {
    // Як при «Зберегти»: помилки полів підсвічуються, вікно не відкривається.
    if (!(await validateForm())) {
      setSubmitted(true)
      toast.error(t('error:correctInvalidFields'))
      return
    }
    openModal(MODAL_SLUG)
  }

  const post = async () => {
    if (id) {
      await submit({ overrides: { status: 'posted' } })
      return
    }
    // Та сама адреса, що в «Зберегти» (з параметрами мови), з `/post` після шляху колекції.
    const [path, query] = (action ?? '').split('?')
    await submit({ action: `${path}/post${query ? `?${query}` : ''}`, method: 'POST' })
  }

  return (
    <>
      <Button buttonStyle="secondary" disabled={processing} margin={false} onClick={open} size="medium">
        {tc('custom:cashForm:saveAndPost')}
      </Button>
      <ConfirmationModal
        modalSlug={MODAL_SLUG}
        heading={tc('custom:cashForm:postHeading')}
        body={tc('custom:cashForm:postConfirm')}
        confirmLabel={tc('custom:cashForm:saveAndPost')}
        onConfirm={post}
      />
    </>
  )
}
