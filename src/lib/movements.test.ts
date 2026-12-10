import { describe, expect, it } from 'vitest'
import { extractSaleReference, movementClientLabel, movementContextLabel } from './movements'
import type { StockMovement } from '../types/database'

const base: StockMovement = {
  id: 'm1',
  user_id: 'u1',
  product_id: 'p1',
  type: 'exit',
  quantity: 2,
  quantity_before: 10,
  quantity_after: 8,
  reason: 'vente',
  comment: 'VTE-0007',
  product_reference: 'RIZ-01',
  product_name: 'Riz',
  created_at: '2026-03-01T10:00:00Z',
  created_by: 'u1',
}

describe('extractSaleReference', () => {
  it('lit la référence seule ou préfixée', () => {
    expect(extractSaleReference('VTE-0007')).toBe('VTE-0007')
    expect(extractSaleReference('Modification VTE-0012')).toBe('VTE-0012')
    expect(extractSaleReference('Annulation VTE-0003')).toBe('VTE-0003')
  })

  it('ignore les commentaires sans vente', () => {
    expect(extractSaleReference('Inventaire')).toBeNull()
    expect(extractSaleReference(null)).toBeNull()
  })
})

describe('movementContextLabel', () => {
  it('affiche le client et la référence pour une vente', () => {
    expect(
      movementContextLabel({
        ...base,
        sale_reference: 'VTE-0007',
        client_name: 'Épicerie Rasoa',
        client_code: 'CLI-0001',
      }),
    ).toBe('Épicerie Rasoa (CLI-0001) · VTE-0007')
  })

  it('retombe sur le commentaire pour un mouvement hors vente', () => {
    expect(movementContextLabel({ ...base, reason: 'perte', comment: 'Casse rayon' })).toBe('Casse rayon')
  })

  it('formate le client sans code', () => {
    expect(movementClientLabel({ client_name: 'Rasoa', client_code: null })).toBe('Rasoa')
  })
})
