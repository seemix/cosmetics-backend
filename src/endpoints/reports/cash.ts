import { getCashReport } from '@/services/reports/cash.service'

import { reportEndpoint } from './shared'

/** `GET /api/reports/cash?from&to[&account][&page][&limit]`: залишки й рух коштів по касах, лише admin. */
export const cashReport = reportEndpoint('cash', async (req, params) => {
  const period = params.period()
  const account = params.reference('account')
  const paging = params.paging()
  await params.finish()

  return getCashReport(req, period!, { account }, paging)
})
