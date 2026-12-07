/** The low-balance reminder's comparison of the account balance with the saved threshold. */
import { Big } from 'big.js'
import type { AccountDetails, AccountWallet } from '@deepseek-ai/dsh-deepseek-account/types'

/**
 * Compare the first wallet, which holds the balance in the site's currency, with the threshold.
 * @param balance - latest balance read, absent while loading.
 * @param threshold - saved threshold in that currency; null or absent when the reminder is off or not loaded.
 * @returns the wallet when its balance is below the threshold, false when it is not, undefined when nothing can be compared.
 */
export function belowBalanceAlert(balance: AccountDetails['balance'] | undefined, threshold: number | null | undefined): AccountWallet | false | undefined {
  if (threshold === null || threshold === undefined || balance?.status !== 'ready') return undefined
  const wallet = balance.value[0]
  if (wallet === undefined) return undefined
  return new Big(wallet.balance).lt(threshold) ? wallet : false
}
