// Pruebas unitarias del parser de unified diff y resaltado intra-línea.
import { assert, test } from 'orca/testing'
import { computeInlineSegments, parseUnifiedDiff } from './diff'

test('computeInlineSegments resalta exactamente el fragmento agregado dentro de una línea modificada', () => {
  const oldLine = `url = SapURL + "/b1s/v1/Orders?$filter=U_APKSalida eq '" + str(self.id) + "'"`
  const newLine = `url = SapURL + "/b1s/v1/Orders?$filter=U_APKSalida eq '" + str(self.id) + "' and Cancelled eq 'tNO'"`

  const { oldSegments, newSegments } = computeInlineSegments(oldLine, newLine)
  assert.deepEqual(oldSegments, [
    { text: `url = SapURL + "/b1s/v1/Orders?$filter=U_APKSalida eq '" + str(self.id) + "'`, emph: false },
    { text: `"`, emph: false }
  ])
  assert.deepEqual(newSegments, [
    { text: `url = SapURL + "/b1s/v1/Orders?$filter=U_APKSalida eq '" + str(self.id) + "'`, emph: false },
    { text: ` and Cancelled eq 'tNO'`, emph: true },
    { text: `"`, emph: false }
  ])
})

test('parseUnifiedDiff calcula números de línea old/new y empareja bloques -/+', () => {
  const patch = [
    'diff --git a/model.py b/model.py',
    'index 111..222 100644',
    '--- a/model.py',
    '+++ b/model.py',
    '@@ -2351,3 +2351,3 @@ class SaleOrder:',
    ' if self.approval_status == "pending":',
    '-    url = base + "\'"',
    '+    url = base + "\' and Cancelled eq \'tNO\'"',
    '     resp = requests.get(url)'
  ].join('\n')

  const lines = parseUnifiedDiff(patch)
  assert.equal(lines.length, 5)
  assert.equal(lines[0]?.kind, 'hunk')
  assert.equal(lines[1]?.kind, 'ctx')
  assert.equal(lines[1]?.oldLine, 2351)
  assert.equal(lines[1]?.newLine, 2351)

  assert.equal(lines[2]?.kind, 'del')
  assert.equal(lines[2]?.oldLine, 2352)
  assert.equal(lines[2]?.newLine, null)

  assert.equal(lines[3]?.kind, 'add')
  assert.equal(lines[3]?.oldLine, null)
  assert.equal(lines[3]?.newLine, 2352)
  assert.ok(lines[3]?.segments.some((s) => s.emph && s.text.includes("Cancelled eq 'tNO'")))

  assert.equal(lines[4]?.kind, 'ctx')
  assert.equal(lines[4]?.oldLine, 2353)
  assert.equal(lines[4]?.newLine, 2353)
})
