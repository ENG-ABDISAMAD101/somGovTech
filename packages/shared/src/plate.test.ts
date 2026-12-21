import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatPlate,
  isValidSomaliPlate,
  normalizePlate,
  resolveOcrPlateAgainstRegistry,
} from './plate'

describe('Somali plates', () => {
  it('normalizes punctuation and case', () => {
    assert.equal(normalizePlate(' mgd-4821 '), 'MGD4821')
    assert.equal(formatPlate('mgd4821'), 'MGD-4821')
  })

  it('accepts ministry sample plates and rejects junk', () => {
    for (const plate of ['MGD-4821', 'BN2290', 'SO10021', 'HJ4402']) {
      assert.equal(isValidSomaliPlate(plate), true, plate)
    }
    for (const plate of ['', '1', 'A12', 'DROP TABLE', 'مقديشو', '<script>']) {
      assert.equal(isValidSomaliPlate(plate), false, plate)
    }
  })

  it('resolves noisy OCR to a unique registry plate only', () => {
    const registry = ['MGD4821', 'AI5370', 'M7A937', 'BN2290']
    assert.equal(resolveOcrPlateAgainstRegistry('AI-5370', registry)?.plate, 'AI5370')
    assert.equal(resolveOcrPlateAgainstRegistry('A15 320', registry)?.plate, 'AI5370')
    assert.equal(resolveOcrPlateAgainstRegistry('A15JZO', registry)?.plate, 'AI5370')
    // Common CCTV collapse: AI→A1 so AI5370 reads as A15370
    assert.equal(resolveOcrPlateAgainstRegistry('A15370', registry)?.plate, 'AI5370')
    assert.equal(resolveOcrPlateAgainstRegistry('A 15370', registry)?.plate, 'AI5370')
    assert.equal(resolveOcrPlateAgainstRegistry('M7A937', registry)?.plate, 'M7A937')
    // Adaptive-threshold OCR near-miss on clear Bajaj plate (A↔4)
    assert.equal(resolveOcrPlateAgainstRegistry('M74937', registry)?.plate, 'M7A937')
    assert.equal(resolveOcrPlateAgainstRegistry('Y7A837', registry)?.plate, 'M7A937')
    // Different real plate M74517 (and OCR near-misses) must NEVER become M7A937
    assert.equal(resolveOcrPlateAgainstRegistry('M74517', registry), null)
    assert.equal(resolveOcrPlateAgainstRegistry('M7A517', registry), null)
    assert.equal(resolveOcrPlateAgainstRegistry('M74537', registry), null)
    assert.equal(resolveOcrPlateAgainstRegistry('M7AS17', registry), null)
    // Far garbage must stay unmatched — never invent
    assert.equal(resolveOcrPlateAgainstRegistry('M6880I', registry), null)
    assert.equal(resolveOcrPlateAgainstRegistry('DE473933', registry), null)
    assert.equal(resolveOcrPlateAgainstRegistry('ZZZZZZ', registry), null)
    assert.equal(resolveOcrPlateAgainstRegistry('TMGR801', registry), null)
  })

  it('recovers registered plates wrapped in OCR junk after registration', () => {
    const registry = ['MGD4821', 'AI5370', 'M7A937', 'M68801', 'BN2290']
    // Ad/wrap OCR that contains the real plate
    assert.equal(resolveOcrPlateAgainstRegistry('TMM68801P', registry)?.plate, 'M68801')
    assert.equal(resolveOcrPlateAgainstRegistry('TMM68801P', registry)?.method, 'substring')
    // I↔1 OCR key once M68801 is registered
    assert.equal(resolveOcrPlateAgainstRegistry('M6880I', registry)?.plate, 'M68801')
    // Still never invent when not registered
    assert.equal(resolveOcrPlateAgainstRegistry('TMM68801P', ['MGD4821', 'AI5370']), null)
  })
})
