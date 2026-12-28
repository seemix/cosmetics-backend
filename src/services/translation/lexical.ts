/**
 * Переклад Lexical-дерева зі збереженням форматування. Структура (заголовки, списки, таблиці, лінії)
 * лишається як є, перекладаються лише рядки. Рядок із виділенням чи посиланням іде в DeepL як XML:
 * `Крем <x i="0">для лица</x>`, тож жирний текст і посилання повертаються на свої слова.
 */

type LexicalNode = { type?: string; text?: string; children?: LexicalNode[]; [key: string]: unknown }

export type TranslateXml = (texts: string[]) => Promise<string[]>

type Segment = { xml: string; originals: LexicalNode[]; plain: LexicalNode; before: string; after: string }

const HAS_LETTERS = /\p{L}/u
const TOKENS = /<x i="(\d+)"\s*(\/?)>|<\/x\s*>|([^<]+)|</g

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const unescapeXml = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&(?:apos|#39);/g, "'")
    .replace(/&amp;/g, '&')

const isText = (node: LexicalNode) => node.type === 'text'
const isInline = (node: LexicalNode) => isText(node) || node.type === 'link' || node.type === 'autolink'
const isPlain = (node: LexicalNode) => isText(node) && !node.format && !node.style

const textOf = (node: LexicalNode): string => (isText(node) ? (node.text ?? '') : (node.children ?? []).map(textOf).join(''))

/** Чи є в значенні поля (рядок або Lexical) що перекладати. */
export const hasTranslatableContent = (value: unknown): boolean => {
  if (typeof value === 'string') return value.trim() !== ''
  const root = (value as { root?: LexicalNode } | null | undefined)?.root
  return Boolean(root && textOf(root).trim())
}

const toXml = (node: LexicalNode, originals: LexicalNode[]): string => {
  if (isPlain(node)) return escapeXml(node.text ?? '')

  const index = originals.push(node) - 1
  if (isText(node)) return `<x i="${index}">${escapeXml(node.text ?? '')}</x>`
  // Текст autolink — сама адреса; решта вузлів без тексту (розрив рядка в посиланні). Не перекладаються.
  if (node.type !== 'link') return `<x i="${index}"/>`

  return `<x i="${index}">${(node.children ?? []).map((child) => toXml(child, originals)).join('')}</x>`
}

const fromXml = (xml: string, { originals, plain }: Segment): LexicalNode[] => {
  const result: LexicalNode[] = []
  const stack: Array<{ node?: LexicalNode; children: LexicalNode[] }> = [{ children: result }]

  for (const [, index, selfClosing, text] of xml.matchAll(TOKENS)) {
    const { node: parent, children } = stack[stack.length - 1]

    if (text !== undefined) {
      const value = unescapeXml(text)
      if (parent && isText(parent)) children.push({ ...parent, text: value })
      else if (!parent || parent.type === 'link') children.push({ ...plain, text: value })
    } else if (index !== undefined) {
      const node = originals[Number(index)]
      if (node && !isText(node) && node.type !== 'link') children.push(node)
      if (!selfClosing) stack.push({ node, children: node && isText(node) ? children : [] })
    } else if (stack.length > 1) {
      // Закриття тегу: посилання стає на місце разом із перекладеним вмістом.
      stack.pop()
      if (parent?.type === 'link' && children.length > 0) {
        stack[stack.length - 1].children.push({ ...parent, children })
      }
    }
  }

  return result
}

export const translateLexical = async <T>(value: T, translate: TranslateXml): Promise<T> => {
  const segments: Segment[] = []

  // Перший прохід збирає рядки, повернута функція складає дерево з готових перекладів.
  const visit = (node: LexicalNode): ((translated: string[]) => LexicalNode) => {
    if (!Array.isArray(node.children)) return () => node

    const parts: Array<(translated: string[]) => LexicalNode[]> = []
    let run: LexicalNode[] = []

    const flush = () => {
      const nodes = run
      run = []
      if (nodes.length === 0) return
      if (!nodes.some((item) => item.type !== 'autolink' && HAS_LETTERS.test(textOf(item)))) {
        parts.push(() => nodes)
        return
      }

      const originals: LexicalNode[] = []
      const xml = nodes.map((item) => toXml(item, originals)).join('')
      const segment: Segment = {
        xml: xml.trim(),
        originals,
        plain: { detail: 0, format: 0, mode: 'normal', style: '', type: 'text', version: 1 },
        before: /^\s*/.exec(xml)?.[0] ?? '',
        after: /\s*$/.exec(xml)?.[0] ?? '',
      }
      const index = segments.push(segment) - 1
      parts.push((translated) => fromXml(`${segment.before}${translated[index].trim()}${segment.after}`, segment))
    }

    // Розрив рядка, табуляція, вкладений список тощо ділять рядок: вони лишаються точно на місці.
    for (const child of node.children) {
      if (isInline(child)) {
        run.push(child)
        continue
      }
      flush()
      const build = visit(child)
      parts.push((translated) => [build(translated)])
    }
    flush()

    return (translated) => ({ ...node, children: parts.flatMap((part) => part(translated)) })
  }

  const root = (value as { root: LexicalNode }).root
  const build = visit(root)
  const translated = segments.length > 0 ? await translate(segments.map(({ xml }) => xml)) : []

  return { ...value, root: build(translated) }
}
