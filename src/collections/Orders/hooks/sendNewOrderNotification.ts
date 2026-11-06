import axios from 'axios'
import type { CollectionAfterChangeHook } from 'payload'

import { emailHeader } from '@/email-templates/email-header'
import { emailFooter } from '@/email-templates/email-footer'
import { generateOrderEmailHtml } from '@/email-templates/new-order'
import { getNormalizedOrders } from '@/collections/Orders/services/getNormalizedOrders'
import { buildTelegramMessage } from '@/collections/Orders/services/buildTelegramMessage'
import { isQueuedAfterCommit, runAfterCommit } from '@/services/notifications/afterCommit'
import { sendEmailSafely } from '@/services/notifications/email'
import { callTelegram } from '@/services/notifications/telegram'
import { SHIPMENT_STATUS_CONTEXT } from '@/services/novapost/tracking'

type HookArgs = Parameters<CollectionAfterChangeHook>[0]

export const sendNewOrderNotification: CollectionAfterChangeHook = async (args) => {
  // Швидка продажа в магазині: без листа й повідомлення в Telegram.
  if (args.doc?.quickSale === true) return
  // Оновлення статусу доставки (N8) пише лише `shipment`: замовлення для повідомлення не змінилося.
  if (args.context?.[SHIPMENT_STATUS_CONTEXT]) return

  // Хук виконується до коміту транзакції. Якщо транзакцію відкрив ендпоінт (createOrder, shipOrder),
  // сповіщення підуть лише після коміту, тож для відкоченого замовлення їх не буде.
  // Кілька збережень одного замовлення в такій транзакції дають одне сповіщення з останнім станом;
  // створене в ній замовлення лишається створенням (лист покупцю й нове повідомлення в Telegram).
  const id = String(args.doc.id)
  const created = args.operation === 'create' || isQueuedAfterCommit(args.req, `order-created:${id}`)
  const operation = created ? 'create' : args.operation
  await runAfterCommit(args.req, () => notify({ ...args, operation }), `order-${created ? 'created' : 'updated'}:${id}`)
}

const notify = async ({ doc, req, operation }: HookArgs) => {
  try {
    const formattedDocs = await getNormalizedOrders([doc], req);
    const newDoc = {
      ...formattedDocs[0],
      paymentType: doc.paymentType,
      shippingAddress: doc.shippingAddress,
      SRL: doc.SRL,
      comment: doc.comment,
      promoCodeApplied: doc.promoCodeApplied,
      discount: doc.discount
    }

    const botToken = process.env.TELEGRAM_BOT_TOKEN
    const chatId = process.env.TELEGRAM_CHAT_ID

    if (operation === 'create') {
      const subject = `NextLevel Shop ${req.locale === 'ru' ? `Новый заказ` : 'Nouă ordine'} #${doc.orderNumber}`
      await sendEmailSafely(req, {
        to: doc.shippingAddress.email,
        subject,
        html: `${emailHeader}${generateOrderEmailHtml(newDoc, req.locale as 'ru' || 'ro')}${emailFooter}`,
      })
    }

    if (!botToken || !chatId) {
      req.payload.logger.warn('Telegram env variables are missing')
      return
    }

    const message = buildTelegramMessage(newDoc)

    if (operation === 'create') {
      const res = await callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text: message,
        parse_mode: 'HTML',
      })

      const messageId = res.data?.result?.message_id
      if (messageId) {
        await req.payload.update({
          collection: 'orders',
          id: doc.id,
          data: {
            telegramMessageId: String(messageId),
          },
          req,
        })
      }
    } else if (operation === 'update' && doc.telegramMessageId) {
      try {
        await callTelegram(botToken, 'editMessageText', {
          chat_id: chatId,
          message_id: Number(doc.telegramMessageId),
          text: message,
          parse_mode: 'HTML',
        })

        await callTelegram(botToken, 'setMessageReaction', {
          chat_id: chatId,
          message_id: Number(doc.telegramMessageId),
          reaction: [
            {
              type: 'emoji',
              emoji: '✍',
            },
          ],
          is_big: true,
        })

      } catch (e: any) {
        const errorDesc = describeError(e)
        if (!errorDesc.includes('message is not modified')) {
          req.payload.logger.error(`Telegram update error: ${errorDesc}`)
        }
      }
    }

  } catch (error) {
    req.payload.logger.error(`Notification hook error: ${describeError(error)}`)
  }
}

/** Причина відмови Telegram лежить у `response.data.description` (напр. "can't parse entities"). */
const describeError = (error: unknown): string => {
  if (axios.isAxiosError(error)) {
    const description = (error.response?.data as { description?: string } | undefined)?.description
    return description ? `${error.message}: ${description}` : error.message
  }
  return String(error)
}
