// Moves the uploaded SOMGOV screens and boards from the first page onto named pages.
// The ids are the ones Figma returned when the files were uploaded.
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => '1:' + (a + i))
const PLAN = [
  ['00 Cover', ['1:19']],
  ['01 Design system', ['1:28']],
  ['02 Public screens', range(2, 4)],
  ['03 Officer and admin', range(5, 18)],
  ['04 System design', ['1:211']],
  ['05 Features', ['1:288']],
  ['06 User flows', ['2:2']],
  ['07 Problem board', ['1:365']],
  ['08 Phone layouts', ['2:115', '2:116', '2:117']],
]

async function main() {
  await figma.loadAllPagesAsync()
  let count = 0
  let position = 0
  for (const [name, ids] of PLAN) {
    const nodes = []
    for (const id of ids) {
      const node = await figma.getNodeByIdAsync(id)
      if (node && node.parent && node.parent.type === 'PAGE') nodes.push(node)
    }
    if (!nodes.length) continue
    let page = figma.root.children.find((p) => p.name === name)
    if (!page) {
      page = figma.createPage()
      page.name = name
    }
    figma.root.insertChild(position++, page)
    let x = 0, y = 0, column = 0, rowHeight = 0
    for (const node of nodes) {
      page.appendChild(node)
      node.x = x
      node.y = y
      count++
      rowHeight = Math.max(rowHeight, node.height)
      x += node.width + 120
      if (++column === 3) {
        column = 0
        x = 0
        y += rowHeight + 120
        rowHeight = 0
      }
    }
  }
  await figma.setCurrentPageAsync(figma.root.children[0])
  for (const page of figma.root.children.slice()) {
    if (page.name === 'Page 1' && !page.children.length && figma.root.children.length > 1) page.remove()
  }
  figma.closePlugin(count ? `Placed ${count} frames on their pages.` : 'No uploaded frames were found.')
}

main().catch((error) => figma.closePlugin('Stopped: ' + error.message))
