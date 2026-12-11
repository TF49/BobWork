/** Copy of the always-visible balance, the account's group, and the low-balance alert. */

/** English copy; its keys define the dictionary. */
export const balanceEn = {
  balanceUpdatedAt: 'Balance updated at {time}',
  accountGroup: 'Group: {group}',
  balanceAlert: 'Low balance alert',
  balanceAlertHint: 'Remind once when the balance drops below this amount. Leave empty to turn it off.',
  balanceAlertPlaceholder: 'Off',
  balanceAlertSaveFailed: 'Could not save the alert. Try again.',
  lowBalance: 'Your balance is low: {balance}',
}

/** Keys of the balance copy. */
export type BalanceKey = keyof typeof balanceEn
type Dictionary = Record<BalanceKey, string>

/** Simplified Chinese copy. */
export const balanceZh: Dictionary = {
  balanceUpdatedAt: '余额更新于 {time}',
  accountGroup: '分组：{group}',
  balanceAlert: '余额提醒',
  balanceAlertHint: '余额低于这个金额时提醒一次。留空则不提醒。',
  balanceAlertPlaceholder: '不提醒',
  balanceAlertSaveFailed: '提醒设置未保存，请重试。',
  lowBalance: '余额不足：当前余额 {balance}',
}

/** Japanese copy. */
export const balanceJa: Dictionary = {
  balanceUpdatedAt: '残高の更新：{time}',
  accountGroup: 'グループ：{group}',
  balanceAlert: '残高不足の通知',
  balanceAlertHint: '残高がこの金額を下回ったときに一度だけ通知します。空欄にするとオフになります。',
  balanceAlertPlaceholder: 'オフ',
  balanceAlertSaveFailed: '通知の設定を保存できませんでした。もう一度お試しください。',
  lowBalance: '残高が少なくなっています：{balance}',
}

/** Spanish copy. */
export const balanceEs: Dictionary = {
  balanceUpdatedAt: 'Saldo actualizado a las {time}',
  accountGroup: 'Grupo: {group}',
  balanceAlert: 'Aviso de saldo bajo',
  balanceAlertHint: 'Avisa una vez cuando el saldo baje de este importe. Déjalo vacío para desactivarlo.',
  balanceAlertPlaceholder: 'Desactivado',
  balanceAlertSaveFailed: 'No se pudo guardar el aviso. Inténtalo de nuevo.',
  lowBalance: 'Tu saldo es bajo: {balance}',
}

/** French copy. */
export const balanceFr: Dictionary = {
  balanceUpdatedAt: 'Solde mis à jour à {time}',
  accountGroup: 'Groupe : {group}',
  balanceAlert: 'Alerte de solde bas',
  balanceAlertHint: 'Prévient une fois lorsque le solde passe sous ce montant. Laissez vide pour la désactiver.',
  balanceAlertPlaceholder: 'Désactivée',
  balanceAlertSaveFailed: "Impossible d'enregistrer l'alerte. Réessayez.",
  lowBalance: 'Votre solde est bas : {balance}',
}

/** German copy. */
export const balanceDe: Dictionary = {
  balanceUpdatedAt: 'Guthaben aktualisiert um {time}',
  accountGroup: 'Gruppe: {group}',
  balanceAlert: 'Hinweis bei niedrigem Guthaben',
  balanceAlertHint: 'Weist einmal darauf hin, wenn das Guthaben unter diesen Betrag fällt. Leer lassen, um ihn auszuschalten.',
  balanceAlertPlaceholder: 'Aus',
  balanceAlertSaveFailed: 'Der Hinweis konnte nicht gespeichert werden. Versuchen Sie es erneut.',
  lowBalance: 'Ihr Guthaben ist niedrig: {balance}',
}

/** Russian copy. */
export const balanceRu: Dictionary = {
  balanceUpdatedAt: 'Баланс обновлён в {time}',
  accountGroup: 'Группа: {group}',
  balanceAlert: 'Предупреждение о низком балансе',
  balanceAlertHint: 'Предупредить один раз, когда баланс опустится ниже этой суммы. Оставьте пустым, чтобы отключить.',
  balanceAlertPlaceholder: 'Выкл.',
  balanceAlertSaveFailed: 'Не удалось сохранить предупреждение. Повторите попытку.',
  lowBalance: 'Баланс на исходе: {balance}',
}

/** Portuguese copy. */
export const balancePt: Dictionary = {
  balanceUpdatedAt: 'Saldo atualizado às {time}',
  accountGroup: 'Grupo: {group}',
  balanceAlert: 'Alerta de saldo baixo',
  balanceAlertHint: 'Avisa uma vez quando o saldo ficar abaixo deste valor. Deixe vazio para desativar.',
  balanceAlertPlaceholder: 'Desativado',
  balanceAlertSaveFailed: 'Não foi possível salvar o alerta. Tente novamente.',
  lowBalance: 'Seu saldo está baixo: {balance}',
}
