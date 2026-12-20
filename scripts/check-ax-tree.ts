#!/usr/bin/env bun
/**
 * Self-checks for the accessibility-tree renderer (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-ax-tree.ts
 */
import {
  clipAxText,
  foldAxText,
  normalizeAxText,
  quoteAxText,
  renderAxState,
  wellFormedAxText,
  type AxNode,
} from '../src/tools/WebBrowserTool/axTree.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- text helpers -----------------------------------------------------------
check('whitespace runs collapse', normalizeAxText('a \t\n b') === 'a b')
check('ends are trimmed', normalizeAxText('  x  ') === 'x')
check('a non-breaking space inside stays', normalizeAxText('10\u00A0AM') === '10\u00A0AM')
check('a zero-width no-break space is dropped', normalizeAxText('\uFEFFa\uFEFF') === 'a')
check('booleans print lowercase', normalizeAxText(true) === 'true')
check('null is empty', normalizeAxText(null) === '')

check('folding lowercases and collapses', foldAxText('  Hello\tWorld ') === ' hello world ')
check('clipping adds an ellipsis', clipAxText('abcdef', 3) === 'abc…' && clipAxText('abc', 3) === 'abc')
check('quoting escapes quotes', quoteAxText('a"b') === '"a\\"b"')
check('quoting escapes a lone surrogate', quoteAxText('\uD800') === '"\\ud800"')
check('well-formed replaces a lone surrogate', wellFormedAxText('a\uD800b') === 'a\uFFFDb')

// --- rendering ---------------------------------------------------------------
const node = (n: Partial<AxNode> & { nodeId: number }): AxNode => n
const prop = (name: string, value: unknown) => ({ name, value: { value } })

const tree: AxNode[] = [
  node({ nodeId: 1, role: { value: 'RootWebArea' }, name: { value: 'Example' }, childIds: [2, 3, 4, 5] }),
  node({ nodeId: 2, role: { value: 'heading' }, name: { value: 'Welcome' }, childIds: [6] }),
  node({ nodeId: 3, role: { value: 'paragraph' }, childIds: [7, 8] }),
  node({ nodeId: 4, role: { value: 'button' }, name: { value: 'Submit' }, backendDOMNodeId: 401, childIds: [] }),
  node({ nodeId: 5, role: { value: 'textbox' }, name: { value: 'Email' }, value: { value: 'a@b.c' }, backendDOMNodeId: 402, properties: [prop('focusable', true)], childIds: [] }),
  node({ nodeId: 6, role: { value: 'StaticText' }, name: { value: 'Welcome back' } }),
  node({ nodeId: 7, role: { value: 'StaticText' }, name: { value: 'Some   text' } }),
  node({ nodeId: 8, role: { value: 'StaticText' }, name: { value: 'more text' }, ignored: true }),
]

const rendered = renderAxState([{ url: 'https://example.com', nodes: tree }])
const text = rendered.lines.join('\n')
check('a heading renders with ##', rendered.lines.includes('## Welcome'))
check('a control is indexed', rendered.lines.some(line => line.includes('[401] button "Submit"')))
check('a textbox name and value render', rendered.lines.some(line => line.includes('[402] textbox "Email" = "a@b.c"')))
check('static text joins into one line', rendered.lines.includes('Some text'), text)
check('text under a heading prints unless it repeats the heading', rendered.lines.includes('Welcome back'))
check('the id index records the controls', rendered.ids.get(401)?.[0] === 'button' && rendered.ids.get(402)?.[1] === 'Email')

// New ids are marked against the previous render.
const again = renderAxState([{ url: 'https://example.com', nodes: tree }], { previousIds: rendered.ids })
check('ids seen before are not marked', again.lines.every(line => !line.startsWith('*')))

const changed = renderAxState(
  [
    {
      url: 'https://example.com',
      nodes: [
        ...tree.map(n => (n.nodeId === 1 ? { ...n, childIds: [...(n.childIds ?? []), 9] } : n)),
        node({ nodeId: 9, role: { value: 'link' }, name: { value: 'New link' }, backendDOMNodeId: 403 }),
      ],
    },
  ],
  { previousIds: rendered.ids },
)
check('a new id is marked', changed.lines.some(line => line.startsWith('*[403]')))

// Ignored nodes still surface their children.
const ignoredWrapper = renderAxState([
  {
    url: undefined,
    nodes: [
      node({ nodeId: 1, role: { value: 'RootWebArea' }, childIds: [2] }),
      node({ nodeId: 2, ignored: true, childIds: [3] }),
      node({ nodeId: 3, role: { value: 'button' }, name: { value: 'Inside' }, backendDOMNodeId: 501 }),
    ],
  },
])
check('children of an ignored node render', ignoredWrapper.lines.some(line => line.includes('[501]')))

// Visible-text filtering.
const filtered = renderAxState(
  [{ url: undefined, nodes: [node({ nodeId: 1, role: { value: 'RootWebArea' }, childIds: [2, 3] }), node({ nodeId: 2, role: { value: 'StaticText' }, name: { value: 'visible words' } }), node({ nodeId: 3, role: { value: 'StaticText' }, name: { value: 'hidden words' } })] }],
  { visibleText: foldAxText('visible words') },
)
check('static text absent from the visible text is skipped', filtered.lines.join('\n').includes('visible words') && !filtered.lines.join('\n').includes('hidden words'))

// States and select summaries.
const statesTree: AxNode[] = [
  node({ nodeId: 1, role: { value: 'RootWebArea' }, childIds: [2, 3] }),
  node({ nodeId: 2, role: { value: 'checkbox' }, name: { value: 'Remember' }, backendDOMNodeId: 601, properties: [prop('checked', 'false'), prop('disabled', true)] }),
  node({ nodeId: 3, role: { value: 'combobox' }, name: { value: 'Color' }, backendDOMNodeId: 602, childIds: [4] }),
  node({
    nodeId: 4,
    role: { value: 'MenuListPopup' },
    childIds: [5, 6, 7, 8, 9, 10, 11],
  }),
  ...Array.from({ length: 7 }, (_, i) => node({ nodeId: 5 + i, role: { value: 'option' }, name: { value: `Option ${i + 1}` } })),
]
const states = renderAxState([{ url: undefined, nodes: statesTree }])
check('checked=false prints unchecked', states.lines.some(line => line.includes('unchecked')))
check('disabled prints', states.lines.some(line => line.includes('disabled')))
check('a select summarizes five options', states.lines.some(line => line.includes('select "Color"') && line.includes('options: Option 1 | Option 2 | Option 3 | Option 4 | Option 5 | … 2 more')))

// Fitting.
const many = renderAxState(
  [
    {
      url: undefined,
      nodes: [
        node({ nodeId: 1, role: { value: 'RootWebArea' }, childIds: Array.from({ length: 60 }, (_, i) => i + 2) }),
        ...Array.from({ length: 60 }, (_, i) =>
          node({ nodeId: i + 2, role: { value: 'button' }, name: { value: `Button ${i}` }, backendDOMNodeId: 1000 + i }),
        ),
      ],
    },
  ],
  { maxChars: 200 },
)
const fitted = many.lines.join('\n')
check('the fitted output stays near the budget', fitted.length <= 200 + 200, String(fitted.length))
check('the fitted output keeps the first line', many.lines[0]?.includes('Button 0') === true)
check('the fitted output marks the cut', many.lines.includes('…'))
check('the fitted output keeps the last line', many.lines.at(-1)?.includes('Button 59') === true)
check('a short page is not cut', !renderAxState([{ url: undefined, nodes: tree }], { maxChars: 10000 }).lines.includes('…'))

// Frames are labeled and two frames render in order.
const twoFrames = renderAxState([
  { url: 'https://a.example', nodes: [node({ nodeId: 1, role: { value: 'RootWebArea' }, childIds: [2] }), node({ nodeId: 2, role: { value: 'button' }, name: { value: 'A' }, backendDOMNodeId: 701 })] },
  { url: 'https://b.example', nodes: [node({ nodeId: 1, role: { value: 'RootWebArea' }, childIds: [2] }), node({ nodeId: 2, role: { value: 'button' }, name: { value: 'B' }, backendDOMNodeId: 702 })] },
])
check('each frame is labeled', twoFrames.lines.includes('--- frame https://a.example ---') && twoFrames.lines.includes('--- frame https://b.example ---'))
check('frames render in order', twoFrames.lines.findIndex(line => line.includes('--- frame https://a')) < twoFrames.lines.findIndex(line => line.includes('--- frame https://b')))

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
