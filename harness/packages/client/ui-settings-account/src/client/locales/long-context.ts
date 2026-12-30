/** Copy of long context: the model menu's row and pane, and the note under a turn billed at the second price. */

/** English copy; its keys define the dictionary. */
export const longContextEn = {
  longContext: 'Long context',
  longContextOn: 'On',
  longContextOff: 'Off',
  longContextFailed: 'Could not change long context. Try again.',
  longContextLimit: 'A request of up to {limit} input tokens is billed at the first price. While long context is off, the conversation is compacted before it gets there, and a message that is too long is stored as a file and read in parts.',
  longContextOpen: 'Turn it on to send longer input. A request that passes {limit} is billed at the second price as a whole. This applies to this conversation only.',
  longContextFirst: 'First price',
  longContextSecond: 'Second price',
  longContextRate: 'In {input} · Out {output}',
  longContextRates: 'Prices per 1M tokens',
  longContextClosing: 'This conversation holds about {used} tokens, which is over the limit. After you turn long context off, it is compacted once, and that request is still billed at the second price.',
  longContextOverrun: 'A request in this turn sent {tokens} input tokens, over the limit of {limit}, and was billed at the second price.',
} as const

/** Keys of the long-context copy. */
export type LongContextKey = keyof typeof longContextEn
type Dictionary = Record<LongContextKey, string>

/** Chinese copy. */
export const longContextZh: Dictionary = {
  longContext: '长上下文',
  longContextOn: '已开启',
  longContextOff: '已关闭',
  longContextFailed: '无法更改长上下文，请重试。',
  longContextLimit: '单次请求的输入不超过 {limit} token 时，按第一档价格计费。关闭长上下文时，对话会在到达上限前自动压缩，过长的消息会存成文件分段读取。',
  longContextOpen: '开启后可以发送更长的输入。输入超过 {limit} 的请求，整次按第二档价格计费。只对这个对话生效。',
  longContextFirst: '第一档',
  longContextSecond: '第二档',
  longContextRate: '输入 {input} · 输出 {output}',
  longContextRates: '每百万 token 的价格',
  longContextClosing: '这个对话约有 {used} token，已超过上限。关闭后会先压缩一次，这次压缩仍按第二档价格计费。',
  longContextOverrun: '这一轮有一次请求的输入为 {tokens} token，超过上限 {limit}，按第二档价格计费。',
}

/** Japanese copy. */
export const longContextJa: Dictionary = {
  longContext: 'ロングコンテキスト',
  longContextOn: 'オン',
  longContextOff: 'オフ',
  longContextFailed: 'ロングコンテキストを変更できませんでした。もう一度お試しください。',
  longContextLimit: '1 回のリクエストの入力が {limit} トークン以下なら第 1 価格で課金されます。オフの間は、上限に達する前に会話が自動で圧縮され、長すぎるメッセージはファイルに保存して分割で読み取ります。',
  longContextOpen: 'オンにすると、より長い入力を送信できます。入力が {limit} を超えたリクエストは、全体が第 2 価格で課金されます。この会話だけに適用されます。',
  longContextFirst: '第 1 価格',
  longContextSecond: '第 2 価格',
  longContextRate: '入力 {input} · 出力 {output}',
  longContextRates: '100万トークンあたりの価格',
  longContextClosing: 'この会話は約 {used} トークンで、上限を超えています。オフにすると一度圧縮され、その圧縮は第 2 価格で課金されます。',
  longContextOverrun: 'このターンで入力が {tokens} トークンのリクエストがあり、上限 {limit} を超えたため第 2 価格で課金されました。',
}

/** Spanish copy. */
export const longContextEs: Dictionary = {
  longContext: 'Contexto largo',
  longContextOn: 'Activado',
  longContextOff: 'Desactivado',
  longContextFailed: 'No se pudo cambiar el contexto largo. Inténtalo de nuevo.',
  longContextLimit: 'Una solicitud de hasta {limit} tokens de entrada se cobra al primer precio. Con el contexto largo desactivado, la conversación se compacta antes de llegar a ese límite, y un mensaje demasiado largo se guarda como archivo y se lee por partes.',
  longContextOpen: 'Actívalo para enviar entradas más largas. Una solicitud que supere {limit} se cobra entera al segundo precio. Solo se aplica a esta conversación.',
  longContextFirst: 'Primer precio',
  longContextSecond: 'Segundo precio',
  longContextRate: 'Entrada {input} · Salida {output}',
  longContextRates: 'Precios por 1M de tokens',
  longContextClosing: 'Esta conversación tiene unos {used} tokens y supera el límite. Al desactivarlo se compacta una vez, y esa solicitud todavía se cobra al segundo precio.',
  longContextOverrun: 'Una solicitud de este turno envió {tokens} tokens de entrada, por encima del límite de {limit}, y se cobró al segundo precio.',
}

/** French copy. */
export const longContextFr: Dictionary = {
  longContext: 'Contexte long',
  longContextOn: 'Activé',
  longContextOff: 'Désactivé',
  longContextFailed: 'Impossible de modifier le contexte long. Réessayez.',
  longContextLimit: 'Une requête de {limit} tokens d’entrée au maximum est facturée au premier tarif. Tant que le contexte long est désactivé, la conversation est compactée avant cette limite, et un message trop long est enregistré dans un fichier lu par parties.',
  longContextOpen: 'Activez-le pour envoyer des entrées plus longues. Une requête qui dépasse {limit} est facturée entièrement au second tarif. Ce choix ne concerne que cette conversation.',
  longContextFirst: 'Premier tarif',
  longContextSecond: 'Second tarif',
  longContextRate: 'Entrée {input} · Sortie {output}',
  longContextRates: 'Tarifs par 1M de tokens',
  longContextClosing: 'Cette conversation contient environ {used} tokens et dépasse la limite. Après la désactivation, elle est compactée une fois, et cette requête est encore facturée au second tarif.',
  longContextOverrun: 'Une requête de ce tour a envoyé {tokens} tokens d’entrée, au-delà de la limite de {limit}, et a été facturée au second tarif.',
}

/** German copy. */
export const longContextDe: Dictionary = {
  longContext: 'Langer Kontext',
  longContextOn: 'Ein',
  longContextOff: 'Aus',
  longContextFailed: 'Der lange Kontext konnte nicht geändert werden. Versuchen Sie es erneut.',
  longContextLimit: 'Eine Anfrage mit bis zu {limit} Eingabe-Tokens wird zum ersten Preis berechnet. Solange der lange Kontext aus ist, wird die Unterhaltung vor dieser Grenze komprimiert, und eine zu lange Nachricht wird als Datei gespeichert und in Teilen gelesen.',
  longContextOpen: 'Schalten Sie ihn ein, um längere Eingaben zu senden. Eine Anfrage über {limit} wird vollständig zum zweiten Preis berechnet. Dies gilt nur für diese Unterhaltung.',
  longContextFirst: 'Erster Preis',
  longContextSecond: 'Zweiter Preis',
  longContextRate: 'Eingabe {input} · Ausgabe {output}',
  longContextRates: 'Preise pro 1 Mio. Tokens',
  longContextClosing: 'Diese Unterhaltung umfasst etwa {used} Tokens und liegt über der Grenze. Nach dem Ausschalten wird sie einmal komprimiert; diese Anfrage wird noch zum zweiten Preis berechnet.',
  longContextOverrun: 'Eine Anfrage in dieser Runde hatte {tokens} Eingabe-Tokens, lag damit über der Grenze von {limit} und wurde zum zweiten Preis berechnet.',
}

/** Russian copy. */
export const longContextRu: Dictionary = {
  longContext: 'Длинный контекст',
  longContextOn: 'Включён',
  longContextOff: 'Выключен',
  longContextFailed: 'Не удалось изменить длинный контекст. Попробуйте ещё раз.',
  longContextLimit: 'Запрос до {limit} входных токенов тарифицируется по первой цене. Пока длинный контекст выключен, беседа сжимается до достижения этого предела, а слишком длинное сообщение сохраняется в файл и читается по частям.',
  longContextOpen: 'Включите его, чтобы отправлять более длинный ввод. Запрос свыше {limit} целиком тарифицируется по второй цене. Действует только для этой беседы.',
  longContextFirst: 'Первая цена',
  longContextSecond: 'Вторая цена',
  longContextRate: 'Ввод {input} · Вывод {output}',
  longContextRates: 'Цены за 1 млн токенов',
  longContextClosing: 'В этой беседе около {used} токенов, это больше предела. После выключения она будет один раз сжата, и этот запрос ещё тарифицируется по второй цене.',
  longContextOverrun: 'Один из запросов этого хода содержал {tokens} входных токенов, превысил предел {limit} и был оплачен по второй цене.',
}

/** Portuguese copy. */
export const longContextPt: Dictionary = {
  longContext: 'Contexto longo',
  longContextOn: 'Ativado',
  longContextOff: 'Desativado',
  longContextFailed: 'Não foi possível alterar o contexto longo. Tente novamente.',
  longContextLimit: 'Uma solicitação de até {limit} tokens de entrada é cobrada pelo primeiro preço. Com o contexto longo desativado, a conversa é compactada antes desse limite, e uma mensagem longa demais é salva em arquivo e lida em partes.',
  longContextOpen: 'Ative para enviar entradas mais longas. Uma solicitação acima de {limit} é cobrada inteira pelo segundo preço. Vale apenas para esta conversa.',
  longContextFirst: 'Primeiro preço',
  longContextSecond: 'Segundo preço',
  longContextRate: 'Entrada {input} · Saída {output}',
  longContextRates: 'Preços por 1M de tokens',
  longContextClosing: 'Esta conversa tem cerca de {used} tokens e está acima do limite. Ao desativar, ela é compactada uma vez, e essa solicitação ainda é cobrada pelo segundo preço.',
  longContextOverrun: 'Uma solicitação desta rodada enviou {tokens} tokens de entrada, acima do limite de {limit}, e foi cobrada pelo segundo preço.',
}
