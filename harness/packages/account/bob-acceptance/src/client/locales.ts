/** Copy of the acceptance card and of its settings switch. */
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

/** Locale namespace of the acceptance UI. */
export const NS = 'bobAcceptance'

/** Chinese copy. */
export const zh = {
  'title': '交付验收',
  'checking': '正在检查交付物是否满足要求…',
  'interrupted': '验收没有完成：检查在得到结果前中断了。',
  'verdict.pass': '满足要求',
  'verdict.partial': '部分满足',
  'verdict.fail': '未满足要求',
  'result.met': '满足',
  'result.partial': '部分满足',
  'result.unmet': '未满足',
  'result.unknown': '无法判断',
  'details.show': '查看 {count} 项依据',
  'details.hide': '收起依据',
  'sources': '来源',
  'openSource': '打开 {path}',
  'failed.invalid-answer': '验收没有完成：检查模型的回答无法读取。',
  'failed.request-failed': '验收没有完成：检查请求失败。',
  'failed.timeout': '验收没有完成：检查超时。',
  'skipped.spending-cap': '已达到花费上限，这一轮没有验收。',
  'note': '由独立的检查模型根据你的请求和交付的文件给出，可能出错。',
  'settings.title': '交付验收',
  'settings.description': '每轮产生文件后，用另一个模型独立检查交付物是否满足请求，并列出依据。会产生额外费用，并受花费上限约束。',
  'settings.failed': '没有保存，请重试。',
} as const satisfies Record<string, string>

/** Keys of the acceptance UI copy. */
export type BobAcceptanceKey = keyof typeof zh

/** English copy. */
export const en = {
  'title': 'Delivery check',
  'checking': 'Checking whether the deliverables meet the request…',
  'interrupted': 'The check did not finish: it stopped before giving a result.',
  'verdict.pass': 'Meets the request',
  'verdict.partial': 'Partly meets the request',
  'verdict.fail': 'Does not meet the request',
  'result.met': 'Met',
  'result.partial': 'Partly met',
  'result.unmet': 'Not met',
  'result.unknown': 'Cannot tell',
  'details.show': 'Show {count} findings',
  'details.hide': 'Hide findings',
  'sources': 'Sources',
  'openSource': 'Open {path}',
  'failed.invalid-answer': 'The check did not finish: the checking model\'s answer could not be read.',
  'failed.request-failed': 'The check did not finish: the request failed.',
  'failed.timeout': 'The check did not finish: it timed out.',
  'skipped.spending-cap': 'Spending reached a cap, so this turn was not checked.',
  'note': 'Given by a separate checking model from your request and the delivered files; it can be wrong.',
  'settings.title': 'Delivery check',
  'settings.description': 'After each turn that produces files, another model checks on its own whether they meet the request and lists its findings. This costs extra and counts toward the spending caps.',
  'settings.failed': 'Not saved. Try again.',
} as const satisfies Record<BobAcceptanceKey, string>

/** Japanese copy. */
export const ja = {
  'title': '納品チェック',
  'checking': '納品物が依頼を満たしているか確認しています…',
  'interrupted': 'チェックは完了しませんでした。結果が出る前に中断されました。',
  'verdict.pass': '依頼を満たしています',
  'verdict.partial': '一部満たしています',
  'verdict.fail': '依頼を満たしていません',
  'result.met': '満たす',
  'result.partial': '一部満たす',
  'result.unmet': '満たさない',
  'result.unknown': '判断できない',
  'details.show': '{count} 件の根拠を表示',
  'details.hide': '根拠を閉じる',
  'sources': '出典',
  'openSource': '{path} を開く',
  'failed.invalid-answer': 'チェックは完了しませんでした。チェックモデルの回答を読み取れませんでした。',
  'failed.request-failed': 'チェックは完了しませんでした。リクエストが失敗しました。',
  'failed.timeout': 'チェックは完了しませんでした。タイムアウトしました。',
  'skipped.spending-cap': '利用額が上限に達したため、このターンはチェックしていません。',
  'note': '依頼と納品ファイルをもとに別のチェックモデルが判断したもので、誤りを含む場合があります。',
  'settings.title': '納品チェック',
  'settings.description': 'ファイルを作成した各ターンの後、別のモデルが依頼を満たしているかを独立して確認し、根拠を示します。追加の費用がかかり、利用額の上限の対象になります。',
  'settings.failed': '保存できませんでした。もう一度お試しください。',
} as const satisfies Record<BobAcceptanceKey, string>

/** Spanish copy. */
export const es = {
  'title': 'Revisión de la entrega',
  'checking': 'Comprobando si lo entregado cumple la solicitud…',
  'interrupted': 'La revisión no terminó: se detuvo antes de dar un resultado.',
  'verdict.pass': 'Cumple la solicitud',
  'verdict.partial': 'Cumple la solicitud en parte',
  'verdict.fail': 'No cumple la solicitud',
  'result.met': 'Cumplido',
  'result.partial': 'En parte',
  'result.unmet': 'No cumplido',
  'result.unknown': 'No se puede saber',
  'details.show': 'Ver {count} hallazgos',
  'details.hide': 'Ocultar hallazgos',
  'sources': 'Fuentes',
  'openSource': 'Abrir {path}',
  'failed.invalid-answer': 'La revisión no terminó: no se pudo leer la respuesta del modelo revisor.',
  'failed.request-failed': 'La revisión no terminó: la solicitud falló.',
  'failed.timeout': 'La revisión no terminó: se agotó el tiempo.',
  'skipped.spending-cap': 'El gasto llegó a un límite, así que este turno no se revisó.',
  'note': 'La da un modelo revisor aparte a partir de tu solicitud y los archivos entregados; puede equivocarse.',
  'settings.title': 'Revisión de la entrega',
  'settings.description': 'Tras cada turno que crea archivos, otro modelo comprueba por su cuenta si cumplen la solicitud y muestra sus hallazgos. Tiene un coste adicional y cuenta para los límites de gasto.',
  'settings.failed': 'No se guardó. Inténtalo de nuevo.',
} as const satisfies Record<BobAcceptanceKey, string>

/** French copy. */
export const fr = {
  'title': 'Vérification de la livraison',
  'checking': 'Vérification que les livrables répondent à la demande…',
  'interrupted': 'La vérification n\'a pas abouti : elle s\'est arrêtée avant de donner un résultat.',
  'verdict.pass': 'Répond à la demande',
  'verdict.partial': 'Répond en partie à la demande',
  'verdict.fail': 'Ne répond pas à la demande',
  'result.met': 'Rempli',
  'result.partial': 'En partie',
  'result.unmet': 'Non rempli',
  'result.unknown': 'Impossible à dire',
  'details.show': 'Voir {count} constats',
  'details.hide': 'Masquer les constats',
  'sources': 'Sources',
  'openSource': 'Ouvrir {path}',
  'failed.invalid-answer': 'La vérification n\'a pas abouti : la réponse du modèle de vérification est illisible.',
  'failed.request-failed': 'La vérification n\'a pas abouti : la requête a échoué.',
  'failed.timeout': 'La vérification n\'a pas abouti : délai dépassé.',
  'skipped.spending-cap': 'Les dépenses ont atteint un plafond : ce tour n\'a pas été vérifié.',
  'note': 'Donné par un modèle de vérification distinct à partir de votre demande et des fichiers livrés ; il peut se tromper.',
  'settings.title': 'Vérification de la livraison',
  'settings.description': 'Après chaque tour qui produit des fichiers, un autre modèle vérifie de son côté s\'ils répondent à la demande et liste ses constats. Cela coûte en plus et compte dans les plafonds de dépenses.',
  'settings.failed': 'Non enregistré. Réessayez.',
} as const satisfies Record<BobAcceptanceKey, string>

/** German copy. */
export const de = {
  'title': 'Lieferprüfung',
  'checking': 'Es wird geprüft, ob die Ergebnisse die Anfrage erfüllen…',
  'interrupted': 'Die Prüfung wurde nicht abgeschlossen: Sie brach ab, bevor sie ein Ergebnis lieferte.',
  'verdict.pass': 'Erfüllt die Anfrage',
  'verdict.partial': 'Erfüllt die Anfrage teilweise',
  'verdict.fail': 'Erfüllt die Anfrage nicht',
  'result.met': 'Erfüllt',
  'result.partial': 'Teilweise',
  'result.unmet': 'Nicht erfüllt',
  'result.unknown': 'Nicht feststellbar',
  'details.show': '{count} Befunde anzeigen',
  'details.hide': 'Befunde ausblenden',
  'sources': 'Quellen',
  'openSource': '{path} öffnen',
  'failed.invalid-answer': 'Die Prüfung wurde nicht abgeschlossen: Die Antwort des Prüfmodells war nicht lesbar.',
  'failed.request-failed': 'Die Prüfung wurde nicht abgeschlossen: Die Anfrage ist fehlgeschlagen.',
  'failed.timeout': 'Die Prüfung wurde nicht abgeschlossen: Zeitüberschreitung.',
  'skipped.spending-cap': 'Die Ausgaben haben ein Limit erreicht, daher wurde diese Runde nicht geprüft.',
  'note': 'Von einem separaten Prüfmodell anhand deiner Anfrage und der gelieferten Dateien erstellt; es kann sich irren.',
  'settings.title': 'Lieferprüfung',
  'settings.description': 'Nach jeder Runde, die Dateien erzeugt, prüft ein anderes Modell eigenständig, ob sie die Anfrage erfüllen, und nennt seine Befunde. Das kostet zusätzlich und zählt zu den Ausgabenlimits.',
  'settings.failed': 'Nicht gespeichert. Versuchen Sie es erneut.',
} as const satisfies Record<BobAcceptanceKey, string>

/** Russian copy. */
export const ru = {
  'title': 'Проверка результата',
  'checking': 'Проверяем, соответствует ли результат запросу…',
  'interrupted': 'Проверка не завершена: она прервалась до получения результата.',
  'verdict.pass': 'Соответствует запросу',
  'verdict.partial': 'Частично соответствует запросу',
  'verdict.fail': 'Не соответствует запросу',
  'result.met': 'Выполнено',
  'result.partial': 'Частично',
  'result.unmet': 'Не выполнено',
  'result.unknown': 'Нельзя определить',
  'details.show': 'Показать обоснования: {count}',
  'details.hide': 'Скрыть обоснования',
  'sources': 'Источники',
  'openSource': 'Открыть {path}',
  'failed.invalid-answer': 'Проверка не завершена: ответ проверяющей модели не удалось прочитать.',
  'failed.request-failed': 'Проверка не завершена: запрос не удался.',
  'failed.timeout': 'Проверка не завершена: истекло время ожидания.',
  'skipped.spending-cap': 'Расходы достигли лимита, поэтому этот ход не проверялся.',
  'note': 'Результат отдельной проверяющей модели по вашему запросу и переданным файлам; он может быть ошибочным.',
  'settings.title': 'Проверка результата',
  'settings.description': 'После каждого хода, создающего файлы, другая модель самостоятельно проверяет, соответствуют ли они запросу, и приводит обоснования. Это требует дополнительных расходов и учитывается в лимитах.',
  'settings.failed': 'Не сохранено. Попробуйте ещё раз.',
} as const satisfies Record<BobAcceptanceKey, string>

/** Portuguese copy. */
export const pt = {
  'title': 'Verificação da entrega',
  'checking': 'Verificando se a entrega atende ao pedido…',
  'interrupted': 'A verificação não terminou: parou antes de dar um resultado.',
  'verdict.pass': 'Atende ao pedido',
  'verdict.partial': 'Atende ao pedido em parte',
  'verdict.fail': 'Não atende ao pedido',
  'result.met': 'Atendido',
  'result.partial': 'Em parte',
  'result.unmet': 'Não atendido',
  'result.unknown': 'Não é possível dizer',
  'details.show': 'Ver {count} constatações',
  'details.hide': 'Ocultar constatações',
  'sources': 'Fontes',
  'openSource': 'Abrir {path}',
  'failed.invalid-answer': 'A verificação não terminou: não foi possível ler a resposta do modelo verificador.',
  'failed.request-failed': 'A verificação não terminou: a solicitação falhou.',
  'failed.timeout': 'A verificação não terminou: o tempo se esgotou.',
  'skipped.spending-cap': 'Os gastos chegaram a um limite, então esta rodada não foi verificada.',
  'note': 'Dada por um modelo verificador separado a partir do seu pedido e dos arquivos entregues; pode errar.',
  'settings.title': 'Verificação da entrega',
  'settings.description': 'Depois de cada rodada que cria arquivos, outro modelo verifica por conta própria se eles atendem ao pedido e lista as constatações. Isso tem custo adicional e conta nos limites de gastos.',
  'settings.failed': 'Não foi salvo. Tente novamente.',
} as const satisfies Record<BobAcceptanceKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Acceptance card and settings switch copy. */
    bobAcceptance: BobAcceptanceKey
  }
}
